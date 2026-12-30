// SPDX-License-Identifier: AGPL-3.0-only
// Topics (topics.mjs, page.mjs's chat keys and /api/topics*, design/topics.md): the pure module (the label suffix per label,
// the card's checks, names and icons, chat keys), then pages over stand-in carriers that split labels as carrier.mjs does
// and pass receipts on: a topic made (its card), messages per topic, unread and receipts per topic, notifications falling
// back to the contact's, rename, close, reopen and delete with their lines, a proposal accepted and declined, a hosted
// agent's topic read as a proposal, an older app (no topics: 1) that gets everything in General, an unknown topic, the
// caps, the Archive, search and browse by topic, a topic's storage.
//   node apps/contact/test-topics.mjs   → ALL PASS (n)
import * as T from './topics.mjs';
import { HOST_SEND, quoteKey, reLabel } from './carrier.mjs';
import { descOf } from './storage.mjs';
import { makePage } from './page.mjs';
import { checkPhoto } from './photo.mjs';
import * as MI from './mirror.mjs';
import * as SY from './sync.mjs';
import { makeStandby } from './standby.mjs';
import { gifRoutes } from './gifs.mjs';
import * as HO from './handover.mjs';

let count = 0;
const fails = [];
const ok = (cond, what) => { count++; if (!cond) { fails.push(what); if (process.env.TOPICS_DEBUG) console.log(`FAIL ${what}`); } };
const now = () => Math.floor(Date.now() / 1000);
const chr = (...c) => String.fromCodePoint(...c);

// ================================================================ the pure module
{
  const id = 'k7f3q2';
  const bases = ['', 're/0123456789abcdef/s', 're/0123456789abcdef/r', 'forwarded', 'progress', 'sigelo-photo/0', 'sigelo-voice/0', 'sigelo-statement/0', 'sigelo-approval/0', 'sigelo-question/0'];
  ok(bases.every((b) => { const l = T.withTopic(b, id), r = T.topicOf(l); return l === `${b}#${id}` && r.label === b && r.topic === id; }) && T.withTopic('', id) === '#k7f3q2',
    'the suffix round trip for every label that takes one: plain text "#id", a reply, a forward, a photo, voice, a statement, a prompt');
  ok(['sigelo-link/1', 'sigelo-file/0', 'sigelo-seen/0', 'sigelo-topic/0', 'sigelo-busy/0', 'sigelo-host-caps/0'].every((b) => T.topicOf(`${b}#${id}`).topic === null && T.topicOf(`${b}#${id}`).label === `${b}#${id}`),
    'a suffix on a control label (link, file, seen, topic, busy, host) is never split: the label stays whole');
  ok(T.topicOf('#k7f3q9').topic === null && T.topicOf('#K7F3Q2').topic === null && T.topicOf('#k7f3q').topic === null && T.topicOf('a#b#k7f3q2').topic === null && T.topicOf('plain').topic === null && T.topicOf(undefined).topic === null,
    'topicOf: a bad id (9, upper case, short), a second #, no suffix: none');
  const throws = (f) => { try { f(); return false; } catch (e) { return e.check === 'topic'; } };
  ok(throws(() => T.withTopic('sigelo-seen/0', id)) && throws(() => T.withTopic('', 'nope')) && throws(() => T.withTopic('a#b', id)) && T.withTopic('x', null) === 'x',
    'withTopic: refuses a control label, a bad id, a label with #; null is General (the label as it is)');
  ok(T.labelFor('', id, true) === '#k7f3q2' && T.labelFor('', id, false) === '' && T.labelFor('sigelo-photo/0', id, false) === 'sigelo-photo/0' && T.labelFor('', null, true) === '',
    'labelFor: the suffix only to an app that knows topics; an older one gets General\'s label');
  const ids = Array.from({ length: 200 }, () => T.newTopicId());
  ok(ids.every((x) => T.TOPIC_ID.test(x)) && new Set(ids).size > 190 && T.newTopicId(() => new Uint8Array([0, 1, 25, 26, 31, 32])) === 'abz27a', 'newTopicId: 6 characters of a-z2-7');
  ok(T.chatKey('did:sigelo:zA', null) === 'did:sigelo:zA' && T.chatKey('did:sigelo:zA', id) === 'did:sigelo:zA#k7f3q2' && T.keyOf('did:sigelo:zA#k7f3q2').topic === id && T.keyOf('did:sigelo:zA').topic === null && T.keyOf('g1234').did === 'g1234',
    'chatKey and keyOf: General is the DID, a topic did#id');
  const long = 'x'.repeat(60);
  ok(T.topicName(`  Plans${chr(0x202e)}${chr(0x7)} `) === 'Plans' && T.topicName(long).length === T.TOPIC_NAME_MAX && T.topicName('  ') === null && T.topicName(5) === null,
    'topicName: trimmed, bidi and control characters out, cut at 48; empty or not a string: none');
  ok(T.topicIcon('') === '' && T.topicIcon(undefined) === '' && T.topicIcon(chr(0x1f5c2)) === chr(0x1f5c2) && T.topicIcon(chr(0x1f44d, 0x1f3fd)) === chr(0x1f44d, 0x1f3fd) && T.topicIcon(chr(0x1f1e9, 0x1f1ea)) === chr(0x1f1e9, 0x1f1ea)
    && T.topicIcon('ab') === null && T.topicIcon(chr(0x1f44d, 0x1f44d)) === null && T.topicIcon(chr(0x1f44d, 0x202e)) === null && T.topicIcon(1) === null,
    'topicIcon: none, one emoji (a skin tone, a flag); letters, two emoji, a bidi character: refused');
  const C = T.cardOf;
  ok(C({ do: 'new', id, name: ' Plans ', icon: '', at: 5, extra: 1 })?.name === 'Plans' && C({ do: 'new', id, name: 'Plans', at: 5 })?.icon === '' && C({ do: 'new', id, name: 'Plans' }) === null && C({ do: 'new', id, name: '', at: 5 }) === null
    && C({ do: 'new', id: 'BAD', name: 'x', at: 5 }) === null && C({ do: 'new', id, name: 'x', icon: 'ab', at: 5 }) === null,
    'cardOf new: name cleaned, icon optional, at needed; an empty name, a bad id or icon: dropped; an unknown member ignored');
  ok(C({ do: 'set', id, name: 'B' })?.name === 'B' && C({ do: 'set', id, icon: '' })?.icon === '' && C({ do: 'set', id }) === null && ['close', 'open', 'delete'].every((d) => C({ do: d, id })?.do === d)
    && C({ do: 'propose', id, name: 'P', folder: '/srv/x' })?.folder === '/srv/x' && C({ do: 'propose', id, name: 'P', folder: 'a\nb' }) === null && C({ do: 'decline', id, why: 'cap' })?.why === 'cap'
    && C({ do: 'decline', id, why: 'nah' }) === null && C({ do: 'nuke', id }) === null && C('new') === null && C(null) === null,
    'cardOf: set needs a name or an icon; close, open, delete; propose with a folder (no control characters); decline cap, bad, no; an unknown step or a non-object: dropped');
  ok(throws(() => T.makeCard({ do: 'new', id, name: '' })) && T.makeCard({ do: 'close', id }).do === 'close', 'makeCard: what a receiver would drop is refused at the sender');
  const nw = C({ do: 'new', id, name: 'P', at: 5, folder: '/srv/site', model: 'claude-opus-4.5', effort: 'high' });
  ok(nw?.folder === '/srv/site' && nw.model === 'claude-opus-4.5' && nw.effort === 'high' && C({ do: 'new', id, name: 'P', at: 5 }).folder === undefined
    && C({ do: 'new', id, name: 'P', at: 5, folder: 'a\u0007b' }) === null && C({ do: 'new', id, name: 'P', at: 5, model: 'a b' }) === null && C({ do: 'new', id, name: 'P', at: 5, effort: 'x'.repeat(65) }) === null,
    'cardOf new: a hosted session\'s folder, model, effort carried; a control character, a space, 65 characters: dropped');
}

// ================================================================ pages over stand-in carriers
const A = 'did:sigelo:zAna111111', B = 'did:sigelo:zBo2222222', O = 'did:sigelo:zOld333333';
const box = { [A]: [], [B]: [], [O]: [] }, W = {};
// A stand-in carrier: inbox() hands over what others sent, its label split as carrier.mjs does (topicOf); seen() passes the
// receipt's flags on to the other side's view of this one (topic_peer, seen_upto, seen_topics).
function world(me, name, people, kept = null) {
  const hist = kept?.hist ?? { t: '' }, data = kept?.data ?? { t: null }, receipts = [], wire = [];
  const persons = Object.fromEntries(people.map(([did, n]) => [did, { did, name: n, chain: [did], revoked: false, pair: 'p', seen_upto: null, seen_topics: {}, topic_peer: false }]));
  const real = {
    relay: 'relay.test', filesDir: `${name}/files`,
    contacts: () => ({ contacts: Object.values(persons), invites: [], answers: [], failed: [], renewing: [], publics: [] }),
    platform: { files: { read: () => null, remove: () => {}, write: () => {} } },
    inbox: async () => ({ messages: box[me].splice(0).map((m) => { const s = T.topicOf(m.label); return { ...m, label: s.label, ...(s.topic && { topic: s.topic }) }; }), events: [], dropped: {} }),
    send: async (to, content, { label = '' } = {}) => { wire.push({ to, label, content }); box[to].push({ from: me, name, label, content, iat: now() }); return { status: 'sent', id: `m${Math.random()}` }; },
    sendAll: async (to, texts, { label = '' } = {}) => texts.map((t) => { wire.push({ to, label, content: t }); box[to].push({ from: me, name, label, content: t, iat: now() }); return { status: 'sent', id: `m${Math.random()}` }; }),
    seen: async (to, upto, o = {}) => {
      receipts.push({ to, upto, ...o });
      const p = W[to]?.persons[me];
      if (p) {
        p.seen_peer = true;
        if (o.topics === true && !W[me].old) p.topic_peer = true;
        if (o.topic) p.seen_topics[o.topic] = Math.max(p.seen_topics[o.topic] ?? 0, upto); else p.seen_upto = Math.max(p.seen_upto ?? 0, upto);
      }
      // The receiver's carrier says `seen` (carrier.mjs): its page answers a first receipt.
      if (W[to]?.onEvent) setTimeout(() => W[to].onEvent({ type: 'seen', from: me, upto, ...(o.topic && { topic: o.topic }) }), 0);
      return { status: 'sent' };
    },
  };
  const carrier = new Proxy(real, { get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : () => undefined) });
  const page = makePage({ makeCarrier: (onEvent) => { W[me] = { onEvent }; return carrier; }, link: {}, linksFile: `${name}.links.json`, codeKind: () => 'invite', unlogged: /^sigelo-device\//,
    store: { readHistory: () => hist.t, append: (l) => { hist.t += l; }, clearHistory: () => { hist.t = ''; }, readData: () => data.t, writeData: (t) => { data.t = t; } },
    hooks: { me: () => ({ did: me, original: me, chain: [me] }), defer: (f) => setTimeout(f, 0), every: () => null, dropFiles: true } });
  const call = async (m, path, b) => { const [status, body] = await page.dispatch(m, new URL(`http://127.0.0.1${path}`), b); return { status, body }; };
  return Object.assign(W[me], { me, page, call, persons, receipts, wire, hist, kept: { hist, data } });
}
const ana = world(A, 'ana', [[B, 'bo'], [O, 'old']]), bo = world(B, 'bo', [[A, 'ana']]);
const old = world(O, 'old', [[A, 'ana']]);
old.old = true;   // an older app: its receipts say nothing of topics, and it never reads a suffix
const q = encodeURIComponent;
const drain = async () => { for (const w of [ana, bo, old]) await w.page.drain(); await new Promise((r) => setTimeout(r, 5)); for (const w of [ana, bo]) await w.page.serial(async () => {}); };
const state = async (w) => (await w.call('GET', '/api/state')).body;
const contact = async (w, did) => { const s = await state(w); return [...s.groups.contacts, ...s.groups.mine].find((c) => c.did === did); };
const msgs = async (w, did, topic, peek = false) => (await w.call('GET', `/api/messages?contact=${q(did)}${topic ? `&topic=${topic}` : ''}${peek ? '&peek=1' : ''}`)).body.messages;
const send = (w, to, text, topic, extra = {}) => w.call('POST', '/api/send', { to, text, ...(topic && { topic }), ...extra });

// Old history first: a message from before topics is General's, and stays there.
ana.page.record({ kind: 'in', did: B, name: 'bo', text: 'from before topics', iat: now() - 100 });
{
  // The topics flag: a contact that reads receipts is told this app knows topics (topics: true on every receipt).
  await bo.call('POST', '/api/send', { to: A, text: 'hi ana' });
  await drain();
  await msgs(ana, B);
  await drain();
  await msgs(bo, A);
  await drain();
  ok(ana.receipts.length >= 1 && ana.receipts.every((r) => r.topics === true && r.topic === undefined) && bo.persons[A].topic_peer === true && ana.persons[B].topic_peer === true,
    `receipts say topics: 1; each side then has the other as topic_peer (${JSON.stringify(ana.receipts)})`);
  ok((await contact(ana, B)).topic_peer === true && (await contact(ana, B)).topics.length === 0 && (await contact(ana, B)).unread_general === 0, 'state: topic_peer, no topics yet, General\'s own count');
}

