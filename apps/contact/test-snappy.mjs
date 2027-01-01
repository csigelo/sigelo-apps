// SPDX-License-Identifier: AGPL-3.0-only
// The page's lanes (page.mjs "Writes, one at a time", UI-API.md "Performance trace"), over a stand-in carrier whose relay is
// slow: a send waiting for the relay's acknowledgement, and a seen receipt waiting for it, hold no other route; a read mark,
// a tag, the state answer at once (their wait in the writes lane ~0, dispatch's timing says so); the send is recorded once
// the relay took it, as before. Then GET /api/state's time with 30 contacts and 20 000 messages (printed; a generous budget).
//   node apps/contact/test-snappy.mjs   → ALL PASS (n)
import { makePage } from './page.mjs';

let count = 0;
const fails = [];
const ok = (cond, what) => { count++; if (!cond) fails.push(what); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
setTimeout(() => { console.log(`FAIL the run did not finish in 60 s (${count} checks so far)`); process.exit(1); }, 60000).unref();

const ME = 'did:sigelo:zMe0000001';
function world(n, msgs = 0) {
  const persons = {};
  for (let i = 0; i < n; i++) { const d = `did:sigelo:zP${String(i).padStart(8, '0')}`; persons[d] = { did: d, name: `p${i}`, chain: [d], revoked: false, pair: 'p', seen_upto: null, seen_topics: {}, tier: 'friend', presence: 'deny', prekeys: true, seen_peer: true }; }
  const R = { hold: null, sent: [], seen: [] };
  const real = {
    relay: 'relay.test', filesDir: 'cs/files',
    contacts: () => ({ contacts: Object.values(persons), invites: [], answers: [], failed: [], renewing: [], publics: [] }),
    platform: { files: { read: () => null, remove: () => {}, write: () => {} } },
    inbox: async () => ({ messages: [], events: [], dropped: {} }),
    // The relay's acknowledgement: R.hold until released.
    sendAll: async (to, texts) => { if (R.hold) await R.hold.p; R.sent.push([to, texts[0]]); return [{ status: 'sent', id: `m${R.sent.length}`, to }]; },
    seen: async (to, upto) => { if (R.hold) await R.hold.p; R.seen.push([to, upto]); return { status: 'sent' }; },
    clockOffset: () => 0,
    mirrorTo: () => [],
  };
  const carrier = new Proxy(real, { get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : () => undefined) });
  const ds = Object.keys(persons), at = Math.floor(Date.now() / 1000) - msgs;
  let hist = '';
  for (let i = 0; i < msgs; i++) hist += JSON.stringify({ n: i + 1, at: at + i, kind: i % 3 ? 'in' : 'out', did: ds[i % ds.length], text: `message ${i}`, ...(i % 3 ? { iat: at + i } : { status: 'sent', id: `h${i}` }) }) + '\n';
  const data = { t: '' }, H = { t: hist };
  const page = makePage({ makeCarrier: () => carrier, link: {}, linksFile: 'sn.links.json', codeKind: () => 'invite', unlogged: /^sigelo-device\//,
    store: { readHistory: () => H.t, append: (l) => { H.t += l; }, clearHistory: () => { H.t = ''; }, readData: () => data.t, writeData: (t) => { data.t = t; } },
    hooks: { me: () => ({ did: ME, original: ME, chain: [ME] }), defer: (f) => setTimeout(f, 0), every: () => null, dropFiles: true } });
  const call = async (m, path, b, tm = null) => { const [status, body] = await page.dispatch(m, new URL(`http://127.0.0.1${path}`), b, tm); return { status, body }; };
  return { page, call, R, ds };
}
const timed = async (f) => { const t0 = performance.now(); const r = await f(); return { r, ms: performance.now() - t0 }; };

