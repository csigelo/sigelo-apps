// SPDX-License-Identifier: AGPL-3.0-only
// Files in a home group, end to end ("the attachments are not working properly in groups"): two phones (the page's
// router over the web platform with the shell's file bridge, test-fakes.mjs FakeBig) and a Node agent (the hosted agent's
// side, group2.mjs) in one home group at the in-process relay. Real bytes: a JPEG with Exif orientation and GPS, a PNG with a
// text chunk, a PDF with an Info dictionary, an MP4 with a place in moov/udta, a voice message (WebM), a GIF. Each is sent by
// the page's path (POST /api/groups/file, as the WebView's and a computer's file input reach it) and by the shell's picker
// path (a doc: POST /api/transfers/send {group, doc}, the send screen's and a share's), received by the other phone, by the
// agent, by a phone that was off and syncs later; the size cap; what the sender's history shows.
//   node apps/web/copy.mjs && node apps/web/test-group-files.mjs   → ALL PASS (n)
import { createHash } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { deflateSync, crc32 as zcrc } from 'node:zlib';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), REPO = join(HERE, '..', '..');
let count = 0;
const fails = [];
const ok = (cond, what) => { count++; if (!cond) fails.push(what); };
const report = (skip = '') => {
  for (const f of fails) console.log(`FAIL ${f}`);
  console.log(fails.length ? `FAIL ${fails.length} of ${count}` : `ALL PASS (${count})${skip}`);
  process.exit(fails.length ? 1 : 0);
};
setTimeout(() => { console.log(`FAIL the run did not finish in 600 s (${count} checks so far)`); for (const f of fails) console.log('FAIL ' + f); process.exit(1); }, 600000).unref();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 30000) => { const t = Date.now(); while (Date.now() - t < ms) { if (await f()) return true; await sleep(150); } return false; };

// The page's modules as index.html's import map resolves them (test-web.mjs's hook).
try { execFileSync(process.execPath, [join(HERE, 'copy.mjs')], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch (e) { process.stdout.write(`${e.stdout ?? ''}${e.stderr ?? ''}`); throw e; }
const C = await import(pathToFileURL(join(HERE, 'copy.mjs')).href);
const { readFileSync } = await import('node:fs');
const map = C.importMap(readFileSync(join(HERE, 'index.html'), 'utf8')), WEB = pathToFileURL(HERE + '/').href;
registerHooks({
  resolve(spec, ctx, next) {
    if (!ctx.parentURL?.startsWith(WEB) || /\/(test-[a-z0-9-]+|copy)\.mjs$/.test(ctx.parentURL)) return next(spec, ctx);
    const page = C.resolve(spec.startsWith(WEB) ? C.PAGE + spec.slice(WEB.length) : spec, C.PAGE + ctx.parentURL.slice(WEB.length), map);
    return { url: WEB + page.slice(C.PAGE.length), format: 'module', shortCircuit: true };
  },
});
const W = await import(pathToFileURL(join(HERE, 'platform-web.mjs')).href);
const mqttEsm = (await import(pathToFileURL(join(HERE, 'vendor', 'mqtt.esm.js')).href)).default;
const { FakeBig, FakeIDB, FakeWorker } = await import(pathToFileURL(join(HERE, 'test-fakes.mjs')).href);

const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(REPO, 'relay');
if (!existsSync(join(RELAY_DIR, 'server.mjs'))) report(': SKIP, no relay checkout (set SIGELO_RELAY_DIR)');
const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
const { keygen } = await import('sigelo');
const nodeLib = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'carrier.mjs')).href);
const N2 = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'group2.mjs')).href);
const NG = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'group.mjs')).href);
const M = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'metadata.mjs')).href);
const { sha256 } = await import(pathToFileURL(join(REPO, 'apps', 'contact', 'node_modules', '@noble', 'hashes', 'sha2.js')).href);
const { makeRouter } = await import(pathToFileURL(join(HERE, 'router.mjs')).href);