let plans;
{
  // ana makes a topic: its card goes to bo, a line in both chats.
  const bad = await Promise.all([ana.call('POST', '/api/topics', { contact: B, name: '  ' }), ana.call('POST', '/api/topics', { contact: B, name: 'x', icon: 'ab' }), ana.call('POST', '/api/topics', { contact: 'did:sigelo:zNobody', name: 'x' })]);
  ok(bad.map((r) => r.status).join() === '400,400,404', 'POST /api/topics: an empty name, a bad icon 400; a stranger 404');
  const mk = await ana.call('POST', '/api/topics', { contact: B, name: 'Plans', icon: chr(0x1f5c2) });
  plans = mk.body.topic?.id;
  const card = ana.wire.find((x) => x.label === T.TOPIC_LABEL);
  await drain();
  const bt = (await contact(bo, A)).topics.find((t) => t.id === plans);
  ok(mk.status === 200 && mk.body.peer === true && T.TOPIC_ID.test(plans) && mk.body.topic.name === 'Plans' && mk.body.topic.by === 'me' && mk.body.topic.state === 'open' && mk.body.topic.chat === `${B}#${plans}`
    && card?.content.do === 'new' && card.content.id === plans && card.content.name === 'Plans' && Number.isSafeInteger(card.content.at),
    `a topic made: {topic, peer: true}; the card {do: new, id, name, icon, at} to bo (${JSON.stringify(mk.body)})`);
  ok(bt?.name === 'Plans' && bt.icon === chr(0x1f5c2) && bt.by === 'them' && bt.state === 'open' && bt.unread === 1 && (await msgs(bo, A, plans, true)).at(-1)?.topic_card?.do === 'new' && (await msgs(bo, A, plans, true)).at(-1)?.text === 'ana made this topic',
    `bo has it (by them), its line "ana made this topic" unread in it (${JSON.stringify(bt)})`);
}
{
  // Messages per topic: the wire's label carries the suffix; each chat shows its own.
  const s1 = await send(ana, B, 'in plans', plans), s0 = await send(ana, B, 'in general');
  const w = ana.wire.filter((x) => x.label === `#${plans}` || x.label === '').map((x) => x.label);
  await drain();
  const bp = await msgs(bo, A, plans, true), bg = await msgs(bo, A, null, true);
  ok(s1.status === 200 && s0.status === 200 && w.includes(`#${plans}`) && bp.some((m) => m.text === 'in plans') && !bp.some((m) => m.text === 'in general') && bg.some((m) => m.text === 'in general') && !bg.some((m) => m.text === 'in plans'),
    `a text in a topic goes labelled "#id" and lands in that topic; General's stays General's (${w})`);
  ok((await msgs(ana, B)).some((m) => m.text === 'from before topics') && !(await msgs(ana, B, plans)).some((m) => m.text === 'from before topics'), 'old history is General\'s');
  const re = await send(bo, A, 'answer', plans, { re: bp.find((m) => m.text === 'in plans').n }), reG = await send(bo, A, 'x', null, { re: bp.find((m) => m.text === 'in plans').n });
  await drain();
  ok(re.status === 200 && bo.wire.at(-1).label.startsWith('re/') && bo.wire.find((x) => x.content === 'answer')?.label.endsWith(`#${plans}`) && reG.status === 404 && (await msgs(ana, B, plans, true)).find((m) => m.text === 'answer')?.re?.text === 'in plans',
    'a reply in a topic: re/<h>/<s|r>#id, its quote found in that topic; quoting a topic\'s message from General: 404');
  // Unread per topic; the contact's unread sums them.
  const c = await contact(bo, A), t = c.topics.find((x) => x.id === plans);
  ok(t.unread === 2 && c.unread_general === 1 && c.unread === 3 && t.last?.text === 'answer', `unread per chat: the topic 2 (its line, a message), General 1; the contact's sums them (${c.unread_general}, ${t.unread}, ${c.unread})`);
  // Read the topic: its count only; the receipt names the topic; ana's message there is seen, General's not.
  await msgs(bo, A, plans);
  await drain();
  const c2 = await contact(bo, A), rc = bo.receipts.at(-1);
  const ap = await msgs(ana, B, plans, true), ag = await msgs(ana, B, null, true);
  ok(c2.topics.find((x) => x.id === plans).unread === 0 && c2.unread_general === 1 && rc.topic === plans && rc.topics === true && ap.find((m) => m.text === 'in plans')?.status === 'seen' && ag.find((m) => m.text === 'in general')?.status === 'sent',
    `reading a topic reads it alone; its receipt names it; ana's message there seen, her General one not (${JSON.stringify(rc)})`);
  const rd = await bo.call('POST', '/api/read', { contact: A, topic: plans }), rb = await bo.call('POST', '/api/read', { contact: A, topic: 'zzzzzz' });
  ok(rd.status === 200 && rd.body.chat === `${A}#${plans}` && rb.status === 404, 'POST /api/read {contact, topic}: the topic\'s chat key; an unknown topic 404');
}
{
  // Notifications: a topic without its own level takes the contact's.
  await bo.call('POST', '/api/notify', { chat: A, level: 'quiet' });
  const t1 = (await contact(bo, A)).topics[0];
  const on = await bo.call('POST', '/api/notify', { chat: A, topic: plans, level: 'on' }), t2 = (await contact(bo, A)).topics[0];
  const off = await bo.call('POST', '/api/notify', { chat: `${A}#${plans}`, level: 'off' }), t3 = (await contact(bo, A)).topics[0];
  const df = await bo.call('POST', '/api/notify', { chat: A, topic: plans, level: 'default' }), t4 = (await contact(bo, A)).topics[0];
  const bad = await bo.call('POST', '/api/notify', { chat: A, level: 'default' });
  ok(t1.notifications === 'quiet' && t1.notifications_set === null && on.body.notifications === 'on' && t2.notifications === 'on' && t2.notifications_set === 'on' && off.body.chat === `${A}#${plans}` && t3.notifications === 'off'
    && df.body.notifications === 'quiet' && df.body.notifications_set === null && t4.notifications === 'quiet' && bad.status === 400 && (await contact(bo, A)).notifications === 'quiet',
    'a topic\'s level: the contact\'s (quiet) until its own (on, off; did#id or topic); default gives it back; default for a contact 400');
  await bo.call('POST', '/api/notify', { chat: A, level: 'on' });
}
{
  // Rename, close, reopen: the card, a line on both sides; closed: read-only and in the Archive.
  const rn = await bo.call('POST', '/api/topics/rename', { contact: A, topic: plans, name: 'Trip plans' });
  await drain();
  const at = (await contact(ana, B)).topics.find((t) => t.id === plans);
  ok(rn.status === 200 && rn.body.topic.name === 'Trip plans' && at.name === 'Trip plans' && (await msgs(ana, B, plans, true)).at(-1).text === 'bo renamed this topic to "Trip plans"' && (await msgs(bo, A, plans, true)).at(-1).text === 'You renamed this topic to "Trip plans"',
    'rename (either side): both sides have the name, a line each');
  const cl = await ana.call('POST', '/api/topics/close', { contact: B, topic: plans }), cl2 = await ana.call('POST', '/api/topics/close', { contact: B, topic: plans });
  await drain();
  const bt = (await contact(bo, A)).topics.find((t) => t.id === plans), sendClosed = await send(bo, A, 'late', plans);
  const s = await state(bo);
  ok(cl.status === 200 && cl.body.topic.state === 'closed' && cl.body.topic.archived === true && cl2.status === 409 && bt.state === 'closed' && bt.archived === true && sendClosed.status === 409 && sendClosed.body.error.check === 'topic_closed'
    && (await msgs(bo, A, plans, true)).at(-1).text === 'ana closed this topic' && s.archive.chats >= 1,
    `close: closed on both sides, read-only (409 topic_closed), archived by itself; state's archive counts it (${JSON.stringify(s.archive)})`);
  const ro = await bo.call('POST', '/api/topics/reopen', { contact: A, topic: plans });
  await drain();
  const at2 = (await contact(ana, B)).topics.find((t) => t.id === plans);
  ok(ro.status === 200 && ro.body.topic.state === 'open' && ro.body.topic.archived === false && at2.state === 'open' && at2.archived === false && (await msgs(ana, B, plans, true)).at(-1).text === 'bo reopened this topic',
    'reopen: open on both sides, out of the Archive');
}
{
  // Delete: gone here with its messages; bo's copy closed with a line, his messages kept.
  const mk = await ana.call('POST', '/api/topics', { contact: B, name: 'Temp' }), tmp = mk.body.topic.id;
  await send(ana, B, 'temp text', tmp);
  await drain();
  const del = await ana.call('POST', '/api/topics/delete', { contact: B, topic: tmp });
  await drain();
  const bt = (await contact(bo, A)).topics.find((t) => t.id === tmp), gone = await ana.call('GET', `/api/messages?contact=${q(B)}&topic=${tmp}`);
  ok(del.status === 200 && del.body.deleted === true && del.body.messages === 2 && !(await contact(ana, B)).topics.some((t) => t.id === tmp) && gone.status === 404
    && bt?.state === 'closed' && bt.archived === true && (await msgs(bo, A, tmp, true)).some((m) => m.text === 'temp text') && (await msgs(bo, A, tmp, true)).at(-1).text === 'ana deleted this topic on their side. Your copy stays, closed.',
    `delete: gone here (its line and message), 404 after; bo's copy closed, archived, kept with a line (${JSON.stringify(del.body)})`);
  // A message that still names the deleted id lands in General.
  box[A].push({ from: B, name: 'bo', label: `#${tmp}`, content: 'after delete', iat: now() });
  await drain();
  ok((await msgs(ana, B, null, true)).some((m) => m.text === 'after delete'), 'a message naming a topic deleted here lands in General');
}
{
  // A proposal (an agent's): a card with Create and No in General; Create makes it (the new card back), No declines.
  await bo.page.serial(() => bo.page.carrier.send(A, { do: 'propose', id: 'aaaaaa', name: 'Refactor', icon: '', folder: '/srv/app' }, { label: T.TOPIC_LABEL, internal: HOST_SEND }));
  await bo.page.serial(() => bo.page.carrier.send(A, { do: 'propose', id: 'bbbbbb', name: 'Nope', icon: '' }, { label: T.TOPIC_LABEL, internal: HOST_SEND }));
  await drain();
  const lines = (await msgs(ana, B, null, true)).filter((m) => m.topic_card?.do === 'propose');
  ok(lines.length === 2 && lines.every((l) => l.topic_card.state === 'asked') && lines[0].topic_card.folder === '/srv/app' && lines[0].text === 'bo proposes a topic: "Refactor"' && !(await contact(ana, B)).topics.some((t) => t.id === 'aaaaaa'),
    'two proposals: lines in General with state asked (the folder named), no topic yet');
  const yes = await ana.call('POST', '/api/topics/answer', { contact: B, topic: 'aaaaaa', accept: true }), no = await ana.call('POST', '/api/topics/answer', { contact: B, topic: 'bbbbbb', accept: false });
  const again = await ana.call('POST', '/api/topics/answer', { contact: B, topic: 'bbbbbb', accept: true }), badA = await ana.call('POST', '/api/topics/answer', { contact: B, topic: 'aaaaaa' });
  const cards = ana.wire.filter((x) => x.label === T.TOPIC_LABEL).slice(-2).map((x) => x.content);
  await drain();
  const after = (await msgs(ana, B, null, true)).filter((m) => m.topic_card?.do === 'propose');
  ok(yes.status === 200 && yes.body.topic.id === 'aaaaaa' && yes.body.topic.by === 'me' && no.body.declined === true && again.status === 404 && badA.status === 400
    && cards[0].do === 'new' && cards[0].id === 'aaaaaa' && cards[1].do === 'decline' && cards[1].why === 'no' && after.map((l) => l.topic_card.state).join() === 'made,declined'
    && (await contact(bo, A)).topics.some((t) => t.id === 'aaaaaa' && t.name === 'Refactor') && (await msgs(ana, B, null, true)).some((m) => m.text === 'You said no to the topic "Nope"'),
    `Create: the topic is made (by me), its card goes; No: decline {why: no}, a line; answered once; the proposals' lines say made and declined (${JSON.stringify(cards)})`);
  // A hosted agent's "new" is read as a proposal (its operator makes topics).
  bo.persons[A].hosted_peer = true;
  await ana.page.serial(() => ana.page.carrier.send(B, { do: 'new', id: 'cccccc', name: 'Agent made', icon: '', at: now() }, { label: T.TOPIC_LABEL, internal: HOST_SEND }));
  await drain();
  ok(!(await contact(bo, A)).topics.some((t) => t.id === 'cccccc') && (await msgs(bo, A, null, true)).at(-1)?.topic_card?.do === 'propose', 'a hosted agent\'s new topic comes as a proposal');
  delete bo.persons[A].hosted_peer;
}
{
  // An older app (no topics: 1 in its receipts): no card, no suffix; its messages in General.
  await send(old, A, 'hello from an old app');
  await drain();
  await msgs(ana, O);
  await drain();
  const w0 = ana.wire.length;
  const mk = await ana.call('POST', '/api/topics', { contact: O, name: 'Mine only' }), id = mk.body.topic.id;
  const s = await send(ana, O, 'to old in a topic', id);
  await drain();
  const sent = ana.wire.slice(w0);
  ok(ana.persons[O].topic_peer === false && mk.status === 200 && mk.body.peer === false && s.status === 200 && sent.length === 1 && sent[0].label === '' && !sent.some((x) => x.label === T.TOPIC_LABEL)
    && (await msgs(old, A, null, true)).some((m) => m.text === 'to old in a topic') && (await msgs(ana, O, id, true)).some((m) => m.text === 'to old in a topic'),
    `an older app: the topic is this side's (peer: false), no card; its messages go as General (label "") and land in its General (${JSON.stringify(sent.map((x) => x.label))})`);
  ok((await msgs(ana, O, null, true)).some((m) => m.text === 'hello from an old app') && (await contact(ana, O)).topics[0].unread === 0, 'an older app\'s messages land in General');
}
{
  // An unknown topic (its card late or lost): made at once as "New topic"; its card then names it.
  box[B].push({ from: A, name: 'ana', label: '#dddddd', content: 'before the card', iat: now() });
  await drain();
  const t1 = (await contact(bo, A)).topics.find((t) => t.id === 'dddddd');
  box[B].push({ from: A, name: 'ana', label: T.TOPIC_LABEL, content: { do: 'new', id: 'dddddd', name: 'Late card', icon: '', at: now() }, iat: now() });
  await drain();
  const t2 = (await contact(bo, A)).topics.find((t) => t.id === 'dddddd');
  ok(t1?.name === 'New topic' && t1.by === 'them' && (await msgs(bo, A, 'dddddd', true)).some((m) => m.text === 'before the card') && t2?.name === 'Late card',
    'an unknown topic: "New topic" at once, its message in it; the late card names it');
  box[B].push({ from: A, name: 'ana', label: T.TOPIC_LABEL, content: { do: 'new', id: 'BAD', name: 'x' }, iat: now() });
  await drain();
  ok(bo.hist.t.includes('"code":"topic"'), 'a card of no known shape: dropped (an event, no topic)');
}
{
  // The caps: at most 10 new topics of theirs a day, 20 open; past them the card is declined (cap), a note once, their messages General.
  const d0 = (await contact(bo, A)).topics.filter((t) => t.by === 'them' && t.state === 'open').length;
  const today = () => bo.page.data.topic_day[A]?.n ?? 0, made = [];
  const push = (i) => { const id = `e${'abcdefghijklmnopqrstuvwxyz'[i % 26]}${'abcdefghijklmnopqrstuvwxyz'[Math.floor(i / 26)]}xyz`; made.push(id); box[B].push({ from: A, name: 'ana', label: T.TOPIC_LABEL, content: { do: 'new', id, name: `T${i}`, icon: '', at: now() }, iat: now() }); };
  for (let i = 0; i < 12; i++) push(i);
  await drain();
  const open1 = (await contact(bo, A)).topics.filter((t) => t.by === 'them' && t.state === 'open').length;
  const declines = bo.wire.filter((x) => x.label === T.TOPIC_LABEL && x.content.do === 'decline' && x.content.why === 'cap');
  const notes = (await msgs(bo, A, null, true)).filter((m) => m.topic_card?.do === 'cap');
  // Today they made 4 before (Plans, Temp, the accepted proposal, the unknown one): 6 more fit, 6 are declined.
  ok(today() === 10 && open1 - d0 === 6 && declines.length === 6 && notes.length === 1,
    `the day's cap: ${open1 - d0} more made (10 a day), the rest declined (cap) with one note in General (${declines.length} declines, ${notes.length} note)`);
  box[B].push({ from: A, name: 'ana', label: `#${made.at(-1)}`, content: 'into a refused topic', iat: now() });
  await drain();
  ok((await msgs(bo, A, null, true)).some((m) => m.text === 'into a refused topic'), 'a message naming a refused topic lands in General');
  await drain();
  const capLine = (await msgs(ana, B, null, true)).filter((m) => m.topic_card?.do === 'decline' && m.topic_card.why === 'cap');
  ok(capLine.length === 0, 'a decline (cap) of a topic ana never made: no line on her side');
  // A new day: the open cap (20) holds.
  for (const k of [20, 30]) { bo.page.data.topic_day[A] = { day: 0, n: 0 }; for (let i = k; i < k + 10; i++) push(i); await drain(); }
  const openN = (await contact(bo, A)).topics.filter((t) => t.by === 'them' && t.state === 'open').length;
  ok(openN === T.TOPICS_OPEN_MAX, `at most ${T.TOPICS_OPEN_MAX} open topics made by them (${openN})`);
}
{
  // The Archive: a chat archived by hand leaves Chats until a message comes or goes.
  const ar = await bo.call('POST', '/api/archive', { contact: A, on: true }), c1 = await contact(bo, A);
  const bad = await bo.call('POST', '/api/archive', { contact: A });
  await send(ana, B, 'wake up');
  await drain();
  const c2 = await contact(bo, A);
  const at = await bo.call('POST', '/api/archive', { contact: A, topic: plans, on: true }), t1 = (await contact(bo, A)).topics.find((t) => t.id === plans);
  await send(bo, A, 'my own message un-archives', plans);
  const t2 = (await contact(bo, A)).topics.find((t) => t.id === plans);
  ok(ar.status === 200 && ar.body.archived === true && c1.archived === true && bad.status === 400 && c2.archived === false && at.body.chat === `${A}#${plans}` && t1.archived === true && t2.archived === false,
    'POST /api/archive {contact, topic?, on}: General or a topic archived; a message in or out brings it back; on missing 400');
}
{
  // Search and browse: topic= narrows; absent: every topic, each hit naming its own.
  await send(ana, B, 'see https://example.org/plan', plans);
  await send(ana, B, 'see https://example.org/general');
  await drain();
  const all = (await bo.call('GET', `/api/search?q=example&contact=${q(A)}`)).body.hits, one = (await bo.call('GET', `/api/search?q=example&contact=${q(A)}&topic=${plans}`)).body.hits;
  const gen = (await bo.call('GET', `/api/search?q=example&contact=${q(A)}&topic=general`)).body.hits, noC = await bo.call('GET', `/api/search?q=example&topic=${plans}`);
  ok(all.length === 2 && all.some((h) => h.topic === plans) && all.some((h) => h.topic === null) && one.length === 1 && one[0].topic === plans && gen.length === 1 && gen[0].topic === null && noC.status === 400,
    'search: every topic by default (each hit names its topic, General null); topic= one; topic=general General\'s; topic without a contact 400');
  const bAll = (await bo.call('GET', `/api/browse?contact=${q(A)}&tab=links`)).body, bOne = (await bo.call('GET', `/api/browse?contact=${q(A)}&tab=links&topic=${plans}`)).body;
  ok(bAll.items.length === 2 && bAll.items.some((i) => i.topic === plans) && bOne.items.length === 1 && bOne.items[0].url === 'https://example.org/plan' && bOne.counts.links === 1,
    'browse: every topic by default, items naming theirs; topic= narrows items and counts');
}
{
  // A topic's storage: its own numbers beside the chat's; cleared on this device; history/clear by topic.
  const sc = (await bo.call('GET', `/api/storage/chat?contact=${q(A)}`)).body, st = (await bo.call('GET', `/api/storage/chat?contact=${q(A)}&topic=${plans}`)).body;
  ok(Array.isArray(sc.topics) && sc.topics.some((t) => t.id === plans && t.messages > 0) && st.topic === plans && st.messages < sc.messages, 'GET /api/storage/chat: the topics listed; topic= one topic\'s numbers');
  const fa = await bo.call('POST', '/api/storage/free', { contact: A, topic: plans, where: 'all' }), fh = await bo.call('POST', '/api/storage/free', { contact: A, topic: plans, where: 'here' });
  const da = await bo.call('POST', '/api/storage/delete', { contact: A, topic: plans, where: 'everywhere' });
  ok(fa.status === 409 && fa.body.error.check === 'topic_here' && fh.status === 200 && fh.body.topic === plans && da.status === 409, 'a topic\'s free and delete: on this device (all and everywhere of a whole topic: 409 topic_here)');
  const n0 = (await msgs(bo, A, null, true)).length, hc = await bo.call('POST', '/api/history/clear', { contact: A, topic: plans });
  ok(hc.status === 200 && hc.body.topic === plans && (await msgs(bo, A, plans, true)).length === 0 && (await msgs(bo, A, null, true)).length === n0 && (await contact(bo, A)).topics.some((t) => t.id === plans),
    'history/clear {contact, topic}: that topic\'s messages go, General\'s stay, the topic stays');
}
{
  // Groups have none; a topic on a route that takes none is refused by its check.
  const sendBad = await send(ana, B, 'x', 'NOPE'), msgBad = await ana.call('GET', `/api/messages?contact=${q(B)}&topic=zzzzzz`);
  ok(sendBad.status === 400 && msgBad.status === 404, 'a bad topic id 400; an unknown one 404');
}