{
  const { page, call, R, ds } = world(3, 30);
  try { await page.start(); } catch {}
  const [A, Bo] = ds;
  // The relay slow: a send waits for its acknowledgement.
  let release; R.hold = { p: new Promise((r) => { release = r; }) };
  const stm = {}, sendP = call('POST', '/api/send', { to: A, text: 'hello there' }, stm);
  await sleep(20);
  const tagTm = {}, tag = await timed(() => call('POST', '/api/tag', { contact: Bo, tags: ['work'] }, tagTm));
  const readTm = {}, read = await timed(() => call('POST', '/api/read', { contact: Bo }, readTm));
  const st = await timed(() => call('GET', '/api/state'));
  ok(tag.r.status === 200 && tag.ms < 200 && tagTm.wait < 50, `a tag while a send waits for the relay: answered at once (${Math.round(tag.ms)} ms, ${Math.round(tagTm.wait)} ms in the queue)`);
  ok(read.r.status === 200 && read.ms < 200 && readTm.wait < 50, `a read mark while a send waits for the relay: answered at once (${Math.round(read.ms)} ms, ${Math.round(readTm.wait)} ms in the queue)`);
  ok(st.r.status === 200 && st.ms < 200, `the state while a send waits: at once (${Math.round(st.ms)} ms)`);
  // A second send waits for the first (the send lane keeps their order), and neither is recorded before the relay took it.
  const s2 = call('POST', '/api/send', { to: A, text: 'second' });
  await sleep(20);
  ok(R.sent.length === 0 && !page.recs.some((r) => r.kind === 'out' && r.text === 'hello there'), 'the send is recorded once the relay took it, not before (as before)');
  release(); R.hold = null;
  const [r1, r2] = await Promise.all([sendP, s2]);
  ok(r1.status === 200 && r1.body.status === 'sent' && r2.body.status === 'sent' && R.sent.map((x) => x[1]).join() === 'hello there,second' && r1.body.n < r2.body.n,
    `the sends go in their order, each answered with its record (${JSON.stringify([r1.body.status, r2.body.status, R.sent])})`);
  ok(stm.net >= 15 && stm.wait < 50, `the send's timing: its wait on the relay (net ${Math.round(stm.net)} ms), not in the writes queue (${Math.round(stm.wait)} ms)`);
  // A refusal still comes back as the route's (body checked in the writes lane).
  const bad = await call('POST', '/api/send', { to: A, text: '' });
  ok(bad.status === 400 && bad.body.error.check === 'body', `an empty text: refused, 400 body (${JSON.stringify(bad.body)})`);
  // A seen receipt held by the relay: the next write does not wait for it.
  R.hold = { p: new Promise((r) => { release = r; }) };
  page.recs.push({ n: 999, at: Math.floor(Date.now() / 1000), kind: 'in', did: A, text: 'new one', iat: Math.floor(Date.now() / 1000) });
  await call('POST', '/api/read', { contact: A });
  const t2 = {}, tag2 = await timed(() => call('POST', '/api/tag', { contact: A, tags: ['x'] }, t2));
  ok(tag2.ms < 200 && t2.wait < 50, `a write while a seen receipt waits for the relay: at once (${Math.round(tag2.ms)} ms, ${Math.round(t2.wait)} ms queued)`);
  try { await page.halt?.(); } catch {}
}

// Seen receipts off, set while receipts wait in their lane: it governs the reads after it, never one made before it. Bo's read
// (receipts on) queued behind A's receipt the relay holds, then receipts turned off: Bo's receipt still names what he read; a
// read after the switch sends none. (On a fast machine the setting overtook the lane and a read made while on went out as 0.)
{
  const { page, call, R, ds } = world(3, 30);
  try { await page.start(); } catch {}
  await sleep(50);
  const [, Bo, A] = ds, bos = page.recs.filter((r) => r.kind === 'in' && r.did === Bo);
  let release; R.hold = { p: new Promise((r) => { release = r; }) };
  const before = R.seen.length;
  await call('POST', '/api/read', { contact: A });
  await call('POST', '/api/read', { contact: Bo, upto: bos[0].n });
  const off = await call('POST', '/api/settings', { seen_receipts: false });
  const rest = await call('POST', '/api/read', { contact: Bo });
  release(); R.hold = null;
  await sleep(50);
  const bo = R.seen.slice(before).filter(([to]) => to === Bo), a = R.seen.slice(before).filter(([to]) => to === A);
  ok(off.status === 200 && off.body.seen_receipts === false && rest.body.moved === true && a.length === 1 && a[0][1] > 0 && bo.length === 1 && bo[0][1] === bos[0].iat,
    `a read, then seen receipts off while receipts wait: that read's receipt goes as read (${bos[0].iat}); the read after the switch sends none (${JSON.stringify([R.seen.slice(before), off.status])})`);
  try { await page.halt?.(); } catch {}
}

{
  const { page, call } = world(30, 20000);
  try { await page.start(); } catch {}
  await call('GET', '/api/state');
  const ms = [];
  for (let i = 0; i < 5; i++) ms.push((await timed(() => call('GET', '/api/state'))).ms);
  const avg = Math.round(ms.reduce((a, x) => a + x, 0) / ms.length);
  console.log(`GET /api/state, 30 contacts, 20 000 messages: ${avg} ms (avg of 5)`);
  ok(avg < 250, `GET /api/state with 30 contacts and 20 000 messages: under 250 ms (${avg} ms)`);
  try { await page.halt?.(); } catch {}
}

for (const f of fails) console.log('FAIL ' + f);
if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
console.log(`ALL PASS (${count})`);
process.exit(0);