// ---------------------------------------------------------------- the files (real bytes; their metadata named in each)
const u8 = (...p) => { const o = new Uint8Array(p.reduce((a, x) => a + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
const s8 = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0) & 255);
const b16 = (v) => Uint8Array.of(v >> 8, v & 255), b32 = (v) => Uint8Array.of(v >>> 24, (v >>> 16) & 255, (v >>> 8) & 255, v & 255);
const has = (b, s) => Buffer.from(b).includes(Buffer.from(s, 'latin1'));
const hex = (b) => createHash('sha256').update(b).digest('hex');
const noise = (n, seed) => { const o = new Uint8Array(n); let x = seed; for (let i = 0; i < n; i++) { x = (x * 1103515245 + 12345) >>> 0; o[i] = (x >>> 16) % 0xfe; } return o; };   // never 0xff (a JPEG's scan)
// A TIFF block: orientation 6 (the phone held upright), the camera, a GPS IFD.
function tiff() {
  const ifd0 = [[0x010f, 2, 'Pixelcam\0'], [0x0112, 3, 6], [0x8825, 4, 'GPS']], gps = [[0x0001, 2, 'N\0'], [0x0002, 5, [48, 1, 51, 1, 2932, 100]]];
  const size = (n) => 2 + n * 12 + 4, og = 8 + size(ifd0.length), vals = [];
  let ov = og + size(gps.length);
  const ifd = (list) => u8(b16(list.length), ...list.map(([tag, type, v]) => {
    let n, f;
    if (v === 'GPS') { n = 1; f = b32(og); } else if (type === 3) { n = 1; f = u8(b16(v), b16(0)); }
    else if (type === 5) { n = v.length / 2; const d = u8(...v.map(b32)); f = b32(ov); vals.push(d); ov += d.length; }
    else { const d = s8(v); n = d.length; if (n <= 4) f = u8(d, new Uint8Array(4 - n)); else { f = b32(ov); vals.push(d); ov += d.length; } }
    return u8(b16(tag), b16(type), b32(n), f);
  }), b32(0));
  return u8(s8('MM\0*'), b32(8), ifd(ifd0), ifd(gps), ...vals);
}
const app = (m, p) => u8(Uint8Array.of(0xff, m), b16(p.length + 2), p);
const PROBE = Buffer.from('/9j/4QAiRXhpZgAATU0AKgAAAAgAAQESAAMAAAABAAYAAAAAAAD/2wBDAAgEBAQEBAUFBQUFBQYGBgYGBgYGBgYGBgYHBwcICAgHBwcGBgcHCAgICAkJCQgICAgJCQoKCgwMCwsODg4RERT/xABLAAEBAAAAAAAAAAAAAAAAAAAACAEBAAAAAAAAAAAAAAAAAAAAABABAAAAAAAAAAAAAAAAAAAAABEBAAAAAAAAAAAAAAAAAAAAAP/AABEIAAgAEAMBEgACEgADEgD/2gAMAwEAAhEDEQA/AJ/ABf4AP//Z', 'base64');
const rest = (() => { const b = new Uint8Array(PROBE); return b.subarray(2 + 2 + ((b[4] << 8) | b[5])); })();
// A photo of 1.3 MB (six parts in the log): SOI, the Exif, the tables and frame, a scan padded with noise, EOI.
const JPEG = u8(Uint8Array.of(0xff, 0xd8), app(0xe1, u8(s8('Exif\0\0'), tiff())), rest.subarray(0, rest.length - 2), noise(1_300_000, 7), Uint8Array.of(0xff, 0xd9));
const chunk = (type, data) => u8(b32(data.length), s8(type), data, b32(zcrc(u8(s8(type), data))));
const PNG = u8(s8('\x89PNG\r\n\x1a\n'), chunk('IHDR', u8(b32(1), b32(1), Uint8Array.of(8, 2, 0, 0, 0))), chunk('tEXt', s8('Author\0Ann Example')), chunk('IDAT', deflateSync(Uint8Array.of(0, 255, 0, 0))), chunk('IEND', new Uint8Array(0)));
const pdfOf = () => {
  const head = '%PDF-1.4\n', objs = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [] /Count 0 >>', '<< /Author (Ann Example) /Title (Plan) >>'];
  let body = head; const at = [];
  objs.forEach((o, i) => { at.push(body.length); body += `${i + 1} 0 obj\n${o}\nendobj\n`; });
  const x = body.length;
  body += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((a) => `${String(a).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${x}\n%%EOF\n`;
  return s8(body);
};
const PDF = pdfOf();
const box = (type, ...k) => { const b = u8(...k); return u8(b32(8 + b.length), s8(type), b); };
const full = (type, v, ...k) => box(type, Uint8Array.of(v, 0, 0, 0), ...k);
const MP4 = (() => {
  const payload = u8(s8('FRAME-ONE...FRAME-TWO..'), noise(400_000, 3));
  const build = (mdatAt) => box('moov', full('mvhd', 0, b32(1_700_000_000), b32(1_700_000_100), new Uint8Array(88)),
    box('trak', full('tkhd', 0, b32(1_700_000_000), b32(1_700_000_100), new Uint8Array(72)), box('mdia', full('mdhd', 0, b32(1_700_000_000), b32(1_700_000_100), new Uint8Array(12)),
      full('hdlr', 0, new Uint8Array(4), s8('vide'), new Uint8Array(13)), box('minf', box('stbl', full('stsd', 0, b32(0)), full('stco', 0, b32(2), b32(mdatAt + 8), b32(mdatAt + 8 + 12)))))),
    box('udta', box('\xa9xyz', b16(18), b16(0), s8('+48.8577+002.2950/'))));
  const ftyp = box('ftyp', s8('isom'), b32(512), s8('isommp41')), at = ftyp.length + build(0).length;
  return u8(ftyp, build(at), box('mdat', payload));
})();
const WEBM = u8(Uint8Array.of(0x1a, 0x45, 0xdf, 0xa3), noise(90_000, 5));
const GIF = u8(s8('GIF89a'), Uint8Array.of(1, 0, 1, 0, 0x80, 0, 0, 0, 0, 0, 255, 255, 255), s8('!\xf9\x04\x00\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;'));
const FILES = [['IMG_20261227_101500.jpg', 'image/jpeg', JPEG, 'Pixelcam'], ['map.png', 'image/png', PNG, 'Ann Example'], ['plan.pdf', 'application/pdf', PDF, 'Ann Example'],
  ['VID_20261227.mp4', 'video/mp4', MP4, '+48.8577'], ['voice-20261227-101500.webm', 'audio/webm', WEBM, null], ['party.gif', 'image/gif', GIF, null]];

// ---------------------------------------------------------------- the relay, two phones, the agent
const HOST = 'relay.test', CREATED = '2026-10-01T00:00:00Z';
const dir = mkdtempSync(join(tmpdir(), 'sigelo-gfiles-'));
const relay = await startRelay({ host: HOST, db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, diskUsed: () => 0.1,
  park: { lookups: { n: 100000, window: 600 }, parks: { n: 100000, window: 3600 } }, log: () => {} });
const endpoints = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay.ports.tcp}`, http: `http://127.0.0.1:${relay.ports.http}` } };
const relayOpts = { relay: HOST, endpoints, shortRelay: HOST, registry: false, retentionDays: 7, backoff: [100, 400] };
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-gfiles-test/0 ${l}`).digest());
function agent(label) {
  const recovery = keygen({ seed: seed(`${label} recovery`), recovery: 'sha256:' + '0'.repeat(64), created: CREATED, nonce: seed(`${label} rn`).slice(0, 16) }).key;
  const k = keygen({ seed: seed(label), recovery, created: CREATED, nonce: seed(`${label} nonce`).slice(0, 16) });
  return { label, did: k.did, secret: k.secret, store: { v: 'sigelo/0', secret: Buffer.from(k.secret).toString('hex'), genesis: k.genesis, rotations: [], attestations: [], issuers: [] } };
}
async function phone(a, idb = new FakeIDB(), big = new FakeBig({ sha256 })) {
  const p = await W.webPlatform({ name: a.label, indexedDB: idb, mqtt: mqttEsm, pow: W.workerPow(() => new FakeWorker()), env: { relay: HOST } });
  const router = makeRouter({ platform: { ...p, big }, identity: () => a.store, options: relayOpts });
  await router.start();
  return { a, idb, big, router, call: (m, path, b) => router.call(m, path, b) };
}
const ADA = agent('ada'), BO = agent('bo'), CY = agent('cy');
const cyFile = join(dir, 'cy.local.json'), no = { carrier: null, file: N2.groups2Path(cyFile) };
const node = new nodeLib.Carrier({ identity: () => ({ secret: CY.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: CY.store.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } }),
  ...nodeLib.pathsFor(cyFile), ...relayOpts, keep: true });
no.carrier = node;
const b64 = (b) => Buffer.from(b).toString('base64');
const results = [];
const said = (path, good, detail = '') => { results.push([path, good ? 'works' : 'FAILS', detail]); ok(good, `${path}${detail ? ` (${detail})` : ''}`); };
let A, B;
try {
  A = await phone(ADA); B = await phone(BO);
  // Pairings: ada and bo (phone to phone), ada and cy (her hosted agent), bo and cy.
  const inv = await A.call('POST', '/api/invite', { name: 'bo' });
  const acc = await B.call('POST', '/api/accept', { code: inv.body.short, name: 'ada' });
  ok(acc.status === 200 && await until(async () => (await A.call('GET', '/api/state')).body.groups.contacts.some((c) => c.did === BO.did)), `ada and bo paired (${JSON.stringify(acc.body).slice(0, 100)})`);
  const inv2 = await A.call('POST', '/api/invite', { name: 'cy' });
  await node.accept(inv2.body.short, { name: 'ada', wait: 5 });
  ok(await until(async () => { await node.inbox({ wait: 0.3 }); return (await A.call('GET', '/api/state')).body.groups.contacts.some((c) => c.did === CY.did); }), 'ada and her agent cy paired');
  await A.call('POST', '/api/tier', { contact: CY.did, tier: 'own' });
  // The home group of three: ada makes it with bo and cy; bo joins on his phone, cy by its library.
  const mk = await A.call('POST', '/api/groups/create', { name: 'home', members: [BO.did, CY.did] });
  const gid = mk.body.group?.gid;
  ok(mk.status === 200 && mk.body.group.v === 2, `ada makes the home group (${JSON.stringify(mk.body.copies)})`);
  ok(await until(async () => (await B.call('GET', '/api/groups')).body.groups?.some((g) => g.gid === gid && g.status === 'invited')), 'bo\'s phone: invited');
  const bj = await B.call('POST', '/api/groups/join', { group: gid });
  ok(await until(async () => { await NG.handle({ carrier: node, file: NG.groupsPath(cyFile), file2: no.file, batch: await node.inbox({ wait: 0.3 }) }); return N2.list(no).some((g) => g.gid === gid && g.status === 'invited'); }), 'cy: invited');
  await N2.join({ ...no, code: gid, name: 'cy', kind: 'agent' });
  const members = async () => (await A.call('GET', '/api/groups')).body.groups.find((g) => g.gid === gid)?.members.length;
  ok(bj.status === 200 && await until(async () => { await N2.sync(no).catch(() => {}); await B.call('POST', '/api/sync'); return (await members()) === 3 && (await B.call('GET', '/api/groups')).body.groups.find((g) => g.gid === gid)?.status === 'member'; }, 60000),
    `three members: ada, bo, cy (${await members()})`);

  const hist = async (x) => (await x.call('GET', `/api/groups/history?group=${gid}&peek=1`)).body.messages ?? [];
  const fileAt = async (x, mid) => x.call('GET', `/api/groups/file?group=${gid}&mid=${mid}`);
  // The page's path (a WebView's or a computer's file input): POST /api/groups/file in chunks of 96 KiB, as homeUpload sends.
  const pageSend = async (x, name, type, bytes, more = {}) => {
    const upload = createHash('sha256').update(name + Math.random()).digest('hex').slice(0, 16);
    let r;
    for (let off = 0; off < bytes.length; off += 96 * 1024) {
      r = await x.call('POST', '/api/groups/file', { group: gid, upload, name, type, size: bytes.length, offset: off, data: b64(bytes.subarray(off, off + 96 * 1024)), ...(off === 0 && more) });
      if (r.status !== 200) return r;
    }
    if (r.body.held) r = await x.call('POST', '/api/groups/file', { group: gid, upload, send: true, ...(more.keep_metadata !== undefined && { keep_metadata: more.keep_metadata }) });
    return r;
  };
  // Who received it: bo's phone (its history's bubble, the bytes Open and Save read), cy (its sync, fileOf as the host's watcher saves it).
  const received = async (mid, bytes, mark) => {
    let bm = null;
    const bOk = await until(async () => { await B.call('POST', '/api/sync'); bm = (await hist(B)).find((m) => m.mid === mid); return Boolean(bm?.file); });
    const bf = bm ? await fileAt(B, mid) : null, bb = bf?.status === 200 ? Buffer.from(bf.body.data, 'base64') : null;
    let cf = null;
    const cOk = await until(async () => { await N2.sync(no).catch(() => {}); try { cf = N2.fileOf({ ...no, group: gid, mid }); return true; } catch { return false; } });
    return { bo: bOk && bb !== null && bb.length === bm.file.size && hex(bb) === bm.file.sha256 && (mark === null || !has(bb, mark)), cy: cOk && cf !== null && hex(cf.bytes) === bm?.file.sha256, bm, bb, cf };
  };

  // 1. The page's path, each kind, metadata removed (the default).
  for (const [name, type, bytes, mark] of FILES) {
    const r = await pageSend(A, name, type, bytes, { hold: true });
    if (r.status !== 200) { said(`page path: ${name}`, false, `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`); continue; }
    const mine = (await hist(A)).find((m) => m.mid === r.body.mid);
    const got = await received(r.body.mid, bytes, mark);
    const upright = type !== 'image/jpeg' || (got.bb && M.inspect && got.bb[0] === 0xff && has(got.bb, 'Exif') && !has(got.bb, 'Pixelcam'));
    said(`page path: ${name} (${bytes.length} bytes) ada → bo, cy`, Boolean(mine?.file && mine.mine && got.bo && got.cy && upright),
      `ada's bubble ${Boolean(mine?.file)}, bo ${got.bo}, cy ${got.cy}, metadata ${r.body.metadata?.state ?? 'none'}${type === 'image/jpeg' ? `, orientation kept ${upright}` : ''}`);
  }

  // 2. The shell's picker path: a doc picked (the send screen, a share into the app) → POST /api/transfers/send {group, doc}.
  for (const [name, type, bytes, mark] of FILES.filter(([n]) => !n.startsWith('voice'))) {
    const d = A.big.add(name, bytes);
    const r = await A.call('POST', '/api/transfers/send', { group: gid, doc: d.doc, name, ...(type.startsWith('image/') && name !== 'party.gif' && { photo: { type: 'image/jpeg', data: b64(PROBE), w: 16, h: 8 } }), caption: `the ${name}` });
    if (r.status !== 200) { said(`picker path: ${name}`, false, `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`); continue; }
    const got = await received(r.body.mid, bytes, mark);
    said(`picker path: ${name} ada → bo, cy`, got.bo && got.cy && got.bm?.text?.includes(`the ${name}`), `bo ${got.bo}, cy ${got.cy}, text ${JSON.stringify(got.bm?.text)}`);
  }
  // A voice message recorded in a home group (rec, voice).
  {
    const rec = 'cd'.repeat(16);
    await A.call('POST', '/api/transfers/voice-part', { rec, offset: 0, data: b64(WEBM) });
    const r = await A.call('POST', '/api/transfers/send', { group: gid, rec, voice: { name: 'voice-20261227-101501.webm', type: 'audio/webm', duration_s: 4 } });
    const got = r.status === 200 ? await received(r.body.mid, WEBM, null) : null;
    said('voice message into the home group', r.status === 200 && got?.bo && got?.cy, `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
    // Its length and waveform beside the file (the chat's player): in bo's history and in ada's own.
    const wave = Buffer.from([10, 200, 90, 30]).toString('base64'), r2 = await A.call('POST', '/api/transfers/voice-part', { rec: 'ce'.repeat(16), offset: 0, data: b64(WEBM) }).then(() => A.call('POST', '/api/transfers/send', { group: gid, rec: 'ce'.repeat(16), voice: { name: 'voice-20261227-101502.webm', type: 'audio/webm', duration_s: 7, waveform: wave } }));
    const g2 = r2.status === 200 ? await received(r2.body.mid, WEBM, null) : null, mine = (await hist(A)).find((m) => m.mid === r2.body.mid);
    said('voice message: its length and waveform in the group\'s history (sender and receiver), the bytes in the log', Boolean(g2?.bo && g2.bm.voice?.duration_s === 7 && g2.bm.voice.waveform === wave && g2.bm.voice.sha256 === g2.bm.file.sha256 && mine?.voice?.duration_s === 7),
      JSON.stringify(g2?.bm?.voice ?? r2.body).slice(0, 200));
  }
  // 3. Past the log's 8 MiB: the page's chunk path still refuses (400 group_file_size, nothing posted); the picker path and the
  //    recording's path (voice-part, a browser's big file) offer it to each member paired with as a transfer of its own, and
  //    post one message naming it (file.direct, its size); bo's history shows it, his transfer from ada waits with its sha256.
  {
    const n0 = (await hist(A)).length, big = noise(8 * 2 ** 20 + 1, 9);
    const r1 = await A.call('POST', '/api/groups/file', { group: gid, upload: 'ab'.repeat(8), name: 'big.bin', type: 'application/octet-stream', size: big.length, offset: 0, data: b64(big.subarray(0, 1000)) });
    said('page chunk path: 8 MiB and a byte refused, nothing posted', r1.status === 400 && r1.body.error.check === 'group_file_size' && (await hist(A)).length === n0, `${r1.status} ${r1.body.error?.check}`);
    const d = A.big.add('big.bin', big), r2 = await A.call('POST', '/api/transfers/send', { group: gid, doc: d.doc, direct: false, caption: 'the big one' });
    const sentTo = new Set((r2.body.sent ?? []).map((x) => x.did));
    let bm = null, bin = null;
    const seen = r2.status === 200 && await until(async () => {
      await B.call('POST', '/api/sync');
      bm = (await hist(B)).find((m) => m.mid === r2.body.mid);
      bin = (await B.call('GET', '/api/transfers')).body.in?.find((x) => x.sha256 === r2.body.sha256 && x.from === ADA.did);
      return Boolean(bm && bin);
    });
    const am = (await hist(A)).find((m) => m.mid === r2.body.mid), aout = (await A.call('GET', '/api/transfers')).body.out?.filter((x) => x.group === gid && x.sha256 === r2.body.sha256) ?? [];
    let cyLog = null; try { await N2.sync(no); N2.fileOf({ ...no, group: gid, mid: r2.body.mid }); cyLog = 'read'; } catch (e) { cyLog = e.check; }
    said('picker path past 8 MiB: a transfer to bo and cy each, one message (direct, its size, the caption) for everyone, none of the bytes in the log',
      r2.status === 200 && r2.body.direct === true && sentTo.has(BO.did) && sentTo.has(CY.did) && aout.length === 2 && seen && bm.file.direct === true && bm.file.size === big.length && bm.text === 'the big one' && am?.file?.direct === true && cyLog === 'group_file_gone',
      `${r2.status} ${JSON.stringify(r2.body).slice(0, 240)}; bo's message ${JSON.stringify(bm?.file)}, his transfer ${bin?.state}; cy's log ${cyLog}`);
    const rec = 'ef'.repeat(16), big2 = noise(9 * 2 ** 20, 11);
    for (let off = 0; off < big2.length; off += 128 * 1024) await A.call('POST', '/api/transfers/voice-part', { rec, offset: off, data: b64(big2.subarray(off, off + 128 * 1024)) });
    const r3 = await A.call('POST', '/api/transfers/send', { group: gid, rec, name: 'clip.bin', direct: false });
    said('a browser\'s big file (the recording\'s path, {group, rec, name}) past 8 MiB: the same fallback', r3.status === 200 && r3.body.direct === true && r3.body.sent?.length === 2 && r3.body.size === big2.length, `${r3.status} ${JSON.stringify(r3.body).slice(0, 200)}`);
  }
  // 4. "Cannot be cleaned": a damaged JPEG is refused unless kept (409 metadata), then goes as it is once kept.
  {
    const bad = u8(Uint8Array.of(0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff), noise(500, 2));
    const r1 = await pageSend(A, 'broken.jpg', 'image/jpeg', bad, {}), r2 = await pageSend(A, 'broken.jpg', 'image/jpeg', bad, { keep_metadata: true });
    const d = A.big.add('broken2.jpg', bad), r3 = await A.call('POST', '/api/transfers/send', { group: gid, doc: d.doc }), r4 = await A.call('POST', '/api/transfers/send', { group: gid, doc: d.doc, keep_metadata: true });
    const got = r2.status === 200 ? await received(r2.body.mid, bad, null) : {}, got4 = r4.status === 200 ? await received(r4.body.mid, bad, null) : {};
    said('cannot be cleaned: refused unless kept (409 metadata), kept: goes as it is (page and picker paths)', r1.status === 409 && r1.body.error.check === 'metadata' && got.bo && got.cy && r3.status === 409 && r3.body.error.check === 'metadata' && got4.bo && got4.cy,
      `${r1.status} ${r1.body.error?.check}, kept ${r2.status}; picker ${r3.status} ${r3.body.error?.check}, kept ${r4.status}`);
  }
  // 5. A member that was off (bo's phone stopped) syncs later: the file of meanwhile, whole.
  {
    await B.router.stop();
    const r = await pageSend(A, 'while-away.png', 'image/png', PNG, { keep_metadata: true });
    B = await phone(BO, B.idb, B.big);
    const got = r.status === 200 ? await received(r.body.mid, PNG, null) : {};
    said('a member that was off: bo\'s phone again, the file sent meanwhile whole', r.status === 200 && got.bo, `${r.status}`);
  }
  // 6. What the sender sees: her own bubble at once (mine, the file's name and size, its text), the bytes read back (Open, Save).
  {
    const r = await pageSend(A, 'notes.pdf', 'application/pdf', PDF, { text: 'the notes', keep_metadata: true }), m = (await hist(A)).find((x) => x.mid === r.body.mid), f = await fileAt(A, r.body.mid);
    said('the sender: her bubble at once (mine, name, size, caption), her own bytes readable', m?.mine === true && m.file?.name === 'notes.pdf' && m.file.size === PDF.length && m.text === 'the notes' && f.status === 200 && Buffer.from(f.body.data, 'base64').equals(Buffer.from(PDF)),
      JSON.stringify(m?.file));
  }
  // 7. A member who joins later (dee by an invite link): the files before its join are not readable there (their keys were
  //    used once, design); its bubble list holds no message it cannot read; a file sent after the join arrives.
  {
    const DEE = agent('dee'), deeFile = join(dir, 'dee.local.json'), dn = { file: N2.groups2Path(deeFile) };
    const dee = new nodeLib.Carrier({ identity: () => ({ secret: DEE.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: DEE.store.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } }), ...nodeLib.pathsFor(deeFile), ...relayOpts, keep: true });
    dn.carrier = dee;
    try {
      const l = await A.call('POST', '/api/groups/link', { group: gid, approve: 'auto' });
      const code = l.body.code ?? l.body.invite;
      await N2.join({ ...dn, code, name: 'dee', kind: 'human' }).catch((e) => console.log('dee join', e.message));
      const inG = await until(async () => { await A.call('POST', '/api/sync'); await N2.sync(dn).catch(() => {}); return N2.list(dn).some((g) => g.gid === gid && g.status === 'member'); }, 60000);
      const old = (await hist(A)).find((m) => m.file && m.file.name === 'map.png');
      let gone = null; try { N2.fileOf({ ...dn, group: gid, mid: old.mid }); gone = 'read'; } catch (e) { gone = e.check; }
      const r = await pageSend(A, 'after.png', 'image/png', PNG, { keep_metadata: true });
      let nf = null;
      const after = await until(async () => { await N2.sync(dn).catch(() => {}); try { nf = N2.fileOf({ ...dn, group: gid, mid: r.body.mid }); return true; } catch { return false; } });
      said('a member who joins later: an earlier file not readable (group_file_gone/group_message), one sent after arrives whole', inG && ['group_file_gone', 'group_message'].includes(gone) && after && hex(nf.bytes) === hex(PNG),
        `joined ${inG} (${l.status} ${JSON.stringify(l.body).slice(0, 80)}), earlier: ${gone}, after: ${after}`);
      // Past 8 MiB with dee in: dee (not ada's contact) gets nothing and is named; dee's history still shows the message.
      const d = A.big.add('big2.bin', noise(8 * 2 ** 20 + 7, 13)), rb = await A.call('POST', '/api/transfers/send', { group: gid, doc: d.doc, direct: false });
      let dm = null;
      const dSees = rb.status === 200 && await until(async () => { await N2.sync(dn).catch(() => {}); dm = N2.show({ ...dn, group: gid }).messages.find((m) => m.mid === rb.body.mid); return Boolean(dm); });
      said('past 8 MiB, a member not paired with the sender: skipped and named (unpaired), the message reaches it (no parts: a direct file)',
        rb.status === 200 && rb.body.unpaired?.some((m) => m.did === DEE.did) && rb.body.sent?.length === 2 && dSees && !Array.isArray(dm.file?.parts) && dm.file.size === 8 * 2 ** 20 + 7,
        `${rb.status} unpaired ${JSON.stringify(rb.body.unpaired)}; dee ${JSON.stringify(dm?.file ?? null).slice(0, 120)}`);
    } finally { await dee.stop(); }
  }
  // 8. The hosted agent's side: the file of a message as its host's watcher saves it (group2.mjs fileOf, no carrier), and the
  //    agent's own post into the group (group send --file: sendFileData, as the host's queue runs it) read by both phones.
  {
    const mid = (await hist(A)).find((m) => m.file?.name === 'IMG_20261227_101500.jpg')?.mid;
    let saved = null; try { saved = N2.fileOf({ carrier: null, file: no.file, group: gid, mid }); } catch (e) { saved = e.check; }
    const r = await N2.sendFileData({ ...no, group: gid, name: 'report.pdf', type: N2.fileType('report.pdf'), data: Buffer.from(PDF).toString('base64url'), text: 'the report' });
    let am = null, bm = null;
    const both = await until(async () => { await A.call('POST', '/api/sync'); await B.call('POST', '/api/sync'); am = (await hist(A)).find((m) => m.mid === r.mid); bm = (await hist(B)).find((m) => m.mid === r.mid); return Boolean(am?.file && bm?.file); });
    const af = both ? await fileAt(A, r.mid) : null;
    said('the hosted agent: a group file read without a carrier (its watcher), its own file post read by both phones', saved?.bytes?.length > 0 && both && am.file.type === 'application/pdf' && am.text === 'the report' && Buffer.from(af.body.data, 'base64').equals(Buffer.from(PDF)),
      `${typeof saved === 'string' ? saved : 'saved'}; phones ${both}`);
  }
  // 8b. A 0.1.28 app in the group (the operator: "you sent just links": the agent's 61-byte text file, sent by this build,
  //     on a phone with 0.1.28): that release's group2.mjs and home-wire.mjs (git show, into a folder beside this one's, its
  //     other modules this tree's) as a member's reader; this build's plain file post (sendFileData, a caption as its text, one
  //     part) applied by it with its file and part (0.1.28's page and chat draw a file bubble for any message with a file);
  //     the tiny file on this build's phones: one part, the 61 bytes, a file of no bytes refused before anything goes.
  {
    // The release itself (its tag; in a history without the tag, its commit): a commit after it is not what members run.
    let OLD = null, O = null;
    for (const ref of ['v0.1.28', 'cd7cf107']) {
      const oldDir = join(REPO, 'apps', 'contact', `.compat-${ref}`);
      try {
        mkdirSync(oldDir, { recursive: true });
        for (const f of ['group2.mjs', 'home-wire.mjs']) {
          const src = execFileSync('git', ['-C', REPO, 'show', `${ref}:apps/contact/${f}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
          writeFileSync(join(oldDir, f), src.replace(/from '\.\/(?!home-wire\.mjs')/g, "from '../"));
        }
        O = await import(pathToFileURL(join(oldDir, 'group2.mjs')).href);
        OLD = ref; break;
      } catch { O = null; rmSync(oldDir, { recursive: true, force: true }); }
    }
    const oldDir = join(REPO, 'apps', 'contact', `.compat-${OLD}`);
    const TINY = Buffer.from('sigelo test file: sixty-one bytes of plain text, nothing else\n').subarray(0, 61);
    if (!O) results.push(['a 0.1.28 member reads this build\'s file post', 'SKIP', 'no v0.1.28 in this checkout\'s history']);
    else {
      const EVE = agent('eve'), eveFile = join(dir, 'eve.local.json'), en = { file: O.groups2Path(eveFile) };
      const eve = new nodeLib.Carrier({ identity: () => ({ secret: EVE.secret, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: EVE.store.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } }), ...nodeLib.pathsFor(eveFile), ...relayOpts, keep: true });
      en.carrier = eve;
      try {
        const l = await A.call('POST', '/api/groups/link', { group: gid, approve: 'auto' });
        await O.join({ ...en, code: l.body.code ?? l.body.invite, name: 'eve', kind: 'human' }).catch((e) => console.log('eve join', e.message));
        const inG = await until(async () => { await A.call('POST', '/api/sync'); await O.sync(en).catch(() => {}); return O.list(en).some((g) => g.gid === gid && g.status === 'member'); }, 60000);
        const r = await N2.sendFileData({ ...no, group: gid, name: 'sigelo-test.txt', type: N2.fileType('sigelo-test.txt'), data: TINY.toString('base64url'), text: 'Test file from the hosted agent: ignore.' });
        let em = null, ef = null;
        const got = inG && await until(async () => { await O.sync(en).catch(() => {}); em = O.show({ ...en, group: gid }).messages.find((m) => m.mid === r.mid); try { ef = O.fileOf({ ...en, group: gid, mid: r.mid }); } catch { ef = null; } return Boolean(em && ef); });
        said('a 0.1.28 member: this build\'s plain file post (61 bytes, a caption) applied as a file message, its one part kept, the bytes whole',
          got && em.file?.name === 'sigelo-test.txt' && em.file.size === 61 && em.file.type === 'text/plain' && em.file.parts?.length === 1 && em.text === 'Test file from the hosted agent: ignore.' && Buffer.from(ef.bytes).equals(TINY),
          `joined ${inG}, ${JSON.stringify(em ? { file: em.file, text: em.text } : null).slice(0, 200)}, bytes ${ef ? ef.bytes.length : null}`);
        let am = null;
        const onA = await until(async () => { await A.call('POST', '/api/sync'); am = (await hist(A)).find((m) => m.mid === r.mid); return Boolean(am?.file); });
        const fa = onA ? await fileAt(A, r.mid) : null;
        let none = null; try { await N2.sendFileData({ ...no, group: gid, name: 'empty.txt', type: 'text/plain', data: '' }); none = 'accepted'; } catch (e) { none = e.check; }
        said('the tiny file on this build: a file bubble (not direct, not text only), 61 bytes in one part, read back whole; no bytes: refused (group_file)',
          onA && am.file.size === 61 && !am.file.direct && !am.file.only && am.text === 'Test file from the hosted agent: ignore.' && fa?.status === 200 && Buffer.from(fa.body.data, 'base64').equals(TINY) && none === 'group_file',
          `${JSON.stringify(am?.file ?? null)}, ${fa?.status}, empty ${none}`);
      } finally { await eve.stop(); rmSync(oldDir, { recursive: true, force: true }); }
    }
  }
  // 9. The hosted agent's file through the host's queue, then by its tools (the operator: "make sure agents can send files in the
  //    group"). cy as a hosted agent's machine holds it: its identity file, its watcher running (a host is its identity's watcher),
  //    the host's queue (sigelo-agent-hostqueue.ts serveQueue, the real CLI run as the host). The session's own shell runs
  //    `sigelo-agent group send <gid> --file weekly.pdf --caption …` with the queue variable and no identity: the file copied, its
  //    card answered yes, run through the watcher. Then the MCP server's sigelo_group {action: send, file, text} and the CLI's
  //    `group send --file` beside the watcher. Each lands on ada's and bo's phones as a file bubble with its caption, its bytes the
  //    sent ones (what Open and the viewer read: GET /api/groups/file).
  {
    await node.stop();
    const CLI = join(REPO, 'apps', 'agent', 'cli.ts'), MCP = join(REPO, 'apps', 'integrations', 'mcp', 'server.mjs');
    const home = join(dir, 'cy-home'), work = join(dir, 'cy-work'), qdir = join(dir, 'cy.queue'), sess = join(dir, 'session-home');
    for (const d of [home, work, sess]) mkdirSync(d, { recursive: true, mode: 0o700 });
    writeFileSync(cyFile, JSON.stringify(CY.store, null, 2), { mode: 0o600 });
    const relayEnv = { SIGELO_KEY_PROVIDER: 'file', SIGELO_RELAY: HOST, SIGELO_SHORT_RELAY: HOST, SIGELO_RELAY_REGISTRY: 'off', SIGELO_RELAY_ENDPOINTS: JSON.stringify(endpoints) };
    const saved = { ...process.env };
    Object.assign(process.env, relayEnv, { HOME: home });
    delete process.env.SIGELO_IDENTITY; delete process.env.SIGELO_HOST_QUEUE; delete process.env.SIGELO_HOST_SESSION;
    const cli = (args, env, cwd = work) => new Promise((res) => {
      const c = spawn(process.execPath, [CLI, ...args], { env, cwd, stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '', err = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { err += d; });
      c.on('close', (code) => res({ code, out, err }));
    });
    const agentEnv = { PATH: process.env.PATH ?? '', HOME: home, ...relayEnv, SIGELO_IDENTITY: cyFile };
    const w = spawn(process.execPath, [CLI, 'watch', '--quiet'], { env: agentEnv, cwd: home, stdio: ['ignore', 'ignore', 'pipe'] });
    let werr = ''; w.stderr.on('data', (d) => { werr += d; });
    const Q = await import(pathToFileURL(join(REPO, 'apps', 'agent', 'sigelo-agent-hostqueue.ts')).href);
    const cards = [], qlog = [];
    const qs = Q.serveQueue({ dir: qdir, files: `${qdir}-files`, identity: cyFile, operator: () => ({ name: 'ada', did: ADA.did }), folders: () => [work], log: (l) => qlog.push(l), redact: (t) => t,
      approve: async (tool, what) => { cards.push(`${tool} | ${what}`); return true; }, group: (ref) => (ref === gid ? { gid, name: 'home' } : null) });
    // The phones' side: the bubble (mine false, its name, size and caption), its bytes.
    const lands = async (name, caption, bytes) => {
      let am = null, bm = null;
      const both = await until(async () => {
        await A.call('POST', '/api/sync'); await B.call('POST', '/api/sync');
        am = (await hist(A)).find((m) => m.file?.name === name); bm = (await hist(B)).find((m) => m.file?.name === name);
        return Boolean(am && bm);
      }, 60000);
      const fa = both ? await fileAt(A, am.mid) : null, fb = both ? await fileAt(B, bm.mid) : null;
      const same = (f) => f?.status === 200 && Buffer.from(f.body.data, 'base64').equals(Buffer.from(bytes));
      return { good: both && am.mid === bm.mid && !am.mine && am.from === CY.did && am.text === caption && bm.text === caption && am.file.size === bytes.length && !am.file.only && same(fa) && same(fb),
        detail: both ? `ada ${JSON.stringify({ text: am.text, file: am.file, from: am.from === CY.did })}, bytes ${same(fa)}/${same(fb)}` : 'not on both phones' };
    };
    try {
      const watching = await until(() => werr.includes('watching'), 30000);
      // The session's shell: the queue variable, no identity, HOME an empty folder (never the hosted identity's).
      writeFileSync(join(work, 'weekly.pdf'), PDF);
      const sessEnv = { PATH: process.env.PATH ?? '', HOME: sess, SIGELO_HOST_QUEUE: qdir, SIGELO_RELAY: HOST };
      const q1 = await cli(['group', 'send', gid, '--file', 'weekly.pdf', '--caption', 'the weekly report', '--keep-metadata'], sessEnv);
      const l1 = await lands('weekly.pdf', 'the weekly report', PDF);
      said('the hosted agent through the host\'s queue: group send <gid> --file --caption from the session (a card, yes) → a file bubble with its caption on both phones, its bytes',
        watching && q1.code === 0 && cards.some((c) => c.startsWith('Post in the group home') && c.includes('weekly.pdf')) && l1.good,
        `watcher ${watching}, exit ${q1.code} ${q1.err.trim().slice(0, 200)}, cards ${JSON.stringify(cards)}, ${l1.detail}`);
      // The MCP server beside the watcher: sigelo_group {action: send, file, text}.
      writeFileSync(join(work, 'minutes.txt'), 'the minutes\n');
      const m = spawn(process.execPath, [MCP], { env: { ...agentEnv, SIGELO_MCP_TOKEN: '' }, cwd: work, stdio: ['pipe', 'pipe', 'pipe'] });
      let buf = '', merr = ''; const waiting = new Map(); let next = 1;
      m.stderr.on('data', (d) => { merr += d; });
      m.stdout.on('data', (d) => { buf += d; let i; while ((i = buf.indexOf('\n')) >= 0) { const x = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); waiting.get(x.id)?.(x); waiting.delete(x.id); } });
      const rpc = (method, params) => new Promise((res) => { const id = next++; waiting.set(id, res); m.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params && { params }) }) + '\n'); });
      let mr = null;
      try {
        await rpc('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } });
        mr = await rpc('tools/call', { name: 'sigelo_group', arguments: { action: 'send', group: gid, file: join(work, 'minutes.txt'), text: 'our minutes', keep_metadata: true } });
      } finally { m.stdin.end(); }
      const l2 = await lands('minutes.txt', 'our minutes', Buffer.from('the minutes\n'));
      said('the agent\'s MCP tool: sigelo_group {action: send, file, text} beside its watcher → a file bubble with its caption on both phones', !mr?.result?.isError && l2.good,
        `${JSON.stringify(mr?.result?.content?.[0]?.text ?? mr?.error).slice(0, 200)} ${merr.slice(0, 160)}; ${l2.detail}`);
      // A watcher-run agent's own CLI (no host): group send --file beside its watcher.
      writeFileSync(join(work, 'meetup.png'), PNG);
      const c3 = await cli(['group', 'send', gid, '--file', 'meetup.png', '--caption', 'where we meet', '--keep-metadata'], agentEnv);
      const l3 = await lands('meetup.png', 'where we meet', PNG);
      said('a watcher-run agent: group send --file --caption through its watcher → a picture bubble with its caption on both phones', c3.code === 0 && c3.err.includes('through sigelo-agent watch') && l3.good,
        `exit ${c3.code} ${c3.err.trim().slice(0, 200)}; ${l3.detail}`);
    } finally {
      await qs.close();
      w.kill('SIGTERM');
      await new Promise((r) => { if (w.exitCode !== null) r(); else w.on('close', r); });
      for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
      Object.assign(process.env, saved);
    }
  }
} finally {
  for (const [p, v, d] of results) console.log(`${v.padEnd(5)} ${p}${d ? ` · ${d}` : ''}`);
  try { await A?.router.stop(); } catch {}
  try { await B?.router.stop(); } catch {}
  try { await node.stop(); } catch {}
  await relay.close?.();
  rmSync(dir, { recursive: true, force: true });
}
report();