// ================================================================ the audit's findings (2026-12): a fresh pair, cy and di
const C2 = 'did:sigelo:zCyy444444', D2x = 'did:sigelo:zDii555555';
box[C2] = []; box[D2x] = [];
const cy = world(C2, 'cy', [[D2x, 'di']]), di = world(D2x, 'di', [[C2, 'cy']]);
cy.persons[D2x].topic_peer = true; di.persons[C2].topic_peer = true;
const drain2 = async () => { for (const w of [cy, di]) await w.page.drain(); await new Promise((r) => setTimeout(r, 5)); for (const w of [cy, di]) await w.page.serial(async () => {}); };
{
  // F4: a deleted topic's read mark goes with it (read_at syncs as read/<DID>/<id>).
  const id = (await cy.call('POST', '/api/topics', { contact: D2x, name: 'Del' })).body.topic.id;
  await drain2();
  await send(di, C2, 'x', id); await drain2();
  await msgs(cy, D2x, id);
  const had = cy.page.data.read_at[`${D2x}#${id}`];
  await cy.call('POST', '/api/topics/delete', { contact: D2x, topic: id });
  ok(had > 0 && cy.page.data.read_at[`${D2x}#${id}`] === undefined, `a deleted topic's read_at goes with it (${had} → ${cy.page.data.read_at[`${D2x}#${id}`]})`);
}

{
  // F1: a closed topic stays in the Archive: a rename's line, a message that crossed the close; only Reopen or Unarchive.
  const p = (await cy.call('POST', '/api/topics', { contact: D2x, name: 'Plans' })).body.topic.id;
  await drain2();
  await cy.call('POST', '/api/topics/close', { contact: D2x, topic: p });
  await drain2();
  await cy.call('POST', '/api/topics/rename', { contact: D2x, topic: p, name: 'Old plans' });
  await drain2();
  const ta = (await contact(cy, D2x)).topics.find((t) => t.id === p), tb = (await contact(di, C2)).topics.find((t) => t.id === p);
  const p2 = (await cy.call('POST', '/api/topics', { contact: D2x, name: 'Race' })).body.topic.id;
  await drain2();
  await send(di, C2, 'crossing', p2);
  await cy.call('POST', '/api/topics/close', { contact: D2x, topic: p2 });
  await drain2();
  const t2 = (await contact(cy, D2x)).topics.find((t) => t.id === p2);
  const un = await cy.call('POST', '/api/archive', { contact: D2x, topic: p2, on: false }), t3 = (await contact(cy, D2x)).topics.find((t) => t.id === p2);
  ok(ta.state === 'closed' && ta.archived === true && tb.state === 'closed' && tb.archived === true && t2.state === 'closed' && t2.archived === true && t2.unread === 1 && un.status === 200 && t3.archived === false,
    `a closed topic stays archived through a rename and a message that crossed its close; Unarchive takes it out (${ta.archived} ${tb.archived} ${t2.archived} ${t3.archived})`);
}

{
  // F3: their open cap holds against close, make more, reopen: the reopen past it is declined (cap), the topic stays closed.
  const mine = [], mk = async (n) => { for (let i = 0; i < n; i++) mine.push((await di.call('POST', '/api/topics', { contact: C2, name: `t${mine.length}` })).body.topic.id); await drain2(); cy.page.data.topic_day[D2x] = { day: 0, n: 0 }; };
  await mk(10);
  for (const id of mine.slice(0, 10)) await di.call('POST', '/api/topics/close', { contact: C2, topic: id });
  await drain2();
  await mk(10); await mk(10);
  const w0 = cy.wire.length;
  for (const id of mine.slice(0, 10)) await di.call('POST', '/api/topics/reopen', { contact: C2, topic: id });
  await drain2();
  const tps = (await contact(cy, D2x)).topics.filter((t) => t.by === 'them'), open = tps.filter((t) => t.state === 'open').length;
  const caps = cy.wire.slice(w0).filter((x) => x.label === T.TOPIC_LABEL && x.content.do === 'decline' && x.content.why === 'cap').length;
  ok(open === T.TOPICS_OPEN_MAX && caps === 10 && tps.filter((t) => mine.slice(0, 10).includes(t.id)).every((t) => t.state === 'closed'),
    `their open cap holds against close, make more, reopen: ${open} open, ${caps} reopens declined (cap), those stay closed`);
}

{
  // F10: an unknown topic id from an app that never said it knows topics, or from a hosted agent: General, no "New topic";
  // past the cap (cy keeps 20 of di's open now): refused with decline cap, once (its late card gets nothing more).
  const p = cy.persons[D2x], tps = async () => (await contact(cy, D2x)).topics.map((t) => t.id);
  p.topic_peer = false;
  box[C2].push({ from: D2x, name: 'di', label: '#eeeeea', content: 'from an app that never said', iat: now() });
  await drain2();
  p.topic_peer = true; p.hosted_peer = true;
  box[C2].push({ from: D2x, name: 'di', label: '#eeeeeb', content: 'from a hosted agent', iat: now() });
  await drain2();
  delete p.hosted_peer;
  const g = await msgs(cy, D2x, null, true), ids = await tps();
  const w0 = cy.wire.length;
  box[C2].push({ from: D2x, name: 'di', label: '#eeeeec', content: 'past the cap', iat: now() });
  await drain2();
  box[C2].push({ from: D2x, name: 'di', label: T.TOPIC_LABEL, content: { do: 'new', id: 'eeeeec', name: 'Late', icon: '', at: now() }, iat: now() });
  await drain2();
  const dec = cy.wire.slice(w0).filter((x) => x.label === T.TOPIC_LABEL && x.content.do === 'decline' && x.content.id === 'eeeeec');
  ok(g.some((m) => m.text === 'from an app that never said') && g.some((m) => m.text === 'from a hosted agent') && !ids.includes('eeeeea') && !ids.includes('eeeeeb')
    && (await msgs(cy, D2x, null, true)).some((m) => m.text === 'past the cap') && !(await tps()).includes('eeeeec') && dec.length === 1 && dec[0].content.why === 'cap',
    `an unknown topic: General from an app not known to read topics or a hosted agent; past the cap one decline cap (${dec.length})`);
}

{
  // F8: two apps paired before topics, receipts off on both: each still tells the other topics: 1 once (seen 0: nothing read).
  const E = 'did:sigelo:zEva666666', F = 'did:sigelo:zFin777777';
  box[E] = []; box[F] = [];
  const ev = world(E, 'ev', [[F, 'fin']]), fi = world(F, 'fin', [[E, 'ev']]);
  await ev.call('POST', '/api/settings', { seen_receipts: false }); await fi.call('POST', '/api/settings', { seen_receipts: false });
  for (let i = 0; i < 2; i++) { await send(fi, E, `hi ${i}`); await send(ev, F, `yo ${i}`); for (const w of [ev, fi]) await w.page.drain(); await msgs(ev, F); await msgs(fi, E); }
  for (const w of [ev, fi]) await w.page.drain();
  const mk = await ev.call('POST', '/api/topics', { contact: F, name: 'Plans' });
  ok(ev.persons[F].topic_peer === true && fi.persons[E].topic_peer === true && ev.receipts.length === 1 && ev.receipts[0].upto === 0 && ev.receipts[0].topics === true && mk.body.peer === true,
    `receipts off on both: one seen 0 with topics: 1 each way, so both know topics (${JSON.stringify(ev.receipts)})`);
}

{
  // An upgrade: no receipt of its own at the first drain to a contact that never sent one (it would say this side is up);
  // what this app takes (topics, captions, albums) goes with my next message to it.
  const G = 'did:sigelo:zGus888888', Hh = 'did:sigelo:zHal999999';
  box[G] = []; box[Hh] = [];
  const gu = world(G, 'gus', [[Hh, 'hal']]);
  await gu.page.drain(); await gu.page.drain();
  const r0 = gu.receipts.length;
  await send(gu, Hh, 'hello hal');
  ok(r0 === 0 && gu.receipts.length === 1 && gu.receipts[0].topics === true && gu.receipts[0].to === Hh,
    `upgrade: no receipt at the first drain to a contact not reading them; topics, captions, albums told with the next message (${JSON.stringify([r0, gu.receipts])})`);
}

{
  // F2: an older app answers my topic's message: its reply lands in General, its quote found in the topic (re.topic says which).
  const id = (await ana.call('POST', '/api/topics', { contact: O, name: 'Q' })).body.topic.id;
  await send(ana, O, 'question in a topic', id);
  await drain();
  const m = (await msgs(old, A, null, true)).find((x) => x.text === 'question in a topic');
  await send(old, A, 'my answer', null, { re: m.n });
  await drain();
  const g = (await msgs(ana, O, null, true)).find((x) => x.text === 'my answer'), inT = (await msgs(ana, O, id, true)).find((x) => x.text === 'question in a topic');
  ok(g?.re?.n === inT?.n && g.re.text === 'question in a topic' && g.re.topic === id && (await msgs(ana, B, null, true)).filter((x) => x.re).every((x) => x.re.topic === undefined),
    `an older app's reply to a topic's message: in General, its quote found in the topic, re.topic names it (${JSON.stringify(g?.re)})`);
}

{
  // A standby's topic step from a device the signed list has as revoked (hooks.device), though the carrier still mirrors
  // to it: left to the device round, nothing made; once listed live, taken.
  const OPx = 'did:sigelo:zSeatXX11111', D9 = 'did:sigelo:zDevRev99999', BX = 'did:sigelo:zBoXX222222';
  const devq = [], hist = { t: '' }, dat = { t: null }, entry = { did: D9, name: 'old laptop', rank: 'full', revoked: 1700000000 };
  let onEv = null;
  const real = {
    relay: 'relay.test', filesDir: 'sx/files', platform: { files: { read: () => null, remove: () => {}, write: () => {} } },
    contacts: () => ({ contacts: [{ did: BX, name: 'bo', chain: [BX], revoked: false, pair: 'p', topic_peer: true, seen_upto: null, seen_topics: {} }], invites: [], answers: [], failed: [], renewing: [], publics: [] }),
    inbox: async () => ({ messages: [], events: [], dropped: {} }), mirrorTo: () => [D9], takeCalls: () => [],
    takeDevices: (pick) => { if (typeof pick !== 'function') return devq.splice(0); const took = devq.filter((m) => pick(m)); for (const m of took) devq.splice(devq.indexOf(m), 1); return took; },
    send: async () => ({ status: 'sent', id: `m${Math.random()}` }),
  };
  const carrier = new Proxy(real, { get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : () => undefined) });
  const px = makePage({ makeCarrier: (onEvent) => { onEv = onEvent; return carrier; }, link: {}, linksFile: 'sx.links.json', codeKind: () => 'invite', unlogged: /^sigelo-device\//,
    store: { readHistory: () => hist.t, append: (l) => { hist.t += l; }, clearHistory: () => { hist.t = ''; }, readData: () => dat.t, writeData: (t) => { dat.t = t; } },
    hooks: { me: () => ({ did: OPx, original: OPx, chain: [OPx] }), defer: (f) => setTimeout(f, 0), every: () => null, device: (d) => (d === D9 ? entry : null) } });
  const ask = async (name) => { devq.push({ from: D9, label: 'sigelo-device/1', content: MI.topicAsk({ rid: `rid${name}0000`, do: 'new', contact: BX, name, icon: '' }) }); onEv?.({ type: 'device' }); await px.drain(); await new Promise((r) => setTimeout(r, 10)); await px.serial(async () => {}); };
  await ask('Revoked');
  const made1 = Object.values(px.data.topics[BX] ?? {}).length, left = devq.length;
  delete entry.revoked;
  devq.length = 0;
  await ask('Live');
  ok(made1 === 0 && left === 1 && Object.values(px.data.topics[BX] ?? {}).some((t) => t.name === 'Live'),
    `a topic step from a device revoked in the signed list: not taken (left for the device round); listed live: taken (${made1} ${left})`);
}

