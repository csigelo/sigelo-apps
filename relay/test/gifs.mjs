#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// relay/test/gifs.mjs — GIF search through the relay (gifs.mjs) against a fake Tenor: the route off without a
// key (503 gifs_off), the answer's shape (relay paths only, never the provider's addresses or the key), no
// header of the client passed on and none of the provider's passed back, the 10-minute cache, the brakes per
// network (429 with Retry-After), the loop streamed and capped, the still cached, an id from an older search,
// the provider failing, the count in the operator's /stats only, no query word in the log. Prints "ALL PASS (n)".
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startRelay } from '../server.mjs';
import { GIF_MAX } from '../gifs.mjs';

let n = 0, failed = 0;
const ok = (cond, what) => { n++; if (cond) console.log(`ok ${what}`); else { failed++; console.log(`FAIL ${what}`); } };
setTimeout(() => { console.log(`FAIL the run did not finish in 60 s (${n} checks so far)`); process.exit(1); }, 60000).unref();

// ---- the fake Tenor: /v2/search, /v2/posts, /media/<file>; every request kept
const seen = [];
const LOOP = Buffer.alloc(150 * 1024, 7), STILL = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
let fake;
const furl = () => `http://127.0.0.1:${fake.address().port}`;
const result = (id, over = {}) => ({ id, title: `cat ${id}`, content_description: '', media_formats: {
  tinymp4: { url: `${furl()}/media/${id}.mp4`, dims: [220, 124], size: LOOP.length },
  tinygifpreview: { url: `${furl()}/media/${id}.png`, dims: [220, 124], size: STILL.length }, ...over } });
fake = createServer((req, res) => {
  const u = new URL(req.url, 'http://fake');
  seen.push({ url: req.url, headers: { ...req.headers }, path: u.pathname });
  const head = { 'set-cookie': 'tenor_track=1; Path=/', 'x-tenor-trace': 'abc123', server: 'tenor-fake' };
  if (u.pathname === '/v2/search') {
    const q = u.searchParams.get('q');
    if (q === 'boom') { res.writeHead(500, head); return res.end('{}'); }
    const big = { tinymp4: { url: `${furl()}/media/big.mp4`, dims: [1, 1], size: GIF_MAX + 1 }, mp4: undefined };
    const results = q === 'huge' ? [result('h1', big)] : q === 'liar' ? [result('l1', { tinymp4: { url: `${furl()}/media/liar.mp4`, dims: [1, 1], size: 10 } })] : [result('101'), result('102'), result('103', { tinygifpreview: undefined })];
    res.writeHead(200, { ...head, 'content-type': 'application/json' });
    return res.end(JSON.stringify({ results, next: u.searchParams.get('pos') ? '' : '24' }));
  }
  if (u.pathname === '/v2/posts') {
    const id = u.searchParams.get('ids');
    res.writeHead(200, { ...head, 'content-type': 'application/json' });
    return res.end(JSON.stringify({ results: id === 'x999' ? [result('x999')] : [] }));
  }
  if (u.pathname === '/media/liar.mp4') {
    // No length said, then more than GIF_MAX: the relay cuts it.
    res.writeHead(200, { 'content-type': 'video/mp4' });
    const chunk = Buffer.alloc(1024 * 1024, 1);
    let sent = 0;
    const more = () => { while (sent < GIF_MAX + 2 * chunk.length) { sent += chunk.length; if (!res.write(chunk)) return res.once('drain', more); } res.end(); };
    return more();
  }
  if (u.pathname.endsWith('.mp4')) { res.writeHead(200, { ...head, 'content-type': 'video/mp4', 'content-length': String(LOOP.length) }); return res.end(LOOP); }
  if (u.pathname.endsWith('.png')) { res.writeHead(200, { ...head, 'content-type': 'image/png' }); return res.end(STILL); }
  res.writeHead(404); res.end();
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));

