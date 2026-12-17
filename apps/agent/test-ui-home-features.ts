// SPDX-License-Identifier: AGPL-3.0-only
// Home groups in the chat (design/groups-build.md step 7, UI-API.md "Home groups: in the chat"): four pages (`sigelo-agent ui`,
// the apps/contact/page.mjs routes the phone app serves) on the in-process relay. alice owns a group, bob and later cy join by
// an auto link. Reactions (counts, mine, who), edit and delete (own; the owner deletes another's, said by whom), pins (the
// list), polls (vote, change, take back, end), a file in the log in chunks (read back byte for byte, the 8 MiB refusal), the
// group's picture (everyone sees it, a joiner too), about, and channel mode (members react and vote, never post).
// dan joins after the picture (read with the roster). Run by test-ui.ts; alone: node test-ui-home-features.ts
import { request } from 'node:http';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { newRoot } from 'sigelo/dist/keys.js';
import { CLI, hasRelay, NO_RELAY, ok, startTestRelay, tmpHome } from './test-helpers.ts';

type J = Record<string, any>;
export async function homeFeaturesUi(): Promise<void> {
  if (!hasRelay()) { console.log(`SKIP ui home group features: ${NO_RELAY}`); return; }
  const ui = await import('./sigelo-agent-ui.ts');
  const H = tmpHome('ui-home7');
  const relay = await startTestRelay(H), endpoints = relay.endpoints;
  const http = (port: number, method: string, path: string, headers: Record<string, string>, body?: unknown): Promise<{ status: number; body: string }> => new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, method, path, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b }));
    });
    r.on('error', reject);
    r.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const pages: { close(): Promise<void> }[] = [];
  const open = async (n: string) => {
    const d = join(H, n);
    mkdirSync(join(d, 'agents'), { recursive: true, mode: 0o700 });
    spawnSync('node', [CLI, 'keeper', '--from-words', '--identity', join(d, 'me.local.json')], { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME: H }, input: newRoot(), encoding: 'utf8' });
    const u = await ui.startUi({ identity: join(d, 'me.local.json'), agents: join(d, 'agents'), carrier: { relay: 'relay.test', shortRelay: 'relay.test', registry: false, endpoints } });
    pages.push(u);
    const call = async (method: string, path: string, body?: unknown): Promise<J> => {
      const r = await http(u.port, method, path, method === 'POST' ? { 'X-Sigelo-Token': u.token, Origin: `http://127.0.0.1:${u.port}`, 'Content-Type': 'application/json' } : { 'X-Sigelo-Token': u.token }, body ?? (method === 'POST' ? {} : undefined));
      return { ...(JSON.parse(r.body) as object), http: r.status };
    };
    const me = (await call('GET', '/api/me'))['original'] as string;
    const group = async (gid: string): Promise<J | undefined> => ((await call('GET', '/api/groups'))['groups'] as J[]).find((g) => g.gid === gid);
    const hist = async (gid: string): Promise<J> => call('GET', `/api/groups/history?group=${gid}`);
    return { call, me, group, hist };
  };
  const until = async <T>(f: () => Promise<T | undefined | false>, ms = 30000): Promise<T | undefined> => { const e = Date.now() + ms; for (;;) { const v = await f(); if (v || Date.now() > e) return v || undefined; await new Promise((r) => setTimeout(r, 250)); } };
  const errOf = (r: J | undefined) => `${r?.['http']} ${r?.['error']?.check}`;
  // An assertion's detail never throws: a value that is not there (undefined) is said, not sliced.
  const say = (x: unknown, n = 300) => String(JSON.stringify(x) ?? x).slice(0, n);
  try {
    const A = await open('alice'), B = await open('bob'), C = await open('cy'), D = await open('dan');
    const gid = (await A.call('POST', '/api/groups/create', { name: 'Crew' }))['group'].gid as string;
    const ln = await A.call('POST', '/api/groups/link', { group: gid, approve: 'auto' });
    const jB = await B.call('POST', '/api/groups/join', { code: ln['code'] });
    const bIn = await until(async () => (await B.group(gid))?.status === 'member', 90000);
    ok('ui home 7: bob joins by an auto link', jB['http'] === 200 && bIn === true, `${say(jB)} ${say(await B.group(gid))}`);
    const mOf = async (P: typeof A, mid: string) => ((await P.hist(gid))['messages'] as J[]).find((m) => m['mid'] === mid);
    const seen = (P: typeof A, mid: string, f: (m: J) => boolean, ms = 30000) => until(async () => { const m = await mOf(P, mid); return m && f(m) ? m : undefined; }, ms);

    // Reactions.
    const s1 = await A.call('POST', '/api/groups/send', { group: gid, text: 'Lunch at noon' }), m1 = s1['mid'] as string;
    await seen(B, m1, () => true);
    const r1 = await B.call('POST', '/api/groups/react', { group: gid, mid: m1, emoji: '👍' });
    const aR = await seen(A, m1, (m) => m['reactions']?.length === 1);
    ok('ui home 7: react → alice sees 👍 1, not hers, by bob (who)', r1['http'] === 200 && aR?.['reactions']?.[0]?.emoji === '👍' && aR['reactions']?.[0]?.n === 1 && aR['reactions']?.[0]?.mine === false
      && aR['reactions']?.[0]?.who.length === 1 && aR['reactions']?.[0]?.who[0] !== 'You', JSON.stringify(aR?.['reactions']));
    const bR = await mOf(B, m1);
    ok('ui home 7: bob\'s own reaction is mine, who "You"', bR?.['reactions']?.[0]?.mine === true && bR['reactions']?.[0]?.who[0] === 'You', JSON.stringify(bR?.['reactions']));
    await A.call('POST', '/api/groups/react', { group: gid, mid: m1, emoji: '👍' });
    const two = await seen(B, m1, (m) => m['reactions'][0]?.n === 2);
    ok('ui home 7: a second 👍 (alice) → 2', two !== undefined, JSON.stringify((await mOf(B, m1))?.['reactions']));
    const off = await B.call('POST', '/api/groups/react', { group: gid, mid: m1, emoji: '👍', on: false });
    const one = await seen(A, m1, (m) => m['reactions'][0]?.n === 1 && m['reactions'][0].mine === true);
    ok('ui home 7: react on false takes bob\'s back → 1, alice\'s', off['http'] === 200 && one !== undefined, JSON.stringify((await mOf(A, m1))?.['reactions']));
    const badE = await B.call('POST', '/api/groups/react', { group: gid, mid: m1, emoji: 'abc' }), badM = await B.call('POST', '/api/groups/react', { group: gid, mid: 'zz', emoji: '👍' });
    ok('ui home 7: react with text that is no emoji → 400; a mid that is none → 400', badE['http'] === 400 && badM['http'] === 400, `${errOf(badE)} ${errOf(badM)}`);

    // Edit and delete.
    const e1 = await A.call('POST', '/api/groups/edit', { group: gid, mid: m1, text: 'Lunch at one' });
    const bE = await seen(B, m1, (m) => m['edited'] === true);
    ok('ui home 7: edit own → bob reads the new text, edited', e1['http'] === 200 && bE?.['text'] === 'Lunch at one', JSON.stringify(bE));
    const e2 = await B.call('POST', '/api/groups/edit', { group: gid, mid: m1, text: 'mine now' });
    ok('ui home 7: edit another\'s → 409 group_role', e2['http'] === 409 && e2['error']?.check === 'group_role', errOf(e2));
    const s2 = await B.call('POST', '/api/groups/send', { group: gid, text: 'oops' }), s3 = await B.call('POST', '/api/groups/send', { group: gid, text: 'spam' });
    const d1 = await B.call('POST', '/api/groups/delete', { group: gid, mid: s2['mid'] });
    const aD = await seen(A, s2['mid'], (m) => m['deleted'] === true);
    ok('ui home 7: delete own → deleted for alice, no text, nobody named', d1['http'] === 200 && aD?.['text'] === '' && aD['deleted_by'] === undefined, JSON.stringify(aD));
    const d2 = await B.call('POST', '/api/groups/delete', { group: gid, mid: m1 });
    ok('ui home 7: a member deletes another\'s → 409 group_role', d2['http'] === 409 && d2['error']?.check === 'group_role', errOf(d2));
    await seen(A, s3['mid'], () => true);
    const d3 = await A.call('POST', '/api/groups/delete', { group: gid, mid: s3['mid'] });
    const bD = await seen(B, s3['mid'], (m) => m['deleted'] === true);
    ok('ui home 7: the owner deletes bob\'s → deleted, by her name (the moderation record)', d3['http'] === 200 && typeof bD?.['deleted_by'] === 'string' && bD['deleted_by'] !== '', JSON.stringify(bD));

    // Pins.
    const p0 = await B.call('POST', '/api/groups/pin', { group: gid, mid: m1 });
    ok('ui home 7: a member pins → 409 group_role', p0['http'] === 409 && p0['error']?.check === 'group_role', errOf(p0));
    const p1 = await A.call('POST', '/api/groups/pin', { group: gid, mid: m1 });
    const bP = await until(async () => { const h = await B.hist(gid); return h['pins']?.length === 1 ? h : undefined; });
    ok('ui home 7: pin → bob\'s history lists it (mid, name, its line), the message pinned', p1['http'] === 200 && bP?.['pins']?.[0]?.mid === m1 && bP['pins']?.[0]?.text === 'Lunch at one'
      && (bP['messages'] as J[]).find((m) => m['mid'] === m1)?.['pinned'] === true && (await B.group(gid))?.pins.includes(m1), JSON.stringify(bP?.['pins']));
    await A.call('POST', '/api/groups/pin', { group: gid, mid: m1, on: false });
    const unp = await until(async () => ((await B.hist(gid))['pins'] as J[]).length === 0);
    ok('ui home 7: unpin → the list empty', unp === true);
    await A.call('POST', '/api/groups/pin', { group: gid, mid: m1 });

    // Polls.
    const pl = await A.call('POST', '/api/groups/poll', { group: gid, question: 'Where?', options: ['Pizza', ' Soup ', ''], multi: false });
    ok('ui home 7: poll → mid (blank options dropped, trimmed)', pl['http'] === 200 && /^[0-9a-f]{16}$/.test(pl['mid']), say(pl));
    const bad1 = await A.call('POST', '/api/groups/poll', { group: gid, question: 'One?', options: ['only'] });
    ok('ui home 7: a poll of one answer → 400', bad1['http'] === 400, errOf(bad1));
    const bPoll = await seen(B, pl['mid'], (m) => Boolean(m['poll']));
    ok('ui home 7: bob sees the poll: question, options, single, tallies 0, mine none; the line "Poll: Where?"', bPoll?.['poll'].question === 'Where?' && bPoll['poll']?.options.join() === 'Pizza,Soup'
      && bPoll['poll']?.multi === false && bPoll['poll']?.tallies.join() === '0,0' && bPoll['poll']?.mine.length === 0 && bPoll['text'] === 'Poll: Where?', JSON.stringify(bPoll));
    const v1 = await B.call('POST', '/api/groups/vote', { group: gid, mid: pl['mid'], choices: [1] });
    const aV = await seen(A, pl['mid'], (m) => m['poll'].tallies[1] === 1);
    ok('ui home 7: vote → alice sees Soup 1, one voter', v1['http'] === 200 && aV?.['poll'].voters === 1 && aV['poll']?.mine.length === 0, JSON.stringify(aV?.['poll']));
    const v2 = await B.call('POST', '/api/groups/vote', { group: gid, mid: pl['mid'], choices: [0, 1] });
    ok('ui home 7: two answers in a single-answer poll → 400', v2['http'] === 400, errOf(v2));
    await B.call('POST', '/api/groups/vote', { group: gid, mid: pl['mid'], choices: [0] });
    const aV2 = await seen(A, pl['mid'], (m) => m['poll'].tallies.join() === '1,0');
    ok('ui home 7: a changed vote counts once (the last)', aV2 !== undefined, JSON.stringify((await mOf(A, pl['mid']))?.['poll']));
    const bMine = await mOf(B, pl['mid']);
    ok('ui home 7: bob\'s choice is his (mine [0])', bMine?.['poll'].mine.join() === '0', JSON.stringify(bMine?.['poll']));
    await B.call('POST', '/api/groups/vote', { group: gid, mid: pl['mid'], choices: [] });
    const aV3 = await seen(A, pl['mid'], (m) => m['poll'].voters === 0);
    ok('ui home 7: choices [] takes the vote back', aV3 !== undefined);
    const pe0 = await B.call('POST', '/api/groups/poll_end', { group: gid, mid: pl['mid'] });
    ok('ui home 7: a member ends another\'s poll → 409 group_role', pe0['http'] === 409 && pe0['error']?.check === 'group_role', errOf(pe0));
    const pe = await A.call('POST', '/api/groups/poll_end', { group: gid, mid: pl['mid'] });
    const bC = await seen(B, pl['mid'], (m) => m['poll'].closed === true);
    ok('ui home 7: the sender ends it → closed for bob', pe['http'] === 200 && bC !== undefined);
    const pm = await B.call('POST', '/api/groups/poll', { group: gid, question: 'Bring?', options: ['Cups', 'Plates', 'Napkins'], multi: true });
    const vm = await A.call('POST', '/api/groups/vote', { group: gid, mid: pm['mid'], choices: [2, 0] });
    const bM = await seen(B, pm['mid'], (m) => m['poll'].tallies.join() === '1,0,1');
    ok('ui home 7: a member\'s poll of many answers; two at once count', pm['http'] === 200 && vm['http'] === 200 && bM?.['poll'].multi === true, JSON.stringify(bM?.['poll']));

    // A file in the log, in chunks of 128 KiB.
    const bytes = randomBytes(300 * 1024), up = randomBytes(8).toString('hex'), C128 = 128 * 1024;
    let last: J = {};
    for (let off = 0; off < bytes.length; off += C128) {
      last = await A.call('POST', '/api/groups/file', { group: gid, upload: up, name: 'notes.bin', type: 'application/octet-stream', size: bytes.length, offset: off, data: bytes.subarray(off, off + C128).toString('base64'), ...(off === 0 && { text: 'the notes' }) });
      if (last['http'] !== 200) break;
    }
    ok('ui home 7: a file of 300 KiB up in 3 chunks → the last answers mid and seq', last['http'] === 200 && /^[0-9a-f]{16}$/.test(last['mid']) && last['got'] === bytes.length, say(last, 300));
    const bF = await seen(B, last['mid'], (m) => Boolean(m['file']));
    ok('ui home 7: bob sees the file (name, size, type) and its text', bF?.['file'].name === 'notes.bin' && bF['file']?.size === bytes.length && bF['text'] === 'the notes' && !bF['file']?.only, JSON.stringify(bF));
    const got = await B.call('GET', `/api/groups/file?group=${gid}&mid=${last['mid']}`);
    ok('ui home 7: GET /api/groups/file → the same bytes', got['http'] === 200 && got['name'] === 'notes.bin' && Buffer.from(String(got['data']), 'base64').equals(bytes), `${errOf(got)} ${got['size']}`);
    // Metadata (apps/contact/metadata.mjs): a photo into the group is cleaned on this device first; held, it says what was found.
    {
      const xmp = Buffer.from('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF><rdf:Description exif:GPSLatitude="48,51N-SECRET"/></rdf:RDF></x:xmpmeta>', 'latin1');
      const seg = Buffer.concat([Buffer.from([0xff, 0xe1, (xmp.length + 2) >> 8, (xmp.length + 2) & 255]), xmp]);
      const pic = Buffer.concat([Buffer.from([0xff, 0xd8]), seg, Buffer.from([0xff, 0xda, 0, 8, 1, 1, 0, 0, 63, 0, 0x12, 0xff, 0xd9])]), upP = randomBytes(8).toString('hex');
      const h1 = await A.call('POST', '/api/groups/file', { group: gid, upload: upP, name: 'IMG_1.jpg', type: 'image/jpeg', size: pic.length, offset: 0, data: pic.toString('base64'), hold: true });
      const md = h1['metadata'] as J | undefined;
      ok('ui home 7: a photo held → {held, metadata}: the location found, nothing sent yet', h1['http'] === 200 && h1['held'] === true && md?.['state'] === 'found' && (md['found'] as string[]).includes('location') && h1['mid'] === undefined, say(h1));
      const g1 = await A.call('POST', '/api/groups/file', { group: gid, upload: upP, send: true });
      const bP = g1['mid'] ? await seen(B, g1['mid'], (m) => Boolean(m['file'])) : undefined;
      const gP = bP ? await B.call('GET', `/api/groups/file?group=${gid}&mid=${g1['mid']}`) : {};
      const back = Buffer.from(String(gP['data'] ?? ''), 'base64');
      ok('ui home 7: Send → the photo in the log without its metadata (the setting removes)', g1['http'] === 200 && back.length > 0 && !back.includes('SECRET') && back[0] === 0xff && back[1] === 0xd8, `${say(g1)} ${back.length}`);
      const dmg = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 0x41]), upD = randomBytes(8).toString('hex');
      const r1 = await A.call('POST', '/api/groups/file', { group: gid, upload: upD, name: 'bad.jpg', type: 'image/jpeg', size: dmg.length, offset: 0, data: dmg.toString('base64') });
      ok('ui home 7: a damaged JPEG, not kept → 409 metadata, the line naming why and how to keep', r1['http'] === 409 && (r1['error'] as J | undefined)?.['check'] === 'metadata' && /could not be removed from bad\.jpg/.test(String((r1['error'] as J | undefined)?.['message'])), JSON.stringify(r1));
    }
    // At the limit: 8 MiB exactly, 32 parts in the log (the free tier's rate: 2 a second after a burst of 20).
    const full = randomBytes(8 * 2 ** 20), up8 = randomBytes(8).toString('hex'), t8 = Date.now();
    let l8: J = {};
    for (let off = 0; off < full.length; off += C128) {
      l8 = await A.call('POST', '/api/groups/file', { group: gid, upload: up8, name: 'video.mp4', type: 'video/mp4', size: full.length, offset: off, data: full.subarray(off, off + C128).toString('base64') });
      if (l8['http'] !== 200) break;
    }
    // The group's rate is spent now (32 parts): a joiner's door request shares it and is tried again, not refused (step 7: a join
    // here failed with rate, and its joining group was dropped). cy joins here; the picture comes later, to a member.
    const jC = await C.call('POST', '/api/groups/join', { code: ln['code'] });
    ok('ui home 7: cy asks to join right after the 8 MiB file (the group\'s rate spent) → waiting, not rate', jC['http'] === 200 && jC['status'] === 'waiting', say(jC));
    const b8 = l8['mid'] ? await seen(B, l8['mid'], (m) => Boolean(m['file']), 60000) : undefined;
    const g8 = b8 ? await B.call('GET', `/api/groups/file?group=${gid}&mid=${l8['mid']}`) : {};
    ok(`ui home 7: a file of 8 MiB exactly goes (32 parts) and reads back byte for byte, its text "File: video.mp4" (${Math.round((Date.now() - t8) / 1000)} s)`, l8['http'] === 200 && b8?.['file'].only === true && b8['text'] === 'File: video.mp4'
      && Buffer.from(String(g8['data'] ?? ''), 'base64').equals(full), `${say(l8)} ${errOf(g8)}`);
    const big = await A.call('POST', '/api/groups/file', { group: gid, upload: randomBytes(8).toString('hex'), name: 'big.iso', size: 9 * 2 ** 20, offset: 0, data: 'AAAA' });
    ok('ui home 7: a file over 8 MiB → 400 group_file_size, the limit said', big['http'] === 400 && big['error']?.check === 'group_file_size' && /8 MiB/.test(big['error']?.message), JSON.stringify(big));
    const skip = await A.call('POST', '/api/groups/file', { group: gid, upload: randomBytes(8).toString('hex'), name: 'x', size: 10, offset: 5, data: 'AAAA' });
    ok('ui home 7: a chunk out of order → 409 upload', skip['http'] === 409 && skip['error']?.check === 'upload', errOf(skip));
    const none = await B.call('GET', `/api/groups/file?group=${gid}&mid=${m1}`);
    ok('ui home 7: GET file of a message with none → 400', none['http'] === 400, errOf(none));
    const s4 = await B.call('POST', '/api/groups/send', { group: gid, text: 'del me' });
    void s4;

    // The group's picture and about.
    const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(2000)]);
    const av0 = await B.call('POST', '/api/groups/avatar', { group: gid, type: 'image/jpeg', data: jpeg.toString('base64'), w: 256, h: 256 });
    ok('ui home 7: a member sets the group\'s picture → 409 group_role', av0['http'] === 409 && av0['error']?.check === 'group_role', errOf(av0));
    const av = await A.call('POST', '/api/groups/avatar', { group: gid, type: 'image/jpeg', data: jpeg.toString('base64'), w: 256, h: 256 });
    const bAv = await until(async () => { const g = await B.group(gid); return g?.picture ? g : undefined; });
    const pic = await B.call('GET', `/api/picture?of=${gid}`);
    ok('ui home 7: the owner sets it → bob\'s list has its rev; GET /api/picture?of=gid → the same bytes, not local', av['http'] === 200 && bAv?.settings.avatar?.type === 'image/jpeg'
      && pic['http'] === 200 && Buffer.from(String(pic['data']), 'base64').equals(jpeg) && pic['local'] === false && pic['rev'] === bAv?.picture, `${errOf(av)} ${errOf(pic)}`);
    const ab = await A.call('POST', '/api/groups/set', { group: gid, key: 'about', value: 'Lunch crew. Be kind.' });
    const bAb = await until(async () => { const g = await B.group(gid); return g?.settings.about === 'Lunch crew. Be kind.' ? g : undefined; });
    ok('ui home 7: about → bob reads it', ab['http'] === 200 && bAb !== undefined);
    const ab2 = await A.call('POST', '/api/groups/set', { group: gid, key: 'about', value: 'x'.repeat(501) });
    ok('ui home 7: about over 500 characters → 400', ab2['http'] === 400, errOf(ab2));
    // cy (asked above) a member: alice's page lets it in at the door row, cy's reads its reply topic every 5 s; then the
    // picture, set after cy joined: a later row, read by a member.
    const cMember = await until(async () => { const g = await C.group(gid); return g?.status === 'member' ? g : undefined; }, 90000);
    const cIn = cMember ? await until(async () => { const g = await C.group(gid); return g?.picture ? g : undefined; }, 30000) : undefined;
    const cPic = cIn ? await C.call('GET', `/api/picture?of=${gid}`) : undefined;
    ok('ui home 7: cy a member; the group\'s picture reaches it, the same bytes', cIn !== undefined && cPic?.['http'] === 200 && Buffer.from(String(cPic['data'] ?? ''), 'base64').equals(jpeg),
      `${say(await C.group(gid))} ${say((await A.group(gid))?.requests)} ${errOf(cPic)}`);
    // dan joins after the picture was set: its row (keep slot 9) is older than dan, its key goes with the roster's in the welcome.
    const jD = await D.call('POST', '/api/groups/join', { code: ln['code'] });
    const dMember = jD['http'] === 200 ? await until(async () => { const g = await D.group(gid); return g?.status === 'member' ? g : undefined; }, 90000) : undefined;
    const dIn = dMember ? await until(async () => { const g = await D.group(gid); return g?.picture ? g : undefined; }, 30000) : undefined;
    const dPic = dIn ? await D.call('GET', `/api/picture?of=${gid}`) : undefined;
    ok('ui home 7: dan joins after the picture was set: a member, the picture there (read with the roster), the same bytes', dIn !== undefined && dPic?.['http'] === 200
      && Buffer.from(String(dPic['data'] ?? ''), 'base64').equals(jpeg), `${say(jD)} ${say(await D.group(gid))} ${errOf(dPic)}`);

    // Channel mode: members react and vote, never post.
    const ch = await A.call('POST', '/api/groups/set', { group: gid, key: 'channel', value: 'on' });
    await until(async () => (await B.group(gid))?.settings.channel === true);
    const bs = await B.call('POST', '/api/groups/send', { group: gid, text: 'can I?' }), bp = await B.call('POST', '/api/groups/poll', { group: gid, question: 'Q?', options: ['a', 'b'] });
    ok('ui home 7: channel on: a member sends or polls → 409 group_role', ch['http'] === 200 && bs['http'] === 409 && bs['error']?.check === 'group_role' && bp['http'] === 409, `${errOf(ch)} ${errOf(bs)} ${errOf(bp)}`);
    const long = 'Long news. '.repeat(500).trim();
    const as = await A.call('POST', '/api/groups/send', { group: gid, text: long });
    ok('ui home 7: channel on: an admin posts 5,000 characters (the admin credential: past the relay\'s 4 KiB for members)', as['http'] === 200, say(as, 300));
    await seen(B, as['mid'], () => true);
    const br = await B.call('POST', '/api/groups/react', { group: gid, mid: as['mid'], emoji: '🎉' });
    const aSeesR = await seen(A, as['mid'], (m) => m['reactions']?.[0]?.emoji === '🎉');
    ok('ui home 7: channel on: a member reacts → 200, the admin sees it', br['http'] === 200 && aSeesR !== undefined, errOf(br));
    const pc = await A.call('POST', '/api/groups/poll', { group: gid, question: 'Next?', options: ['Mon', 'Tue'] });
    await seen(B, pc['mid'], () => true);
    const bv = await B.call('POST', '/api/groups/vote', { group: gid, mid: pc['mid'], choices: [1] });
    ok('ui home 7: channel on: a member votes → 200', pc['http'] === 200 && bv['http'] === 200, `${errOf(pc)} ${errOf(bv)}`);
    const avOff = await A.call('POST', '/api/groups/avatar', { group: gid, remove: true });
    const bNoPic = await until(async () => { const g = await B.group(gid); return g && !g.picture ? g : undefined; });
    ok('ui home 7: the picture removed → bob\'s list has none', avOff['http'] === 200 && bNoPic !== undefined, errOf(avOff));
  } finally {
    for (const p of pages) await p.close();
    await relay.close?.();
    rmSync(H, { recursive: true, force: true });
  }
}
if (import.meta.filename === process.argv[1]) { const { done } = await import('./test-helpers.ts'); await homeFeaturesUi(); done(import.meta.filename); }