// ================================================================ my other devices (design/topics.md §2): a seat and a standby
{
  // The seat (the operator's page, OP) and a standby (D1, a device of the list) over stand-in carriers: device messages in dev,
  // chat messages in box (bo: B). The seat's device round as apps/web/seat.mjs does it (sync.mjs, mirror.mjs, the page's
  // topicSend and fileLines); its carrier mirrors what it takes and sends as carrier.mjs does (itemOf, mirrorMessages).
  const OP = 'did:sigelo:zSeatAna1111', D1 = 'did:sigelo:zDevNew11111', D2 = 'did:sigelo:zDevOld22222', B = 'did:sigelo:zBo2222222';
  const dev = { [OP]: [], [D1]: [] }, box = { [OP]: [], [D1]: [], [B]: [] }, evs = {}, mseq = { n: 0 };
  const DL = 'sigelo-device/1', seen = [], devLog = [];
  const bo = { did: B, name: 'bo', chain: [B], revoked: false, pair: 'p', topic_peer: true, seen_upto: null, seen_topics: {} };
  const mirror = (m) => { const it = MI.itemOf(m); if (it && /^(?!sigelo-)|^sigelo-(file|photo|voice|statement|approval|question)\/0$/.test(it.label)) for (const x of MI.mirrorMessages([it], mseq.n)) { mseq.n = x.seq; dev[D1].push({ from: OP, label: DL, content: x }); } };
  function node(me, name, seat) {
    const hist = { t: '' }, data = { t: null };
    let sbRef = null, text = null;
    const real = {
      relay: 'relay.test', filesDir: `${name}/files`,
      contacts: () => ({ contacts: seat ? [bo] : [], invites: [], answers: [], failed: [], renewing: [], publics: [] }),
      platform: { files: { read: () => null, remove: () => {}, write: () => {} } },
      inbox: async () => ({ messages: box[me].splice(0).map((m) => { const x = T.topicOf(m.label); return { ...m, label: x.label, ...(x.topic && { topic: x.topic }) }; }), events: [], dropped: {} }),
      takeDevices: (pick) => { const l = dev[me]; if (typeof pick !== 'function') return l.splice(0); const took = l.filter((m) => pick(m)); dev[me] = l.filter((m) => !took.includes(m)); return took; },
      mirrorTo: () => (seat ? [D1] : []), takeCalls: () => [],
      // The page's own Items (carrier.mjs mirrorItems): Saved messages only here (the tests before them file none).
      ...(seat && { mirrorItems: (items) => { const its = items.filter((it) => it.contact === OP); for (const x of MI.mirrorMessages(its, mseq.n)) { mseq.n = x.seq; dev[D1].push({ from: OP, label: DL, content: x }); } return its.length; } }),
      seen: async (to, upto, o = {}) => { seen.push({ to, upto, ...o }); return { status: 'sent' }; },
      send: async (to, content, { label = '', rid } = {}) => {
        const id = `m${Math.random().toString(36).slice(2, 10)}`;
        if (label === DL) { devLog.push({ from: me, to, content }); dev[to].push({ from: me, label, content }); evs[to]?.({ type: 'device' }); }
        else { box[to].push({ from: me, name, label, content, iat: now() }); if (seat) mirror({ out: true, id, to, label, content, at: now(), ...(rid && { rid }) }); }
        return { status: 'sent', id };
      },
      sendAll: async (to, texts, o = {}) => { const out = []; for (const t of texts) out.push(await real.send(to, t, o)); return out; },
    };
    const carrier = new Proxy(real, { get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : () => undefined) });
    if (!seat) { const st = SY.emptyStore(OP); SY.merge(st, [{ k: `contact/${B}`, t: now(), by: OP, val: { name: 'bo', tier: 'friend', did: B } }], { now: now() }); text = JSON.stringify(st); }
    const page = makePage({ makeCarrier: (onEvent) => { evs[me] = onEvent; return carrier; }, link: {}, linksFile: `${name}.links.json`, codeKind: () => 'invite', unlogged: /^sigelo-device\//,
      store: { readHistory: () => hist.t, append: (l) => { hist.t += l; }, clearHistory: () => { hist.t = ''; }, readData: () => data.t, writeData: (t) => { data.t = t; } },
      hooks: { me: () => ({ did: me, original: me, chain: [me] }), defer: (f) => setTimeout(f, 0), every: () => null, dropFiles: true, topicAskMs: 3000,
        ...(!seat && { standby: (raw) => (sbRef = makeStandby({ carrier: raw, self: () => me, operator: () => OP, records: { read: () => text, write: (t) => { text = t; } }, seat: () => ({ name: 'phone A', order: [OP, D1] }) })) }) } });
    const call = async (m, path, b) => { const [status, body] = await page.dispatch(m, new URL(`http://127.0.0.1${path}`), b); return { status, body }; };
    return { page, call, data, sb: () => sbRef, records: () => (text ? JSON.parse(text) : null) };
  }
  const Se = node(OP, 'seat', true), N1 = node(D1, 'd1', false);
  // The seat's device round (apps/web/seat.mjs records() and act()): sends through it, records in, folded, forwarded, states.
  // Its clock moves on at every round (two edits of one record within a second: the later still wins, as seconds apart would).
  const seatSt = SY.emptyStore(OP), order = [OP, D1], clock = { t: now() };
  async function seatRound() {
    const msgs = dev[OP].splice(0).filter((m) => m.from === D1), t = (clock.t = Math.max(now(), clock.t + 1)), from = [];
    for (const m of msgs.filter((x) => x.content?.typ === 'send')) {
      const x = MI.readSend(m.content), tp = x.topic === undefined ? {} : { topic: x.topic };
      // A Saved message (apps/web/seat.mjs act): kept by the seat's page and mirrored, never sent.
      if (x.to === OP) { const r = Se.page.savedFrom({ rid: x.rid, content: x.content, label: x.label ?? '', via: 'd1' }); dev[D1].push({ from: OP, label: DL, content: MI.sentMessage({ rid: x.rid, status: r.status, ...(r.id && { id: r.id }) }) }); continue; }
      let label = x.label ?? '';
      if (x.topic) label = (await Se.page.serial(() => Se.page.topicSend(B, x.topic))).label(label);
      const r = await Se.page.carrier.send(B, x.content, { label, rid: x.rid });
      dev[D1].push({ from: OP, label: DL, content: MI.sentMessage({ rid: x.rid, status: 'sent', id: r.id, ...tp }) });
      Se.page.fileLines([{ kind: 'out', did: B, name: 'bo', id: r.id, text: x.content, label: x.label ?? '', status: 'sent', via: 'd1', ...tp }]);
    }
    const changed = [], asks = new Map();
    for (const m of msgs) {
      if (m.content?.typ === 'sync') { const w = SY.seatTake(seatSt, m.content, { from: m.from, order, now: t }); changed.push(...w); from.push(...w); }
      else if (m.content?.typ === 'state-ask') asks.set(m.from, SY.seatAsk(seatSt, m.content, { from: m.from }));
    }
    changed.push(...SY.fold(seatSt, SY.project({ contacts: [bo], data: Se.page.data, self: OP }), { by: OP, now: t, order }));
    if (changed.length) for (const p of SY.forward(seatSt, changed).messages) dev[D1].push({ from: OP, label: DL, content: SY.forwardFor(seatSt, p, D1) });
    for (const [d, since] of asks) dev[d].push({ from: OP, label: DL, content: (await SY.packState(SY.stateBody(seatSt, since, d))).message });
    if (from.length) Se.page.applyBack(SY.writeBack(from, { self: OP }));
  }
  const settle = async (w) => { await w.page.drain(); await new Promise((r) => setTimeout(r, 5)); await w.page.serial(async () => {}); };
  const round = async () => { await settle(Se); await seatRound(); await settle(N1); await settle(N1); };
  const tq = (w, topic, peek = true) => w.call('GET', `/api/messages?contact=${q(B)}${topic ? `&topic=${topic}` : ''}${peek ? '&peek=1' : ''}`);
  const sCon = async (w) => { const s = (await w.call('GET', '/api/state')).body; return [...s.groups.contacts, ...s.groups.mine].find((c) => c.did === B); };

  // The seat makes a topic; the standby (a new device: its first state-ask says topics: 1) gets it as a record.
  const mk = await Se.call('POST', '/api/topics', { contact: B, name: 'Plans', icon: chr(0x1f5c2) }), plans = mk.body.topic.id;
  await N1.sb().push();
  const ask = devLog.find((m) => m.to === OP && m.content?.typ === 'state-ask');
  await round();
  const rec = N1.records().records[`topic/${B}/${plans}`];
  ok(ask?.content.topics === 1 && rec?.val.name === 'Plans' && rec.val.state === 'open' && rec.val.by === 'me' && (await sCon(N1))?.topics.some((t) => t.id === plans && t.name === 'Plans'),
    `a standby that knows topics asks with topics: 1; the seat's topic comes as topic/<DID>/<id>, in its state (${JSON.stringify(rec)})`);
  // An older device (it never said topics: 1): no topic, archive or topic read record in its state or in a forward.
  const oldState = SY.stateBody(seatSt, 0, D2), part = SY.forward(seatSt, [seatSt.records[`topic/${B}/${plans}`]]).messages[0];
  ok(oldState.records.every((r) => !SY.topicsOnly(r.k)) && oldState.records.some((r) => r.k === `contact/${B}`) && SY.forwardFor(seatSt, part, D2).records.length === 0 && SY.forwardFor(seatSt, part, D1).records.length === 1,
    'an older device gets no topics\' records: its state leaves them out, a forward of them goes empty (its seq kept: no gap)');

  // bo writes in the topic: the seat files it there and mirrors it; the Item's label carries the suffix (an older standby
  // takes it as a plain label), the standby files it in the topic.
  box[OP].push({ from: B, name: 'bo', label: `#${plans}`, content: 'plan from bo', iat: now() });
  const sent0 = dev[D1].length;
  await settle(Se);
  mirror({ id: 'in1', from: B, label: '', topic: plans, content: 'plan from bo', iat: now(), received: now() });
  const wireIt = dev[D1].slice(sent0).find((m) => m.content?.typ === 'mirror')?.content.items[0];
  await round();
  ok(wireIt && !('topic' in wireIt) && wireIt.label === `#${plans}` && (await tq(N1, plans)).body.messages?.some((m) => m.text === 'plan from bo') && !(await tq(N1, null)).body.messages.some((m) => m.text === 'plan from bo'),
    `mirrored: the Item's topic on the wire as the label's suffix; the standby shows it in the topic, not in General (${JSON.stringify(wireIt)})`);

  // Read on the standby: its read record for the topic goes to the seat, which moves its own mark and tells bo (topic receipt).
  ok((await sCon(N1)).topics.find((t) => t.id === plans).unread === 1 && (await sCon(Se)).topics.find((t) => t.id === plans).unread === 1, 'unread in the topic on both');
  await tq(N1, plans, false);
  await settle(N1);
  await round();
  const rd = SY.readKey(`read/${B}/${plans}`);
  ok(rd.kind === 'read' && seatSt.records[`read/${B}/${plans}`]?.by === D1 && (await sCon(Se)).topics.find((t) => t.id === plans).unread === 0 && seen.some((r) => r.to === B && r.topic === plans),
    `read on the standby: read/<DID>/<id> to the seat, read there too, bo told for that topic (${JSON.stringify(seen)})`);
  // Read on the seat: the standby follows.
  box[OP].push({ from: B, name: 'bo', label: `#${plans}`, content: 'second', iat: now() + 1 });
  await settle(Se);
  mirror({ id: 'in2', from: B, label: '', topic: plans, content: 'second', iat: now() + 1, received: now() });
  await round();
  ok((await sCon(N1)).topics.find((t) => t.id === plans).unread === 1, 'a new one: unread on the standby');
  await tq(Se, plans, false);
  await round();
  ok((await sCon(N1)).topics.find((t) => t.id === plans).unread === 0, 'read on the seat: the standby reads it read (the seat\'s record)');

  // The standby writes in the topic: through the seat, which adds the suffix (bo's app knows topics); sent echoes the topic.
  const ss = await N1.call('POST', '/api/send', { to: B, text: 'from my laptop', topic: plans });
  const sendMsg = devLog.find((m) => m.to === OP && m.content?.typ === 'send');
  box[B].length = 0;
  await round();
  ok(ss.status === 200 && sendMsg?.content.topic === plans && sendMsg.content.label === undefined && box[B].some((m) => m.label === `#${plans}` && m.content === 'from my laptop')
    && (await tq(N1, plans)).body.messages.some((m) => m.text === 'from my laptop' && m.status === 'sent') && (await tq(Se, plans)).body.messages.some((m) => m.text === 'from my laptop'),
    `a standby's send in a topic: {topic} to the seat, bo gets "#id", both show it in the topic, sent (${JSON.stringify(sendMsg?.content)})`);

  // A topic made on the standby: asked of the seat (topic-ask), made there (bo gets the card), the answer back, then its record.
  box[B].length = 0;
  const pending = N1.call('POST', '/api/topics', { contact: B, name: 'Trips', icon: '' });
  await new Promise((r) => setTimeout(r, 5));
  const tAsk = devLog.find((m) => m.to === OP && m.content?.typ === 'topic-ask');
  await settle(Se); await settle(Se);
  await settle(N1);
  const made = await pending;
  // F6: here at once, before the seat's records round: in the state, its chat opens ("This topic is gone" no more).
  const atOnce = (await sCon(N1)).topics.some((t) => t.id === made.body.topic?.id), getOnce = (await tq(N1, made.body.topic?.id)).status;
  ok(atOnce && getOnce === 200, `New topic on a standby: in its state at once, its messages 200 before the record comes (${atOnce} ${getOnce})`);
  await round();
  const trips = made.body.topic?.id;
  ok(tAsk?.content.do === 'new' && tAsk.content.name === 'Trips' && made.status === 200 && T.TOPIC_ID.test(trips) && box[B].some((m) => m.label === T.TOPIC_LABEL && m.content.do === 'new' && m.content.id === trips)
    && (await sCon(Se)).topics.some((t) => t.id === trips) && (await sCon(N1)).topics.some((t) => t.id === trips && t.name === 'Trips'),
    `New topic on a standby: topic-ask to the seat, made there (bo's card), the answer with its id, then the record here (${JSON.stringify(made.body)})`);
  // Archived from the standby: on the seat, then back here as archive/<DID>/<id>.
  const runAsk = async (p) => { await new Promise((r) => setTimeout(r, 5)); await settle(Se); await settle(Se); await settle(N1); const r = await p; await round(); return r; };
  const ar = await runAsk(N1.call('POST', '/api/archive', { contact: B, topic: trips, on: true }));
  ok(ar.status === 200 && ar.body.archived === true && (await sCon(Se)).topics.find((t) => t.id === trips).archived === true && N1.records().records[`archive/${B}/${trips}`]?.val.at > 0 && (await sCon(N1)).topics.find((t) => t.id === trips).archived === true,
    'Archive on a standby: done on the seat, synced back (archive/<DID>/<id>)');
  // Renamed, closed; a refusal from the seat comes back as its check; delete stays the seat's.
  const rn = await runAsk(N1.call('POST', '/api/topics/rename', { contact: B, topic: trips, name: 'Travel' }));
  const cl = await runAsk(N1.call('POST', '/api/topics/close', { contact: B, topic: trips }));
  const cl2 = await runAsk(N1.call('POST', '/api/topics/close', { contact: B, topic: trips }));
  const del = await N1.call('POST', '/api/topics/delete', { contact: B, topic: trips });
  ok(rn.status === 200 && (await sCon(N1)).topics.find((t) => t.id === trips).name === 'Travel' && cl.status === 200 && (await sCon(N1)).topics.find((t) => t.id === trips).state === 'closed'
    && cl2.status === 409 && cl2.body.error.check === 'topic_state' && del.status === 409 && del.body.error.check === 'standby' && /^Delete topics on phone A/.test(del.body.error.message),
    `rename and close through the seat; closing a closed one: the seat's 409 topic_state; delete: 409 standby "Delete topics on phone A" (${JSON.stringify([cl2.body, del.body])})`);
  // A topic record is the seat's alone: a standby's edit of one is refused.
  let refused = null;
  try { SY.deviceEdit(SY.emptyStore(OP), `topic/${B}/${plans}`, { name: 'x', icon: '', by: 'me', at: 1, state: 'open' }, { by: D1, now: now() }); } catch (e) { refused = e.check; }
  ok(refused === 'sync_seat_only', 'topic/… and archive/… are the seat\'s: a standby\'s own edit refused sync_seat_only');

  // Deleted on the seat: the standby's copy goes with its messages.
  await Se.call('POST', '/api/topics/delete', { contact: B, topic: plans });
  await round();
  ok(N1.records().records[`topic/${B}/${plans}`]?.val.state === 'deleted' && !(await sCon(N1)).topics.some((t) => t.id === plans) && (await tq(N1, null)).body.messages.every((m) => m.text !== 'plan from bo'),
    'deleted on the seat: gone on the standby too, with its messages');
  // F5: bo (his copy closed, reopened) writes in the deleted topic: the seat files it in General; a mirror naming the raw id
  // (an older seat) lands in the standby's General too, never under a topic it hides.
  box[OP].push({ from: B, name: 'bo', label: `#${plans}`, content: 'after delete', iat: now() });
  await settle(Se);
  mirror({ id: 'in9', from: B, label: '', topic: plans, content: 'after delete', iat: now(), received: now() });
  await round();
  ok((await tq(Se, null)).body.messages.some((m) => m.text === 'after delete') && (await tq(N1, null)).body.messages.some((m) => m.text === 'after delete') && (await sCon(N1)).unread_general >= 1,
    'a message in a topic deleted on the seat: General on the seat and on the standby');
  // A topic the standby has no record of yet (its first message mirrored before the record): General until the record comes, then in it.
  box[OP].push({ from: B, name: 'bo', label: '#qqqqqq', content: 'before its record', iat: now() });
  mirror({ id: 'in10', from: B, label: '', topic: 'qqqqqq', content: 'before its record', iat: now(), received: now() });
  await settle(N1);
  const early = (await tq(N1, null)).body.messages.some((m) => m.text === 'before its record');
  await round();
  ok(early && (await tq(N1, 'qqqqqq')).body.messages?.some((m) => m.text === 'before its record') && !(await tq(N1, null)).body.messages.some((m) => m.text === 'before its record'),
    `a topic not on the standby yet: its message in General, moved into the topic when its record comes (${early})`);

  // A file a transfer brought in a topic (its manifest named it): the seat files its bubble there.
  box[OP].push({ type: 'file', id: 'f1', from: B, contact: 'bo', label: 'sigelo-file/0', name: 'map.pdf', size: 5, sha256: 'c'.repeat(64), path: 'seat/files/map.pdf', transfer: 'ab'.repeat(16), via: 'direct', topic: trips, iat: now() });
  await Se.call('POST', '/api/topics/reopen', { contact: B, topic: trips });
  await settle(Se);
  ok((await tq(Se, trips)).body.messages.some((m) => m.file?.name === 'map.pdf') && !(await tq(Se, null)).body.messages.some((m) => m.file?.name === 'map.pdf'), 'a file whose transfer named a topic: its bubble in that topic');
  // Pins between my devices (sync.mjs pin/…, pins/…; the standby says pins: 1): a message pinned on the standby is pinned on
  // the seat; a chat pinned on the seat is pinned on the standby; Saved messages pinned by default on both.
  {
    const ask = devLog.filter((m) => m.to === OP && (m.content?.typ === 'state-ask' || m.content?.typ === 'sync')).at(-1);
    const bm = (await tq(N1, null)).body.messages.find((m) => m.dir === 'in'), boBox = box[B].length;
    const pn = await N1.call('POST', '/api/pin', { contact: B, n: bm.n, on: true });
    await round();
    const seatPins = (await tq(Se, null)).body.pins, rec = N1.records().records[`pins/${B}`];
    ok(ask?.content.pins === 1 && pn.status === 200 && rec?.val.msgs.length === 1 && seatPins.length === 1 && seatPins[0].text === bm.text && box[B].length === boBox,
      `a message pinned on the standby: its pins/<DID> record to the seat, pinned there (the same message); nothing to bo (${JSON.stringify([rec?.val, seatPins])})`);
    const pc = await Se.call('POST', '/api/pin-chat', { contact: B, on: true });
    await round(); await round();
    const sSaved = (await N1.call('GET', '/api/state')).body.saved;
    ok(pc.status === 200 && (await sCon(N1)).pinned === pc.body.pinned && N1.records().records[`pin/${B}`]?.val.at === pc.body.pinned && sSaved?.did === OP && sSaved.pinned === 1,
      `a chat pinned on the seat: pin/<DID> on the standby, pinned there; Saved messages (my own DID) pinned there too (${JSON.stringify(sSaved)})`);
    const up = await N1.call('POST', '/api/pin-chat', { contact: B, on: false });
    await round();
    ok(up.status === 200 && (await sCon(Se)).pinned === null && (await sCon(N1)).pinned === null, 'unpinned on the standby: unpinned on the seat (the deletion wins)');
    // Saved messages on the standby: through the seat (a send to my own DID), kept there and mirrored back as mine; bo gets nothing.
    const bo0 = box[B].length, sv = await N1.call('POST', '/api/send', { to: OP, text: 'note to self' });
    const sendMsg = devLog.filter((m) => m.to === OP && m.content?.typ === 'send').at(-1)?.content;
    await round(); await round();
    const onSeat = (await Se.call('GET', `/api/messages?contact=${q(OP)}&peek=1`)).body.messages, onSb = (await N1.call('GET', `/api/messages?contact=${q(OP)}&peek=1`)).body.messages;
    ok(sv.status === 200 && sendMsg?.to === OP && onSeat.filter((m) => m.text === 'note to self').length === 1 && onSb.filter((m) => m.text === 'note to self').length === 1 && onSb.find((m) => m.text === 'note to self').status === 'sent'
      && box[B].length === bo0 && box[OP].length === 0,
      `Saved messages on a standby: to the seat (send to my own DID), kept there, mirrored back once, sent; bo's box unchanged (${JSON.stringify(onSb.map((m) => [m.text, m.status]))})`);
    const sv2 = await Se.call('POST', '/api/send', { to: OP, text: 'from the seat' });
    await round();
    ok(sv2.status === 200 && (await N1.call('GET', `/api/messages?contact=${q(OP)}&peek=1`)).body.messages.some((m) => m.text === 'from the seat') && box[B].length === bo0,
      'a Saved message on the seat: mirrored to the standby as my own; nothing to bo');
    // An older device (it never said pins: 1) gets no pin record.
    const st = SY.emptyStore(OP);
    SY.merge(st, [{ k: `pin/${B}`, t: now(), by: OP, val: { at: 5 } }, { k: `pins/${B}`, t: now(), by: OP, val: { msgs: [{ h: '0123456789abcdef', by: 's', at: 5 }] } }, { k: `contact/${B}`, t: now(), by: OP, val: { name: 'bo' } }], { now: now() });
    SY.seatAsk(st, SY.stateAsk(0, { topics: true, blocks: true }), { from: D2 });
    SY.seatAsk(st, SY.stateAsk(0, { topics: true, blocks: true, pins: true }), { from: D1 });
    ok(!SY.stateBody(st, 0, D2).records.some((r) => SY.pinsOnly(r.k)) && SY.stateBody(st, 0, D1).records.filter((r) => SY.pinsOnly(r.k)).length === 2 && SY.stateBody(st, 0, D2).records.some((r) => r.k === `contact/${B}`),
      'stateBody: the pin records only to a device that said pins: 1 (an older one: its contacts still)');
  }
}