let now = Date.parse('2026-12-09T10:00:00Z') / 1000;
const lines = [];
const start = (gifs) => startRelay({ host: 'relay.test', db: join(mkdtempSync(join(tmpdir(), 'sigelo-gifs-')), 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 1000, clock: () => now,
  diskUsed: () => 0.1, log: (l) => lines.push(l), push: false, ...(gifs && { gifs }) });
const KEY = 'test-tenor-key-0123456789';
const PHONE = { 'x-real-ip': '198.51.100.23', 'user-agent': 'PhoneAgent/9.1 (Pixel 8)', 'accept-language': 'pt-PT', cookie: 'sid=phone-secret', referer: 'https://app.invalid/chat', 'x-forwarded-for': '198.51.100.23' };
const get = async (relay, path, headers = PHONE) => {
  const res = await fetch(`http://127.0.0.1:${relay.ports.http}${path}`, { headers });
  const buf = Buffer.from(await res.arrayBuffer());
  let json = null;
  try { json = JSON.parse(buf.toString('utf8')); } catch {}
  return { status: res.status, headers: res.headers, buf, json };
};

// ---- off: no key
{
  const off = await start(null);
  const a = await get(off, '/gifs?q=cats'), b = await get(off, '/gifs/101'), c = await get(off, '/gifs/101/still');
  ok(a.status === 503 && a.json?.check === 'gifs_off' && b.status === 503 && b.json?.check === 'gifs_off' && c.status === 503 && seen.length === 0, 'no RELAY_TENOR_KEY: every /gifs route 503 gifs_off, the provider never asked');
  const st = await get(off, '/gifs/status');
  ok(st.status === 200 && JSON.stringify(st.json) === '{"configured":false}' && seen.length === 0, 'no RELAY_TENOR_KEY: GET /gifs/status → {configured: false}, nothing else, the provider never asked');
  await off.close();
}

const relay = await start({ key: KEY, upstream: `${furl()}/v2`, searches: { n: 5, window: 60 }, media: { n: 50, window: 60 } });
// ---- the status: configured, nothing else, the provider not asked
{
  const st = await get(relay, '/gifs/status');
  ok(st.status === 200 && JSON.stringify(st.json) === '{"configured":true}' && !st.buf.toString('utf8').includes(KEY) && seen.length === 0, 'with a key: GET /gifs/status → {configured: true}, the key never said, the provider not asked');
}
// ---- a search: the answer, what the provider saw, what came back
{
  const r = await get(relay, '/gifs?q=funny%20cats&limit=3');
  const text = r.buf.toString('utf8');
  ok(r.status === 200 && r.json.ok === true && r.json.results.length === 3 && r.json.next === '24', 'GET /gifs?q=…: 200 {ok, results, next}');
  const x = r.json.results[0];
  ok(x.id === '101' && x.title === 'cat 101' && x.url === '/gifs/101' && x.preview === '/gifs/101/still' && x.w === 220 && x.h === 124 && Object.keys(x).sort().join() === 'h,id,preview,title,url,w',
    'a result: {id, title, url, preview, w, h}, url and preview paths on the relay');
  ok(r.json.results[2].preview === null, 'a result without a still: preview null');
  ok(!text.includes(furl()) && !text.includes('/media/') && !text.includes(KEY), 'the answer names neither the provider\'s addresses nor the operator\'s key');
  const s = seen.filter((q) => q.path === '/v2/search');
  const u = new URL(s[0].url, 'http://fake');
  ok(s.length === 1 && u.searchParams.get('q') === 'funny cats' && u.searchParams.get('key') === KEY && u.searchParams.get('client_key') === 'sigelo-relay' && u.searchParams.get('limit') === '3' && u.searchParams.get('contentfilter') === 'medium',
    'the provider gets the words, the operator\'s key, client_key sigelo-relay, the limit, contentfilter medium');
  const h = s[0].headers, all = JSON.stringify(s[0]);
  ok(h['x-real-ip'] === undefined && h['x-forwarded-for'] === undefined && h.cookie === undefined && h.referer === undefined && h.origin === undefined && h['user-agent'] === 'sigelo-relay' && h['accept-language'] !== 'pt-PT',
    'no header of the phone reaches the provider (address, cookie, referrer, user agent, language)');
  ok(!all.includes('198.51.100') && !all.includes('PhoneAgent') && !all.includes('phone-secret'), 'the client\'s address, agent and cookie appear nowhere in the provider\'s request');
  ok(r.headers.get('set-cookie') === null && r.headers.get('x-tenor-trace') === null && r.headers.get('server') === null && r.headers.get('content-type') === 'application/json', 'the provider\'s headers are not passed back (no Set-Cookie, tracing, server)');
}
// ---- the cache: 10 minutes per query (case and spaces folded)
{
  const before = seen.filter((q) => q.path === '/v2/search').length;
  const r = await get(relay, '/gifs?q=Funny%20%20Cats&limit=3', { 'x-real-ip': '198.51.100.24' });
  ok(r.status === 200 && r.json.results.length === 3 && seen.filter((q) => q.path === '/v2/search').length === before, 'the same words within 10 minutes: from the cache, the provider not asked');
  const p = await get(relay, '/gifs?q=funny%20cats&limit=3&pos=24', { 'x-real-ip': '198.51.100.24' });
  ok(p.status === 200 && p.json.next === null && seen.filter((q) => q.path === '/v2/search').length === before + 1 && new URL(seen.at(-1).url, 'http://f').searchParams.get('pos') === '24', 'the next page (pos): asked once; the last page says next null');
  now += 601;
  await get(relay, '/gifs?q=funny%20cats&limit=3', { 'x-real-ip': '198.51.100.24' });
  ok(seen.filter((q) => q.path === '/v2/search').length === before + 2, 'past 10 minutes: asked again');
}
// ---- the brakes: per /24, Retry-After; another network unaffected
{
  now = Math.ceil(now / 60) * 60 + 1;
  const ip = { 'x-real-ip': '203.0.113.5' };
  const rs = [];
  for (let i = 0; i < 6; i++) rs.push(await get(relay, `/gifs?q=dog${i % 2}`, ip));
  ok(rs.slice(0, 5).every((r) => r.status === 200) && rs[5].status === 429 && rs[5].json.check === 'rate' && Number(rs[5].headers.get('retry-after')) > 0, 'the 6th search a minute from one /24: 429 rate with Retry-After (cached answers count too)');
  ok((await get(relay, '/gifs?q=dog0', { 'x-real-ip': '203.0.114.5' })).status === 200, 'another network searches meanwhile');
  now += 60;
  ok((await get(relay, '/gifs?q=dog0', ip)).status === 200, 'the next minute: searches again');
}
// ---- the loop and the still
{
  const before = seen.length;
  const m = await get(relay, '/gifs/101');
  ok(m.status === 200 && m.headers.get('content-type') === 'video/mp4' && m.buf.equals(LOOP) && m.headers.get('set-cookie') === null && m.headers.get('x-tenor-trace') === null, 'GET /gifs/<id>: the loop, video/mp4, the provider\'s headers not passed back');
  const fetched = seen.slice(before);
  ok(fetched.length === 1 && fetched[0].path === '/media/101.mp4' && fetched[0].headers['x-real-ip'] === undefined && fetched[0].headers.cookie === undefined && fetched[0].headers['user-agent'] === 'sigelo-relay', 'the loop fetched by the relay as itself, no header of the phone');
  const s1 = await get(relay, '/gifs/101/still'), n1 = seen.length, s2 = await get(relay, '/gifs/101/still');
  ok(s1.status === 200 && s1.headers.get('content-type') === 'image/png' && s1.buf.equals(STILL) && s2.buf.equals(STILL) && seen.length === n1, 'GET /gifs/<id>/still: the still, cached (the provider asked once)');
  ok((await get(relay, '/gifs/103/still')).json?.check === 'gifs_unknown', 'a GIF without a still: 404 gifs_unknown');
  const old = await get(relay, '/gifs/x999');
  ok(old.status === 200 && old.buf.equals(LOOP) && seen.some((q) => q.path === '/v2/posts' && new URL(q.url, 'http://f').searchParams.get('ids') === 'x999'), 'an id from no recent search: looked up (posts), then the loop');
  const none = await get(relay, '/gifs/nope1');
  ok(none.status === 404 && none.json.check === 'gifs_unknown', 'an id the provider does not know: 404 gifs_unknown');
  ok((await get(relay, '/gifs/..%2Fetc')).status === 404 && (await get(relay, '/gifs/101/other')).status === 404, 'any other path under /gifs/: 404');
}
// ---- sizes: a loop over 8 MiB is never offered; one whose length lied is cut
{
  const h = await get(relay, '/gifs?q=huge', { 'x-real-ip': '192.0.2.1' });
  ok(h.status === 200 && h.json.results.length === 0, 'a result whose loop is over 8 MiB: left out');
  await get(relay, '/gifs?q=liar', { 'x-real-ip': '192.0.2.1' });
  let got = 0, broke = false;
  try {
    const res = await fetch(`http://127.0.0.1:${relay.ports.http}/gifs/l1`, { headers: { 'x-real-ip': '192.0.2.1' } });
    for await (const c of res.body) got += c.length;
  } catch { broke = true; }
  ok(got <= GIF_MAX && (broke || got < GIF_MAX + 1), `a loop past 8 MiB as it streams: cut (${got} bytes)`);
}
// ---- refusals
{
  const ip = { 'x-real-ip': '192.0.3.77' };
  ok((await get(relay, '/gifs?q=', ip)).json.check === 'gifs_query' && (await get(relay, `/gifs?q=${'a'.repeat(101)}`, ip)).json.check === 'gifs_query' && (await get(relay, '/gifs?q=a&limit=99', ip)).status === 400,
    'an empty or over-long query, a limit past 50: 400 gifs_query');
  const p = await fetch(`http://127.0.0.1:${relay.ports.http}/gifs?q=a`, { method: 'POST', headers: ip, body: '{}' });
  ok(p.status === 405, 'POST /gifs: 405');
  const b = await get(relay, '/gifs?q=boom', ip);
  ok(b.status === 502 && b.json.check === 'gifs_upstream', 'the provider failing: 502 gifs_upstream');
}
// ---- counted for the operator only; never a word logged
{
  const op = await get(relay, '/stats', {}), pub = await get(relay, '/stats', { 'x-real-ip': '192.0.2.9' });
  ok(op.json.gifs?.queries_today >= 10, `the operator's /stats (loopback): gifs.queries_today (${op.json.gifs?.queries_today})`);
  ok(!/gifs|gif_/.test(JSON.stringify(pub.json)), 'the /stats a proxied request gets: no GIF count');
  ok(!lines.some((l) => /cats|dog|huge|liar|funny/.test(l)), 'the log holds no query word');
}

await relay.close();
fake.close();
if (failed) { console.log(`${failed} FAILED, ${n - failed} passed`); process.exit(1); }
console.log(`ALL PASS (${n})`);
process.exit(0);