{
  // My hosted agent's topic: the New topic sheet's folder, model and effort go in the card new (to a host only); checked.
  const CA = 'did:sigelo:zCal444444', HO = 'did:sigelo:zHost55555', PE = 'did:sigelo:zPen666666';
  box[CA] = []; box[HO] = []; box[PE] = [];
  const cal = world(CA, 'cal', [[HO, 'host'], [PE, 'pen']]);
  Object.assign(cal.persons[HO], { topic_peer: true, hosted_peer: true });
  cal.persons[PE].topic_peer = true;
  const bad = await Promise.all([{ folder: 'a\nb' }, { folder: 'x'.repeat(1025) }, { folder: 7 }, { model: 'a b' }, { effort: 'x'.repeat(65) }, { model: 3 }]
    .map((x) => cal.call('POST', '/api/topics', { contact: HO, name: 'Bad', ...x })));
  const w0 = cal.wire.length;
  const mk = await cal.call('POST', '/api/topics', { contact: HO, name: 'Site', folder: '/home/op/site', model: 'opus', effort: 'high' });
  const card = cal.wire.slice(w0).find((x) => x.label === T.TOPIC_LABEL)?.content;
  const mp = await cal.call('POST', '/api/topics', { contact: PE, name: 'Plans', folder: '/home/op/site', model: 'opus' });
  const cardP = cal.wire.filter((x) => x.to === PE && x.label === T.TOPIC_LABEL).at(-1)?.content;
  ok(bad.every((r) => r.status === 400) && mk.status === 200 && card?.do === 'new' && card.id === mk.body.topic.id && card.folder === '/home/op/site' && card.model === 'opus' && card.effort === 'high'
    && mp.status === 200 && cardP?.do === 'new' && cardP.folder === undefined && cardP.model === undefined,
    `POST /api/topics {folder, model, effort}: checked (400), in the card new to my hosted agent; a person's app never gets them (${JSON.stringify([card, cardP])})`);
  // Keep running per topic (design/topics.md §3): a topic's caps (their `topic` member) kept as that topic's, General's untouched;
  // POST /api/host/set and /ask with topic name it to the host.
  const site = mk.body.topic.id, onOff = [{ value: 'off', label: 'Off' }, { value: 'on', label: 'On' }];
  cal.persons[HO].tier = 'own';
  box[CA].push({ from: HO, name: 'host', label: 'sigelo-host-caps/0', content: { fields: [{ key: 'model', value: '', options: [{ value: '', label: 'Default' }] }, { key: 'keep', label: 'Keep running', value: 'on', options: onOff, live: true }] }, iat: now() });
  box[CA].push({ from: HO, name: 'host', label: 'sigelo-host-caps/0', content: { topic: site, state: 'closed', fields: [{ key: 'keep', label: 'Keep running', value: 'off', options: onOff, live: true }] }, iat: now() });
  await cal.page.drain();
  const hc = await contact(cal, HO), ht = hc.topics.find((t) => t.id === site);
  const w1 = cal.wire.length, set = await cal.call('POST', '/api/host/set', { contact: HO, topic: site, key: 'keep', value: 'on' }), ask = await cal.call('POST', '/api/host/ask', { contact: HO, topic: site });
  const noT = await cal.call('POST', '/api/host/set', { contact: HO, topic: 'zzzzzz', key: 'keep', value: 'on' }), sent = cal.wire.slice(w1).map((x) => x.content);
  ok(hc.host?.fields.find((f) => f.key === 'keep')?.value === 'on' && ht?.host?.fields.find((f) => f.key === 'keep')?.value === 'off' && ht.host.state === 'closed'
    && set.status === 200 && set.body.topic === site && JSON.stringify(sent[0]) === JSON.stringify({ key: 'keep', value: 'on', topic: site }) && ask.status === 200 && sent[1]?.ask === 'caps' && sent[1].topic === site && noT.status === 404,
    `a topic's caps kept as its own (state.topics[].host; General's keep on stays); Keep running set and asked with topic (${JSON.stringify([ht?.host, sent])})`);
  // A group's send switch (sigelo-agent-host.ts groupSendOf): {key: sends, group, value: auto | ask} to the host, kept in its host; checked.
  const w2 = cal.wire.length, on = await cal.call('POST', '/api/host/set', { contact: HO, key: 'sends', group: 'aa11', value: 'auto' });
  const keptOn = (await contact(cal, HO)).host?.sends?.aa11, off = await cal.call('POST', '/api/host/set', { contact: HO, key: 'sends', group: 'aa11', value: 'ask' });
  const keptOff = (await contact(cal, HO)).host?.sends?.aa11, badS = await cal.call('POST', '/api/host/set', { contact: HO, key: 'sends', group: 'aa11', value: 'always' }), sentS = cal.wire.slice(w2).map((x) => x.content);
  ok(on.status === 200 && keptOn === 'auto' && off.status === 200 && keptOff === 'ask' && badS.status === 400 && JSON.stringify(sentS) === '[{"key":"sends","group":"aa11","value":"auto"},{"key":"sends","group":"aa11","value":"ask"}]',
    `POST /api/host/set {key: sends, group, value}: auto kept, ask kept (off stays off in an own group too), anything else 400; both sent to the host (${JSON.stringify([keptOn, keptOff, sentS])})`);
  // How its answer in a home group is posted (sigelo-agent-host.ts ANSWERS): {key: answers, group, value: self | ask | never}, kept; checked.
  const w3 = cal.wire.length, an = await cal.call('POST', '/api/host/set', { contact: HO, key: 'answers', group: 'aa11', value: 'never' });
  const keptA = (await contact(cal, HO)).host?.answers?.aa11, badA = await cal.call('POST', '/api/host/set', { contact: HO, key: 'answers', group: 'aa11', value: 'loud' }), sentA = cal.wire.slice(w3).map((x) => x.content);
  ok(an.status === 200 && keptA === 'never' && badA.status === 400 && JSON.stringify(sentA) === '[{"key":"answers","group":"aa11","value":"never"}]',
    `POST /api/host/set {key: answers, group, value}: self | ask | never kept and sent to the host, anything else 400 (${JSON.stringify([keptA, sentA])})`);
  // No cap on the topics I make (design/topics.md §3): past 50 open ones with a contact, one line in its General; their caps stay theirs.
  box[PE].length = 0;
  const codes = [];
  for (let i = 0; i < 52; i++) { codes.push((await cal.call('POST', '/api/topics', { contact: PE, name: `T${i}` })).status); box[PE].length = 0; }
  const longs = (await msgs(cal, PE, null, true)).filter((m) => m.topic_card?.do === 'long');
  ok(codes.every((c) => c === 200) && (await contact(cal, PE)).topics.filter((t) => t.state === 'open').length === 53 && longs.length === 1 && longs[0].topic_card.n === 51 && /^51 open topics with pen: the list is getting long/.test(longs[0].text),
    `no cap on my own topics (53 open with pen, no 409); past 50 one line in General, "the list is getting long", once (${codes.filter((c) => c !== 200)} / ${longs.length})`);
  const hl = (await msgs(cal, HO, null, true)).filter((m) => m.topic_card?.do === 'long');
  for (let i = 0; i < 51; i++) await cal.call('POST', '/api/topics', { contact: HO, name: `H${i}` });
  ok(hl.length === 0 && (await msgs(cal, HO, null, true)).every((m) => m.topic_card?.do !== 'long'), 'my hosted agent past 50 topics: no line here (its host tells it once)');
}

{
  // A handover's part (handover.mjs partName), a carrier file between hosts: from my own agent while its handover is asked
  // (marked handover when it came), never in a chat (messages, unread, last), still counted by Storage.
  const sc0 = (await ana.call('GET', `/api/storage/chat?contact=${q(B)}`)).body, u0 = (await contact(ana, B)).unread_general;
  const part = HO.partName(0, 2);
  ana.page.record({ kind: 'in', did: B, name: 'bo', text: `File: ${part}`, label: 'sigelo-file/0', file: { name: part, size: 4096, sha256: 'a'.repeat(64), via: 'relay', transfer: null }, iat: now(), handover: true });
  const ms = await msgs(ana, B, null, true), cB = await contact(ana, B), sc1 = (await ana.call('GET', `/api/storage/chat?contact=${q(B)}`)).body;
  ok(HO.PART_NAME.test(part) && !HO.PART_NAME.test('sigelo-handover-1-of-2.sgh.txt') && !ms.some((m) => m.file?.name === part) && cB.unread_general === u0 && !String(cB.last?.text).includes(part) && sc1.messages > sc0.messages,
    `a handover part (${part}): not in the chat's messages, unread or last line; Storage counts it (${sc0.messages} → ${sc1.messages})`);
  // The same name from a person (no handover of theirs asked, not my own agent): a file like any other, shown.
  const part2 = HO.partName(1, 2);
  box[A].push({ type: 'file', id: 'hp1', from: B, contact: 'bo', label: 'sigelo-file/0', name: part2, size: 10, sha256: 'b'.repeat(64), path: `ana/files/${part2}`, iat: now() });
  await drain();
  const ms2 = await msgs(ana, B, null, true);
  ok(ms2.some((m) => m.file?.name === part2) && (await contact(ana, B)).unread_general === u0 + 1, `a file named as a handover part from a person: shown in the chat, unread (${ms2.at(-1)?.text})`);
}
{
  // A GIF sent in a topic carries it as a picked file does (gifs.mjs → POST /api/transfers/send {topic}); a group's: refused.
  const got = [], refuse = (status, check, m) => { throw Object.assign(new Error(m), { status, check }); };
  const R = gifRoutes({ carrier: { relayHttp: async () => ({ status: 200, body: { ok: true, ticket: 'T'.repeat(22), ttl: 1800 } }), relayBytes: async () => ({ status: 200, type: 'video/mp4', bytes: new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0, 0, 2, 0]) }) }, data: { settings: { gif_search: true } }, saveData: () => {}, store: null,
    refuse, serial: (f) => f(), rec: { write: async () => {} }, routes: { 'POST /api/transfers/send': async (b) => { got.push(b); return {}; } } });
  await R['POST /api/gifs/send']({ to: A, id: '101', title: 'cat', topic: 'k7f3q2' });
  await R['POST /api/gifs/send']({ to: A, id: '101' });
  let g = null;
  try { await R['POST /api/gifs/send']({ group: 'g1', id: '101', topic: 'k7f3q2' }); } catch (e) { g = e.status; }
  ok(got[0]?.to === A && got[0].topic === 'k7f3q2' && /\.gif\.mp4$/.test(got[0].name) && got[1]?.topic === undefined && got.length === 2 && g === 400,
    `a GIF in a topic: POST /api/transfers/send names the topic (General: none); a group's with a topic 400 (${JSON.stringify(got)})`);
}

{
  // A hosted agent's answers (2026-12-15: "You · A message not shown here" under the answer to a run of messages with screenshots
  // and a reply): the operator's app sends a text, a reply to its own message, a photo, a voice message, a file, in General and in a
  // topic; the agent answers each as its host does (re/<h>/r over carrier.mjs quoteKey of what it got: a photo's or a voice
  // message's file quoted as the photo or voice message its preview came as), in the chat the message came in. The app finds each
  // quote there: re.n, the text or media, no re.topic (an app before 0.1.27 looks in that chat only, by that exact key).
  const OPD = 'did:sigelo:zOpr666666', AGD = 'did:sigelo:zAgt777777';
  box[OPD] = []; box[AGD] = [];
  const op = world(OPD, 'op', [[AGD, 'agent']]);
  op.persons[AGD].topic_peer = true;
  const tid = (await op.call('POST', '/api/topics', { contact: AGD, name: 'Site' })).body.topic.id;
  const drain3 = async () => { await op.page.drain(); await new Promise((r) => setTimeout(r, 5)); await op.page.serial(async () => {}); };
  const S = (c) => c.repeat(64);
  /** The agent's answer to the operator's message q (carrier.mjs quoteKey, the host's), in the topic given. */
  const answer = (text, q, topic) => box[OPD].push({ from: AGD, name: 'agent', label: T.withTopic(reLabel(quoteKey(q), false), topic) ?? '', content: text, iat: now() });
  const media = (m) => (m?.re?.media ? `${m.re.media.kind}:${m.re.media.name ?? ''}` : '');
  const got = async (topic, text) => (await msgs(op, AGD, topic, true)).find((m) => m.text === text);
  for (const topic of [null, tid]) {
    const where = topic ? 'a topic' : 'General', at = now(), rec = topic ? { topic } : {}, c = topic ? '1' : '2';
    await send(op, AGD, `hello in ${where}`, topic);
    const first = await got(topic, `hello in ${where}`);
    await send(op, AGD, `my reply in ${where}`, topic, { re: first.n });
    op.page.record({ kind: 'out', did: AGD, id: null, text: 'Photo', label: 'sigelo-photo/0', photo: { type: 'image/jpeg', data: '/9j/', w: 4, h: 3, sha256: S(`a${c}`), size: 4000, name: 'Screenshot_1.jpg' }, status: 'sent', at, ...rec });
    op.page.record({ kind: 'out', did: AGD, id: null, text: 'Voice message', label: 'sigelo-voice/0', voice: { name: 'v.webm', size: 2000, type: 'audio/webm', sha256: S(`b${c}`), duration_s: 3 }, status: 'sent', at, ...rec });
    op.page.record({ kind: 'out', did: AGD, id: null, text: 'File: plan.pdf', label: 'sigelo-file/0', file: { name: 'plan.pdf', size: 900, sha256: S(`c${c}`), via: null, transfer: 't1' }, status: 'sent', at, ...rec });
    answer(`re text ${where}`, { kind: null, text: `hello in ${where}` }, topic);
    answer(`re reply ${where}`, { kind: null, text: `my reply in ${where}` }, topic);
    answer(`re photo ${where}`, { kind: 'photo', sha256: S(`a${c}`) }, topic);
    answer(`re voice ${where}`, { kind: 'voice', sha256: S(`b${c}`) }, topic);
    answer(`re file ${where}`, { kind: 'file', sha256: S(`c${c}`) }, topic);
    // An older host's answer to the photo: by its file's key, in General (the photo's transfer names no topic).
    answer(`old host ${where}`, { kind: 'file', sha256: S(`a${c}`) }, null);
    await drain3();
    const [t1, t2, p, v, f] = await Promise.all(['text', 'reply', 'photo', 'voice', 'file'].map((k) => got(topic, `re ${k} ${where}`)));
    const same = (m) => m?.re?.n != null && m.re.dir === 'out' && m.re.topic === undefined;
    ok(same(t1) && t1.re.text === `hello in ${where}` && same(t2) && t2.re.text === `my reply in ${where}` && t2.re.n > first.n,
      `a hosted agent's answer in ${where}: to a text and to my reply to my own text, each quote found in that chat (${JSON.stringify([t1?.re, t2?.re])})`);
    ok(same(p) && media(p) === 'photo:Screenshot_1.jpg' && same(v) && media(v) === 'voice:v.webm' && same(f) && media(f) === 'file:plan.pdf',
      `a hosted agent's answer in ${where}: to a photo, a voice message, a file, each quote found in that chat with its media (${JSON.stringify([p?.re, v?.re, f?.re])})`);
    const o = await got(null, `old host ${where}`);
    ok(o?.re?.n === p.re.n && media(o) === 'photo:Screenshot_1.jpg' && (topic ? o.re.topic === topic : o.re.topic === undefined),
      `an older host's answer to that photo by its file's key, in General: still the photo${topic ? ', its topic said' : ''} (${JSON.stringify(o?.re)})`);
  }
}

{
  // Captions (photo.mjs, transfer.mjs; UI-API.md "Captions"): a photo or a file sent with text is one message. To an app that
  // takes captions (its receipts said caption: 1: caption_peer) the preview and the manifest carry it; to an older one (it
  // checks a preview's members exactly and would drop one with a caption) the preview goes without it, then the text as a
  // reply to the picture: that app shows the picture, then the text quoting it. Here one bubble with its caption either way.
  const ME = 'did:sigelo:zCap888888', NEW = 'did:sigelo:zNew999999', OLDA = 'did:sigelo:zOldaaaaaa';
  box[ME] = []; box[NEW] = []; box[OLDA] = [];
  const sent = [], wire = [], hist = { t: '' }, data = { t: null };
  const persons = { [NEW]: { did: NEW, name: 'nu', chain: [NEW], revoked: false, pair: 'p', seen_upto: null, seen_topics: {}, caption_peer: true },
    [OLDA]: { did: OLDA, name: 'ol', chain: [OLDA], revoked: false, pair: 'p', seen_upto: null, seen_topics: {} } };
  const real = {
    relay: 'relay.test', filesDir: 'cap/files',
    contacts: () => ({ contacts: Object.values(persons), invites: [], answers: [], failed: [], renewing: [], publics: [] }),
    platform: { files: { read: () => null, remove: () => {}, write: () => {} } },
    inbox: async () => ({ messages: box[ME].splice(0), events: [], dropped: {} }),
    send: async (to, content, { label = '' } = {}) => { wire.push({ to, label, content }); return { status: 'sent', id: `m${Math.random()}` }; },
    sendAll: async (to, texts, { label = '' } = {}) => texts.map((c) => { wire.push({ to, label, content: c }); return { status: 'sent', id: `m${Math.random()}` }; }),
    seen: async () => ({ status: 'sent' }),
  };
  const carrier = new Proxy(real, { get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : () => undefined) });
  const SHA = 'cd'.repeat(32), noop = new Proxy({}, { get: () => () => undefined });
  const lib = new Proxy({
    list: () => ({ in: [], out: [], direct: {}, route: {}, auto: {}, settings: {} }), settings: () => ({}),
    prepare: async ({ path }) => ({ file: path, name: path.split('/').pop(), size: 4000, whole: SHA, hashes: new Uint8Array(32) }),
    // transfer-engine.mjs sendPrepared: the caption in the manifest only to a caption_peer (as the engine decides it).
    sendTo: async (o) => { const c = persons[o.to]; const cap = typeof o.caption === 'string' && c?.caption_peer === true ? o.caption : null; sent.push({ ...o, manifestCaption: cap }); return { id: 'ab'.repeat(16), to: o.to, name: o.f.name, size: 4000, sha256: SHA, state: 'offered', ...(cap && { caption: cap }) }; },
  }, { get: (t, k) => (k in t ? t[k] : () => undefined) });
  const page = makePage({ makeCarrier: () => carrier, link: {}, linksFile: 'cap.links.json', codeKind: () => 'invite', unlogged: /^sigelo-device\//,
    store: { readHistory: () => hist.t, append: (l) => { hist.t += l; }, clearHistory: () => { hist.t = ''; }, readData: () => data.t, writeData: (t) => { data.t = t; } },
    hooks: { me: () => ({ did: ME, original: ME, chain: [ME] }), defer: (f) => setTimeout(f, 0), every: () => null, dropFiles: true,
      transfers: { lib, identity: 'cap.json', make: () => noop } } });
  const call = async (m, path, b) => { const [status, body] = await page.dispatch(m, new URL(`http://127.0.0.1${path}`), b); return { status, body }; };
  const shot = { type: 'image/jpeg', data: '/9j/4A==', w: 4, h: 3 };
  const KEYS = ['data', 'h', 'name', 'sha256', 'size', 'type', 'w'];
  const r1 = await call('POST', '/api/transfers/send', { to: NEW, path: '/pics/IMG_1.jpg', photo: shot, caption: '  The view from the top  ' });
  const w1 = wire.filter((x) => x.to === NEW);
  ok(r1.status === 200 && sent[0].caption === 'The view from the top' && sent[0].manifestCaption === 'The view from the top' && w1.length === 1 && w1[0].label === 'sigelo-photo/0' && w1[0].content.caption === 'The view from the top'
    && w1[0].content.sha256 === SHA, `caption to an app that takes them: one message, the preview and the manifest carry it (trimmed), no text after it (${JSON.stringify(w1.map((x) => [x.label, x.content.caption]))})`);
  const r2 = await call('POST', '/api/transfers/send', { to: OLDA, path: '/pics/IMG_2.jpg', photo: shot, caption: 'For you' });
  const w2 = wire.filter((x) => x.to === OLDA);
  ok(r2.status === 200 && sent[1].manifestCaption === null && w2.length === 2 && w2[0].label === 'sigelo-photo/0' && Object.keys(w2[0].content).sort().join() === KEYS.join()
    && w2[1].content === 'For you' && w2[1].label === reLabel(quoteKey({ kind: 'photo', sha256: SHA }), true),
    `the older-app fallback: the preview with exactly its old members (an app before captions keeps it), then the caption as a reply to the picture (re/<h of "sigelo-photo/0 <sha256>">/s) (${JSON.stringify(w2.map((x) => [x.label, typeof x.content === 'string' ? x.content : Object.keys(x.content).join()]))})`);
  const mine = (await call('GET', `/api/messages?contact=${q(OLDA)}&peek=1`)).body.messages;
  ok(mine.length === 1 && mine[0].photo?.caption === 'For you' && mine[0].text === 'Photo', `here: one bubble, the photo with its caption; the fallback text is no bubble of its own (${JSON.stringify(mine.map((m) => [m.text, m.photo?.caption]))})`);
  const r3 = await call('POST', '/api/transfers/send', { to: NEW, path: '/docs/plan.pdf', caption: 'the plan' }), r4 = await call('POST', '/api/transfers/send', { to: NEW, path: '/docs/x.pdf', caption: 'bad\u0007' });
  const fm = (await call('GET', `/api/messages?contact=${q(NEW)}&peek=1`)).body.messages;
  ok(r3.status === 200 && sent[2].manifestCaption === 'the plan' && fm.at(-1)?.file?.caption === 'the plan' && r4.status === 400 && r4.body.error?.check === 'caption',
    `a file with a caption: its manifest carries it, its bubble shows it; a control character refused 400 caption (${JSON.stringify([fm.at(-1)?.file, r4.body])})`);
  // The preview refused after the file was offered (not queued): the send is not refused (a Retry would offer the file
  // again); the answer and the bubble say the preview failed.
  {
    const was = real.sendAll, n0 = sent.length;
    real.sendAll = async () => { throw Object.assign(new Error('the relay refused it'), { check: 'quota' }); };
    const rf = await call('POST', '/api/transfers/send', { to: NEW, path: '/pics/IMG_f.jpg', photo: shot });
    real.sendAll = was;
    const pb = (await call('GET', `/api/messages?contact=${q(NEW)}&peek=1`)).body.messages.find((m) => m.photo?.name === 'IMG_f.jpg');
    ok(rf.status === 200 && rf.body.preview === 'failed' && sent.length === n0 + 1 && pb?.status === 'refused' && pb.code === 'quota',
      `the preview refused after the offer: the send answers 200 with preview: failed (one offer, nothing to retry), its bubble refused (${JSON.stringify([rf.status, rf.body.preview, pb?.status, pb?.code])})`);
  }
  // Received: a preview with a caption and a file whose manifest had one (the item carries it); a reply to the photo quotes its caption.
  box[ME].push({ from: NEW, name: 'nu', label: 'sigelo-photo/0', content: { ...shot, sha256: 'ef'.repeat(32), size: 3000, name: 'IMG_9.jpg', caption: 'Look!' }, iat: now() });
  box[ME].push({ type: 'file', id: 'f1', from: NEW, contact: 'nu', label: 'sigelo-file/0', name: 'notes.txt', size: 12, sha256: '12'.repeat(32), path: 'cap/files/notes.txt', transfer: 'cd'.repeat(16), caption: 'my notes', iat: now() });
  box[ME].push({ from: NEW, name: 'nu', label: reLabel(quoteKey({ kind: 'photo', sha256: 'ef'.repeat(32) }), true), content: 'And this one?', iat: now() });
  // An older copy of the checker sees the preview's extra member: shown how photo.mjs checks it (the members exactly) before captions.
  await page.drain(); await new Promise((r) => setTimeout(r, 5)); await page.serial(async () => {});
  const inm = (await call('GET', `/api/messages?contact=${q(NEW)}&peek=1`)).body.messages, ph = inm.find((m) => m.photo?.name === 'IMG_9.jpg'), fl = inm.find((m) => m.file?.name === 'notes.txt'), rp = inm.find((m) => m.text === 'And this one?');
  ok(ph?.photo.caption === 'Look!' && fl?.file.caption === 'my notes' && rp?.re?.n === ph.n && rp.re.media?.kind === 'photo' && rp.re.media.caption === 'Look!',
    `received: the photo with its caption, the file with its manifest's; a reply to the photo found by the photo's key, its quote the caption (${JSON.stringify([ph?.photo?.caption, fl?.file?.caption, rp?.re])})`);
  const st = (await call('GET', '/api/state')).body, last = [...st.groups.contacts, ...st.groups.mine].find((c) => c.did === OLDA)?.last;
  ok(last?.text === 'For you', `the chat list's last line: the caption, not "Photo" (${JSON.stringify(last)})`);
  // Deleted, the caption that went after it as a reply goes too (the sender recorded it with the photo: cap_after): on all my
  // devices (the free record names both) and everywhere (the Delete for both names both); the toast's "both sides" true.
  {
    const capD = descOf({ kind: 'out', text: 'For you', at: 0 }).h, photoN = mine[0].n;
    const frees = () => Object.values(JSON.parse(data.t).storage.frees).filter((f) => f.chat === OLDA && f.only);
    const da = await call('POST', '/api/storage/delete', { contact: OLDA, n: [photoN], where: 'all' });
    const fa = frees().at(-1);
    ok(da.status === 200 && fa?.only.length === 2 && fa.only.some((x) => x.h === capD && x.by === 's') && !(await call('GET', `/api/messages?contact=${q(OLDA)}&peek=1`)).body.messages.some((m) => m.n === photoN),
      `Delete on all my devices: the photo and its caption's reply named (${JSON.stringify(fa?.only)})`);
    // Again, everywhere (Delete for both on): one more photo with a caption to the older app.
    await call('POST', '/api/storage/both', { contact: OLDA, do: 'propose' });
    box[ME].push({ from: OLDA, name: 'ol', label: 'sigelo-both/0', content: { do: 'accept' }, iat: now() });
    await page.drain(); await new Promise((r) => setTimeout(r, 5)); await page.serial(async () => {});
    await call('POST', '/api/transfers/send', { to: OLDA, path: '/pics/IMG_3.jpg', photo: shot, caption: 'For you' });
    const p3 = (await call('GET', `/api/messages?contact=${q(OLDA)}&peek=1`)).body.messages.find((m) => m.photo?.name === 'IMG_3.jpg');
    wire.splice(0);
    const de = await call('POST', '/api/storage/delete', { contact: OLDA, n: [p3.n], where: 'everywhere' });
    const bw = wire.filter((x) => x.to === OLDA && x.label === 'sigelo-both/0' && x.content.do === 'delete');
    ok(de.status === 200 && bw.length === 1 && bw[0].content.msgs.length === 2 && bw[0].content.msgs.some((x) => x.h === capD && x.by === 's') && frees().at(-1)?.only.length === 2,
      `Delete everywhere: the Delete for both names the photo and its caption's reply, so neither stays on their side (${JSON.stringify(bw.map((x) => x.content))})`);
    // To an app that takes captions: one message, nothing more named.
    const dn = await call('POST', '/api/storage/delete', { contact: NEW, n: [fm.at(-1).n], where: 'all' });
    ok(dn.status === 200 && frees().length >= 2 && Object.values(JSON.parse(data.t).storage.frees).filter((f) => f.chat === NEW && f.only).at(-1)?.only.length === 1, 'a caption the file carried: only the file named');
  }

  // Saved messages (UI-API.md "Saved messages"): a photo and a file with captions into the chat with yourself are prepared as any
  // send (metadata), then kept here as mine: no transfer offered (sendTo), no preview or caption on the wire, nothing for a relay.
  {
    const w0 = wire.length, s0 = sent.length;
    const sp = await call('POST', '/api/transfers/send', { to: ME, path: '/pics/IMG_7.jpg', photo: shot, caption: 'the receipt' });
    const sf = await call('POST', '/api/transfers/send', { to: ME, path: '/docs/plan.pdf', caption: 'for later' });
    const st = await call('POST', '/api/transfers/send', { to: ME, path: '/docs/x.pdf', topic: 'k7f3q2' });
    const sm = (await call('GET', `/api/messages?contact=${q(ME)}&peek=1`)).body;
    const ph = sm.messages?.find((m) => m.photo), fl = sm.messages?.find((m) => m.file);
    ok(sp.status === 200 && sp.body.saved === true && sf.status === 200 && st.status === 400 && wire.length === w0 && sent.length === s0 && sm.saved === true
      && ph?.dir === 'out' && ph.photo.caption === 'the receipt' && fl?.file.caption === 'for later' && fl.file.transfer === null,
      `Saved messages: a photo and a file with captions kept here, nothing sent (wire ${wire.length - w0}, transfers ${sent.length - s0}); a topic 400 (${JSON.stringify([sp.body, st.status])})`);
  }
  // Albums (photo.mjs album, UI-API.md "Albums"): the photos and videos of one send share an id. To an app that shows albums
  // (album_peer: its receipts said album: 1) the previews and the manifests carry it; to an older one (it checks a preview's
  // members exactly) nothing more goes; here the records carry it either way, so this chat shows them as one album.
  {
    persons[NEW].album_peer = true;
    const A = '0123456789abcdef', w0 = wire.length, s0 = sent.length;
    const a1 = await call('POST', '/api/transfers/send', { to: NEW, path: '/pics/IMG_4.jpg', photo: shot, caption: 'first', album: A });
    const a2 = await call('POST', '/api/transfers/send', { to: NEW, path: '/pics/IMG_5.jpg', photo: shot, album: A });
    const a3 = await call('POST', '/api/transfers/send', { to: NEW, path: '/pics/clip.mp4', album: A });
    const pw = wire.slice(w0).filter((x) => x.label === 'sigelo-photo/0');
    ok([a1, a2, a3].every((r) => r.status === 200) && pw.length === 2 && pw.every((x) => x.content.album === A && checkPhoto(x.content).album === A) && pw[0].content.caption === 'first'
      && sent.slice(s0).map((x) => x.album).join() === [A, A, A].join(), `to an app that shows albums: both previews and the video's manifest carry the album id (${JSON.stringify(pw.map((x) => x.content.album))})`);
    const B = 'fedcba9876543210', w1 = wire.length, s1 = sent.length;
    await call('POST', '/api/transfers/send', { to: OLDA, path: '/pics/IMG_6.jpg', photo: shot, album: B });
    await call('POST', '/api/transfers/send', { to: OLDA, path: '/pics/IMG_7.jpg', photo: shot, album: B });
    const ow = wire.slice(w1).filter((x) => x.label === 'sigelo-photo/0');
    ok(ow.length === 2 && ow.every((x) => Object.keys(x.content).sort().join() === KEYS.join()) && sent.slice(s1).every((x) => x.album === undefined),
      `to an older app: the previews with exactly their old members, no album in the manifest (${JSON.stringify(ow.map((x) => Object.keys(x.content)))})`);
    const mn = (await call('GET', `/api/messages?contact=${q(NEW)}&peek=1`)).body.messages.filter((m) => m.dir === 'out' && (m.photo?.album ?? m.file?.album) === A);
    const mo = (await call('GET', `/api/messages?contact=${q(OLDA)}&peek=1`)).body.messages.filter((m) => m.dir === 'out' && m.photo?.album === B);
    ok(mn.length === 3 && mn[0].photo?.caption === 'first' && mn[2].file?.name === 'clip.mp4' && mo.length === 2, `here: the three records carry the album to the new app, the two to the older app too (${mn.length}, ${mo.length})`);
    const bad = await call('POST', '/api/transfers/send', { to: NEW, path: '/pics/IMG_8.jpg', photo: shot, album: 'XYZ' });
    ok(bad.status === 400 && bad.body.error?.check === 'body', `a malformed album id: 400 body (${JSON.stringify(bad.body)})`);
    // Received: two previews and a video's file with one album id; one preview from an older app with none.
    const C = '1111222233334444';
    box[ME].push({ from: NEW, name: 'nu', label: 'sigelo-photo/0', content: { ...shot, sha256: 'a1'.repeat(32), size: 3000, name: 'IMG_21.jpg', album: C, caption: 'one' }, iat: now() });
    box[ME].push({ from: NEW, name: 'nu', label: 'sigelo-photo/0', content: { ...shot, sha256: 'a2'.repeat(32), size: 3000, name: 'IMG_22.jpg', album: C }, iat: now() });
    box[ME].push({ type: 'file', id: 'f2', from: NEW, contact: 'nu', label: 'sigelo-file/0', name: 'clip.mp4', size: 12, sha256: 'a3'.repeat(32), path: 'cap/files/clip.mp4', transfer: 'ce'.repeat(16), album: C, iat: now() });
    box[ME].push({ from: OLDA, name: 'ol', label: 'sigelo-photo/0', content: { ...shot, sha256: 'a4'.repeat(32), size: 3000, name: 'IMG_23.jpg' }, iat: now() });
    box[ME].push({ from: NEW, name: 'nu', label: 'sigelo-photo/0', content: { ...shot, sha256: 'a5'.repeat(32), size: 3000, name: 'IMG_24.jpg', album: 'NOT-HEX' }, iat: now() });
    await page.drain(); await new Promise((r) => setTimeout(r, 5)); await page.serial(async () => {});
    const rn = (await call('GET', `/api/messages?contact=${q(NEW)}&peek=1`)).body.messages, ro = (await call('GET', `/api/messages?contact=${q(OLDA)}&peek=1`)).body.messages;
    const got = rn.filter((m) => m.dir === 'in' && (m.photo?.album ?? m.file?.album) === C), old = ro.find((m) => m.photo?.name === 'IMG_23.jpg');
    ok(got.length === 3 && got[0].photo.caption === 'one' && got[2].file?.name === 'clip.mp4' && old && old.photo.album === undefined && !rn.some((m) => m.photo?.name === 'IMG_24.jpg'),
      `received: the two previews and the video's file with their album id; an older app's preview without one; a malformed id dropped as any bad preview (${JSON.stringify(got.map((m) => m.photo?.name ?? m.file?.name))})`);
  }
}

{
  // Pins (UI-API.md "Pins"): a message pinned in a contact's chat or a topic is mine only (nothing goes to them); several, the
  // newest first; Unpin. A chat pinned to the top of Chats, in pin order; archived ones never. Saved messages: the chat with
  // yourself, never sent anywhere (the stand-in carrier counts every envelope: none), pinned by default, its messages pinned too.
  const PA = 'did:sigelo:zPinAna1111', PB = 'did:sigelo:zPinBo22222';
  box[PA] = []; box[PB] = [];
  const pa = world(PA, 'pa', [[PB, 'pb']]), pb = world(PB, 'pb', [[PA, 'pa']]);
  const dr = async () => { for (const w of [pa, pb]) await w.page.drain(); await new Promise((r) => setTimeout(r, 5)); for (const w of [pa, pb]) await w.page.serial(async () => {}); };
  for (const x of ['one', 'two', 'three']) await send(pb, PA, x);
  await dr();
  const top = await pa.call('POST', '/api/topics', { contact: PB, name: 'Trip' }), trip = top.body.topic.id;
  await dr();
  await send(pb, PA, 'in the topic', trip);
  await dr();
  const gm = await msgs(pa, PB, null, true), n1 = gm.find((m) => m.text === 'one').n, n3 = gm.find((m) => m.text === 'three').n;
  const w0 = pa.wire.length, r0 = pa.receipts.length;
  const p1 = await pa.call('POST', '/api/pin', { contact: PB, n: n1, on: true }), p3 = await pa.call('POST', '/api/pin', { contact: PB, n: n3, on: true });
  const tn = (await msgs(pa, PB, trip, true)).find((m) => m.text === 'in the topic').n, pt = await pa.call('POST', '/api/pin', { contact: PB, topic: trip, n: tn, on: true });
  const view = (await pa.call('GET', `/api/messages?contact=${q(PB)}&peek=1`)).body.pins, tview = (await pa.call('GET', `/api/messages?contact=${q(PB)}&topic=${trip}&peek=1`)).body.pins;
  ok(p1.status === 200 && p1.body.pinned === true && p3.body.pins.length === 2 && view.map((x) => x.text).join() === 'three,one' && view[0].n === n3 && pt.status === 200 && tview.length === 1 && tview[0].text === 'in the topic'
    && pa.wire.length === w0 && pa.receipts.length === r0 && Array.isArray(JSON.parse(pa.page.data ? JSON.stringify(pa.page.data) : '{}').pins?.[PB]),
    `POST /api/pin: General's two pins newest first, the topic's its own; nothing went to pb (wire ${pa.wire.length - w0}) (${JSON.stringify(view)})`);
  const un = await pa.call('POST', '/api/pin', { contact: PB, n: n3, on: false }), bad = await Promise.all([pa.call('POST', '/api/pin', { contact: PB, n: n1 }), pa.call('POST', '/api/pin', { contact: PB, n: 99999, on: true }), pa.call('POST', '/api/pin', { contact: 'did:sigelo:zNobody', n: 1, on: true })]);
  ok(un.status === 200 && un.body.pins.map((x) => x.text).join() === 'one' && bad.map((r) => r.status).join() === '400,404,404', 'Unpin leaves the other; on missing 400, an unknown message or chat 404');
  // Pinned chats: General, then the topic; in state with when; archive refused while pinned? No: archiving unpins; pinning an archived one 409.
  const c1 = await pa.call('POST', '/api/pin-chat', { contact: PB, on: true }), c2 = await pa.call('POST', '/api/pin-chat', { contact: PB, topic: trip, on: true });
  const s1 = await contact(pa, PB);
  ok(c1.status === 200 && c1.body.chat === PB && Number.isSafeInteger(c1.body.pinned) && c2.body.chat === `${PB}#${trip}` && s1.pinned === c1.body.pinned && s1.topics.find((t) => t.id === trip).pinned === c2.body.pinned && pa.wire.length === w0,
    `POST /api/pin-chat: General and a topic pinned, their pinned in state; nothing sent (${JSON.stringify([c1.body, c2.body])})`);
  await pa.call('POST', '/api/archive', { contact: PB, topic: trip, on: true });
  const c3 = await pa.call('POST', '/api/pin-chat', { contact: PB, topic: trip, on: true }), s2 = await contact(pa, PB);
  ok(s2.topics.find((t) => t.id === trip).pinned === null && s2.topics.find((t) => t.id === trip).archived === true && c3.status === 409 && c3.body.error.check === 'archived' && s2.pinned === c1.body.pinned,
    'archiving a pinned chat unpins it; an archived chat cannot be pinned (409 archived); General stays pinned');
  const c4 = await pa.call('POST', '/api/pin-chat', { contact: PB, on: false }), c5 = await pa.call('POST', '/api/pin-chat', { contact: PB });
  ok(c4.status === 200 && c4.body.pinned === null && (await contact(pa, PB)).pinned === null && c5.status === 400, 'Unpin from the top: pinned null; on missing 400');
  // Saved messages: its own state, pinned at first; a text, a reply in it and a forward into it kept here; nothing to any relay.
  const sv0 = (await state(pa)).saved, wS = pa.wire.length, rS = pa.receipts.length, boxB = box[PB].length;
  const t1 = await send(pa, PA, 'buy milk'), t2 = await pa.call('POST', '/api/send', { to: PA, text: 'and bread', re: t1.body.n }), t3 = await pa.call('POST', '/api/send', { to: PA, text: 'one', fwd: true });
  const badS = await Promise.all([pa.call('POST', '/api/send', { to: PA, text: 'x', topic: trip }), pa.call('POST', '/api/send', { to: PA, text: '  ' }), pa.call('POST', '/api/send', { to: PA, statement: 'x' })]);
  await dr();
  const sm = (await pa.call('GET', `/api/messages?contact=${q(PA)}`)).body, sv1 = (await state(pa)).saved;
  ok(sv0?.did === PA && Number.isSafeInteger(sv0.pinned) && sv0.count === 0 && t1.status === 200 && t1.body.did === PA && t1.body.kind === 'out' && t2.status === 200 && t3.status === 200
    && sm.saved === true && sm.messages.map((m) => m.text).join() === 'buy milk,and bread,one' && sm.messages[1].re?.n === t1.body.n && sm.messages[2].fwd === true
    && badS.map((r) => r.status).join() === '400,400,400' && sv1.count === 3 && sv1.last.text === 'one' && sv1.last.dir === 'out',
    `Saved messages: state.saved {did: my own, pinned}; a text, a reply, a forward kept; a topic, an empty text, a statement 400 (${JSON.stringify(sv1)})`);
  ok(pa.wire.length === wS && pa.receipts.length === rS && box[PB].length === boxB && box[PA].length === 0 && !(await state(pa)).groups.contacts.some((c) => c.did === PA),
    `Saved messages: no envelope for a relay (the stand-in carrier sent ${pa.wire.length - wS}, receipts ${pa.receipts.length - rS}); no contact of my own DID`);
  const sp = await pa.call('POST', '/api/pin', { contact: PA, n: t1.body.n, on: true }), spv = (await pa.call('GET', `/api/messages?contact=${q(PA)}&peek=1`)).body.pins;
  const hits = (await pa.call('GET', `/api/search?q=milk`)).body.hits, one = (await pa.call('GET', `/api/search?q=bread&contact=${q(PA)}`)).body.hits;
  const read = await pa.call('POST', '/api/read', { contact: PA }), arch = await pa.call('POST', '/api/archive', { contact: PA, on: true });
  const unS = await pa.call('POST', '/api/pin-chat', { contact: PA, on: false }), sv2 = (await state(pa)).saved;
  const delAll = await pa.call('POST', '/api/storage/delete', { contact: PA, n: [t3.body.n], where: 'everywhere' }), delHere = await pa.call('POST', '/api/storage/delete', { contact: PA, n: [t3.body.n], where: 'here' });
  ok(sp.status === 200 && spv[0]?.text === 'buy milk' && hits.some((x) => x.chat === PA && x.name === 'Saved messages') && one.length === 1 && read.status === 200 && arch.status === 404
    && unS.status === 200 && sv2.pinned === null && delAll.status === 409 && delAll.body.error.check === 'saved' && delHere.status === 200 && pa.wire.length === wS,
    `Saved messages: a pin, search (all chats and this one), read is nothing, never archived (404), unpinned from the top, Delete for both refused, here deleted; still nothing sent (${JSON.stringify([arch.status, delAll.body])})`);
  // Its pin record: under my own DID (sync.mjs project self), the other kinds as the records carry them.
  const proj = SY.project({ contacts: [{ did: PB, name: 'pb', tier: 'friend' }], data: pa.page.data, self: PA });
  ok(proj.get(`pins/${PB}`)?.msgs.length === 1 && proj.get(`pins/${PB}/${trip}`)?.msgs.length === 1 && proj.get(`pins/${PA}`)?.msgs.length === 1 && !proj.has(`pin/${PB}`) && !proj.has(`pin/${PA}`)
    && !SY.project({ contacts: [], data: pa.page.data }).has(`pins/${PA}`),
    `project: pins/<DID>[/<topic>] and pins/<own DID> (with self) as records; unpinned chats none (${[...proj.keys()].filter((k) => k.startsWith('pin')).join(' ')})`);
}

// A chat cleared, or its newest messages deleted here, then the page started again: a new message comes in unread (numbers go on
// above every read mark; a cleared chat's read marks go with it).
{
  const P1 = 'did:sigelo:zPee666666', P2 = 'did:sigelo:zQuu777777';
  box[P1] = []; box[P2] = [];
  let p1 = world(P1, 'p1', [[P2, 'p2']]);
  const p2 = world(P2, 'p2', [[P1, 'p1']]);
  const dr = async () => { for (const w of [p1, p2]) await w.page.drain(); await new Promise((r) => setTimeout(r, 5)); for (const w of [p1, p2]) await w.page.serial(async () => {}); };
  const unread = async () => (await contact(p1, P2))?.unread;
  for (const t of ['one', 'two', 'three']) await send(p2, P1, t);
  await dr();
  await p1.call('POST', '/api/read', { contact: P2 });
  const u0 = await unread(), cl = await p1.call('POST', '/api/history/clear', { contact: P2, files: false });
  p1 = world(P1, 'p1', [[P2, 'p2']], p1.kept);   // the page again, over the same store
  await send(p2, P1, 'after the clear');
  await dr();
  const u1 = await unread();
  await p1.call('POST', '/api/read', { contact: P2 });
  const mine = (await msgs(p1, P2, null, true)).filter((m) => m.dir === 'in'), del = await p1.call('POST', '/api/storage/delete', { contact: P2, n: mine.map((m) => m.n), where: 'here' });
  p1 = world(P1, 'p1', [[P2, 'p2']], p1.kept);
  await send(p2, P1, 'after the delete');
  await dr();
  const u2 = await unread(), last = (await msgs(p1, P2, null, true)).at(-1);
  ok(u0 === 0 && cl.status === 200 && u1 === 1 && del.status === 200 && u2 === 1 && last?.text === 'after the delete',
    `a chat cleared, or its newest messages deleted here, then a restart: the next message is unread (${JSON.stringify([u0, cl.status, u1, del.status, u2, last?.text])})`);
}

for (const f of fails) console.log('FAIL ' + f);
if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
console.log(`ALL PASS (${count})`);
process.exit(0);
