// SPDX-License-Identifier: AGPL-3.0-only
// Home groups in the page (design/groups-build.md step 6, UI-API.md "Home groups"): four pages (`sigelo-agent ui`, the same
// apps/contact/page.mjs routes the phone app serves) on the in-process relay. alice makes a home group and its links; bob joins
// by code and is approved, cy asks and is refused (then cancels), dan joins by the link of an auto link; the chat both ways
// (the list's last line, unread, the "New messages" mark, Mute); dan kicked, then banned and unbanned; bob made admin and
// given the group; bob ends it. Every route and every state a screen shows. Run by test-ui.ts; alone: node test-ui-home.ts
import { request } from 'node:http';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { newRoot } from 'sigelo/dist/keys.js';
import { CLI, hasRelay, NO_RELAY, ok, startTestRelay, tmpHome } from './test-helpers.ts';

type J = Record<string, any>;
export async function homeGroupsUi(): Promise<void> {
  if (!hasRelay()) { console.log(`SKIP ui home groups: ${NO_RELAY}`); return; }
  const ui = await import('./sigelo-agent-ui.ts');
  const H = tmpHome('ui-home');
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
    return { call, me, group };
  };
  const until = async <T>(f: () => Promise<T | undefined | false>, ms = 30000): Promise<T | undefined> => { const e = Date.now() + ms; for (;;) { const v = await f(); if (v || Date.now() > e) return v || undefined; await new Promise((r) => setTimeout(r, 250)); } };
  const errOf = (r: J) => `${r['http']} ${r['error']?.check}`;
  try {
    const A = await open('alice'), B = await open('bob'), C = await open('cy'), D = await open('dan');

    // New group with home: no members → a home group at this page's relay, alice its owner.
    const mk = await A.call('POST', '/api/groups/create', { name: 'Porto trip' }), gid = mk['group']?.gid as string;
    const g0 = await A.group(gid);
    ok('ui home: create {name} (no members) → a home group (v 2) at the page\'s relay; alice owner; listed in GET /api/groups with home, role, settings, members',
      mk['http'] === 200 && g0?.v === 2 && g0.home === 'relay.test' && g0.home_own === true && g0.role === 'owner' && g0.mine === true && g0.status === 'member'
      && g0.members.length === 1 && g0.members[0].role === 'owner' && g0.members[0].kind === 'human' && g0.settings.join === 'request' && g0.settings.history === 'request' && g0.requests === 0, JSON.stringify(mk).slice(0, 600));
    const badHome = await A.call('POST', '/api/groups/create', { name: 'x', home: 'Not A Host!' }), badName = await A.call('POST', '/api/groups/create', { name: '' });
    ok('ui home: create with a home that is no host → 400; an empty name → 400', badHome['http'] === 400 && badName['http'] === 400, `${errOf(badHome)} ${errOf(badName)}`);

    // A supergroup's address (step 9): looked up as a card at its relay; no such name there → 404 group_name.
    const noName = await A.call('POST', '/api/groups/preview', { code: 'nobody@relay.test' }), noJoin = await A.call('POST', '/api/groups/join', { code: 'https://sigelo.io/join#nobody@relay.test' });
    ok('ui home: preview and join of a supergroup address (name@relay, or its link) with no such name there → 404 group_name', noName['http'] === 404 && noName['error']?.check === 'group_name' && noJoin['http'] === 404, `${errOf(noName)} ${errOf(noJoin)}`);

    // An invite link: 7 days, approved by an admin.
    const ln = await A.call('POST', '/api/groups/link', { group: gid, ttl: 7 * 86400 });
    ok('ui home: link → a GRP code (short), its link https://sigelo.io/join#GRP-…, the owner\'s four words, exp in 7 days, approve admin; no long invite in the answer',
      ln['http'] === 200 && /^GRP-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(ln['code']) && ln['link'] === `https://sigelo.io/join#${ln['code']}` && String(ln['words']).split(' ').length === 4
      && Math.abs(ln['exp'] - Date.now() / 1000 - 7 * 86400) < 60 && ln['approve'] === 'admin' && !('invite' in ln), JSON.stringify(ln));
    const badTtl = await A.call('POST', '/api/groups/link', { group: gid, ttl: 60 }), badAp = await A.call('POST', '/api/groups/link', { group: gid, approve: 'maybe' });
    ok('ui home: a link for a minute → 400 group_link (1 hour to 366 days); approve other than auto or admin → 400', badTtl['http'] === 400 && badTtl['error']?.check === 'group_link' && badAp['http'] === 400, `${errOf(badTtl)} ${errOf(badAp)}`);
    const listed = (await A.group(gid))?.links;
    ok('ui home: the group lists its live link with code and link', listed?.length === 1 && listed[0].code === ln['code'] && listed[0].link === ln['link'] && listed[0].approve === 'admin', JSON.stringify(listed));

    // Join screen: preview, then Ask to join.
    const pv = await B.call('POST', '/api/groups/preview', { code: String(ln['code']).toLowerCase() });
    ok('ui home: preview a code (as typed, lower case) → name, home, owner and its four words, approve admin, exp; not joined yet',
      pv['http'] === 200 && pv['gid'] === gid && pv['name'] === 'Porto trip' && pv['home'] === 'relay.test' && pv['owner'] === A.me && pv['words'] === ln['words'] && pv['approve'] === 'admin' && pv['status'] === null, JSON.stringify(pv));
    const pvBad = await B.call('POST', '/api/groups/preview', { code: 'GRP-AAAA-AAAA' }), pvJunk = await B.call('POST', '/api/groups/preview', { code: 'hello' });
    ok('ui home: preview of a code nobody parked → 400 group_code; of junk → 400', pvBad['http'] === 400 && pvBad['error']?.check === 'group_code' && pvJunk['http'] === 400, `${errOf(pvBad)} ${errOf(pvJunk)}`);
    const jb = await B.call('POST', '/api/groups/join', { code: ln['code'] });
    const gb = await B.group(gid);
    ok('ui home: join by code → waiting; listed as joining with when and "admin" (Waiting for an admin)',
      jb['http'] === 200 && jb['status'] === 'waiting' && jb['approve'] === 'admin' && gb?.status === 'joining' && gb.joining?.approve === 'admin' && typeof gb.joining?.at === 'number', JSON.stringify([jb, gb]).slice(0, 600));
    const again = await B.call('POST', '/api/groups/join', { code: ln['code'] });
    ok('ui home: join again while waiting → 409 group_member', again['http'] === 409 && again['error']?.check === 'group_member', errOf(again));
    const jc = await C.call('POST', '/api/groups/join', { code: ln['link'] });
    ok('ui home: join by the link (https://sigelo.io/join#GRP-…) → waiting', jc['http'] === 200 && jc['status'] === 'waiting', JSON.stringify(jc));

    // Requests (admins): both, then approve bob, refuse cy.
    const twoReq = await until(async () => { const g = await A.group(gid); return g?.requests === 2 ? g : undefined; });
    const rq = await A.call('GET', `/api/groups/requests?group=${gid}`), reqs = (rq['requests'] ?? []) as J[];
    ok('ui home: the requests reach the owner\'s page by themselves (a door row, a sync): requests 2; GET /api/groups/requests → each with id, name, four words, agent false',
      twoReq !== undefined && rq['http'] === 200 && reqs.length === 2 && reqs.every((x) => x['kind'] === 'join' && typeof x['id'] === 'string' && String(x['words']).split(' ').length === 4 && x['agent'] === false)
      && reqs.some((x) => x['did'] === B.me) && reqs.some((x) => x['did'] === C.me), JSON.stringify(rq).slice(0, 800));
    const nr = await B.call('GET', `/api/groups/requests?group=${gid}`);
    ok('ui home: requests on a joiner\'s page → an empty list', nr['http'] === 200 && (nr['requests'] as J[]).length === 0, JSON.stringify(nr));
    const ap = await A.call('POST', '/api/groups/approve', { group: gid, id: reqs.find((x) => x['did'] === B.me)!['id'] });
    const rf = await A.call('POST', '/api/groups/refuse', { group: gid, id: reqs.find((x) => x['did'] === C.me)!['id'] });
    const left1 = await A.call('GET', `/api/groups/requests?group=${gid}`);
    ok('ui home: approve bob → 200, a member in the list; refuse cy → refused, the list empty',
      ap['http'] === 200 && ap['group']?.members.some((m: J) => m['did'] === B.me && m['role'] === 'member') && rf['http'] === 200 && rf['refused'] && (left1['requests'] as J[]).length === 0, JSON.stringify([ap['group']?.members, rf]).slice(0, 600));
    const rf2 = await A.call('POST', '/api/groups/refuse', { group: gid, id: 'nope' });
    ok('ui home: refuse a request that is not waiting → 409 group_request', rf2['http'] === 409 && rf2['error']?.check === 'group_request', errOf(rf2));
    const bIn = await until(async () => { const g = await B.group(gid); return g?.status === 'member' ? g : undefined; });
    ok('ui home: approved: bob\'s page turns member by itself (the answer, every 5 s while joining); role member; the owner named alice? (its name as it joined)',
      bIn?.role === 'member' && bIn.members.length === 2 && bIn.members.some((m: J) => m['me'] && m['role'] === 'member'), JSON.stringify(bIn).slice(0, 600));
    const cWait = await C.group(gid);
    ok('ui home: refused: no word on the wire, cy still waits (joining)', cWait?.status === 'joining', JSON.stringify(cWait).slice(0, 300));
    const dropC = await C.call('POST', '/api/groups/drop', { group: gid });
    ok('ui home: drop (Cancel request) → gone from cy\'s list', dropC['http'] === 200 && dropC['was'] === 'joining' && (await C.group(gid)) === undefined, JSON.stringify(dropC));
    const dropB = await B.call('POST', '/api/groups/drop', { group: gid });
    ok('ui home: drop a group I am a member of → 409 group_member (leave first)', dropB['http'] === 409 && dropB['error']?.check === 'group_member', errOf(dropB));

    // The chat: alice writes, bob reads (unread, the "New messages" mark, the list's last line), bob answers with a mention.
    const s1 = await A.call('POST', '/api/groups/send', { group: gid, text: 'Train at 9?' });
    ok('ui home: send → mid and seq', s1['http'] === 200 && /^[0-9a-f]{16}$/.test(s1['mid']) && typeof s1['seq'] === 'number', JSON.stringify(s1));
    const bSaw = await until(async () => { const g = await B.group(gid); return g?.unread === 1 ? g : undefined; });
    ok('ui home: the message reaches bob\'s page by itself: unread 1, last {name: alice\'s, text}, chats.rev moved',
      bSaw?.last?.text === 'Train at 9?' && bSaw.last.mine === false && typeof bSaw.last.name === 'string', JSON.stringify(bSaw?.last));
    const st = await B.call('GET', '/api/state');
    ok('ui home: state chats counts the home group\'s unread', st['chats'].unread >= 1, JSON.stringify(st['chats']));
    const h1 = await B.call('GET', `/api/groups/history?group=${gid}`);
    ok('ui home: history → the message (from, name, role, kind, mine false), unread_from its mid; read now',
      h1['http'] === 200 && h1['messages'].length === 1 && h1['messages'][0].text === 'Train at 9?' && h1['messages'][0].from === A.me && h1['messages'][0].role === 'owner' && h1['messages'][0].kind === 'human'
      && h1['messages'][0].mine === false && h1['unread_from'] === s1['mid'] && (await B.group(gid))?.unread === 0, JSON.stringify(h1).slice(0, 600));
    const h2 = await B.call('GET', `/api/groups/history?group=${gid}`);
    ok('ui home: history again → unread_from null', h2['unread_from'] === null);
    const aliceName = (await B.group(gid))!.members.find((m: J) => m['role'] === 'owner')['name'];
    const s2 = await B.call('POST', '/api/groups/send', { group: gid, text: `Yes @${aliceName}, see you`, re: s1['mid'] });
    const aSaw = await until(async () => { const h = await A.call('GET', `/api/groups/history?group=${gid}`); return h['messages'].length === 2 ? h : undefined; });
    const m2 = aSaw?.['messages'][1];
    ok('ui home: bob\'s reply reaches alice: re, @name a mention of her (mentioned), mine on bob\'s side', s2['http'] === 200 && m2?.re === s1['mid'] && m2.mentioned === true && m2.mine === false, JSON.stringify(m2));
    const mute = await B.call('POST', '/api/notify', { chat: gid, on: false });
    ok('ui home: Mute a home group (POST /api/notify {chat: gid}) → notify false in the list', mute['http'] === 200 && (await B.group(gid))?.notify === false, JSON.stringify(mute));
    await B.call('POST', '/api/notify', { chat: gid, on: true });
    const sr = await B.call('GET', `/api/search?q=train&group=${gid}`);
    ok('ui home: search finds a home group\'s message', sr['http'] === 200 && sr['hits'].length === 1 && sr['hits'][0].chat === gid && sr['hits'][0].kind === 'group', JSON.stringify(sr).slice(0, 300));
    const empty = await A.call('POST', '/api/groups/send', { group: gid, text: '  ' });
    ok('ui home: send an empty text → 400', empty['http'] === 400, errOf(empty));
    // A forward into a home group (UI-API.md "Forwards"): marked on the sender's page only (gfwd); the body is the group's, unchanged.
    const fw = await A.call('POST', '/api/groups/send', { group: gid, text: 'Passed on', fwd: true }), fwRe = await A.call('POST', '/api/groups/send', { group: gid, text: 'x', fwd: true, re: s1['mid'] });
    const fwA = ((await A.call('GET', `/api/groups/history?group=${gid}`))['messages'] as J[]).find((m) => m['mid'] === fw['mid']);
    const fwB = await until(async () => ((await B.call('GET', `/api/groups/history?group=${gid}`))['messages'] as J[]).find((m) => m['mid'] === fw['mid']));
    ok('ui home: send {fwd: true} → my copy fwd: true (this page\'s mark), theirs without; with re → 400', fw['http'] === 200 && fwA?.['fwd'] === true && fwB !== undefined && fwB['fwd'] === undefined
      && fwRe['http'] === 400, JSON.stringify([fwA, fwB, fwRe['error']]));

    // Settings (admins; history and agents the owner's).
    const s3 = await A.call('POST', '/api/groups/set', { group: gid, key: 'history', value: 'always' }), s4 = await A.call('POST', '/api/groups/set', { group: gid, key: 'brake', value: 5 });
    const s5 = await A.call('POST', '/api/groups/set', { group: gid, key: 'channel', value: 'off' }), s6 = await A.call('POST', '/api/groups/set', { group: gid, key: 'colour', value: 'red' });
    const g3 = await A.group(gid);
    ok('ui home: set history always, brake 5, channel off → settings; an unknown key → 400', s3['http'] === 200 && s4['http'] === 200 && s5['http'] === 200 && s6['http'] === 400
      && g3?.settings.history === 'always' && g3.settings.brake === 5 && g3.settings.channel === false, JSON.stringify(g3?.settings));
    const s7 = await B.call('POST', '/api/groups/set', { group: gid, key: 'history', value: 'never' });
    ok('ui home: a member sets history → 409 group_role', s7['http'] === 409 && s7['error']?.check === 'group_role', errOf(s7));
    const rn = await A.call('POST', '/api/groups/rename', { group: gid, name: 'Porto' });
    ok('ui home: rename → the name', rn['http'] === 200 && (await A.group(gid))?.name === 'Porto', JSON.stringify(rn).slice(0, 200));

    // An auto link: dan joins by its link with no tap; then removed, banned, unbanned.
    const la = await A.call('POST', '/api/groups/link', { group: gid, ttl: 3600, approve: 'auto' });
    const pd = await D.call('POST', '/api/groups/preview', { code: la['link'] });
    const jd = await D.call('POST', '/api/groups/join', { code: la['link'] });
    ok('ui home: an auto link for an hour; preview says auto (Join, not Ask to join); join', la['http'] === 200 && la['approve'] === 'auto' && pd['approve'] === 'auto' && jd['status'] === 'waiting' && jd['approve'] === 'auto', JSON.stringify([la, pd['approve'], jd['approve']]));
    const dIn = await until(async () => { const g = await D.group(gid); return g?.status === 'member' ? g : undefined; });
    ok('ui home: joined by link with no tap: alice\'s page approves an auto link\'s request by itself; dan a member', dIn?.role === 'member', JSON.stringify(await D.group(gid)).slice(0, 300));
    const kickB = await B.call('POST', '/api/groups/kick', { group: gid, member: D.me });
    ok('ui home: a member removes another → 409 group_role', kickB['http'] === 409 && kickB['error']?.check === 'group_role', errOf(kickB));
    const k1 = await A.call('POST', '/api/groups/kick', { group: gid, member: D.me });
    ok('ui home: Remove dan → gone from alice\'s members', k1['http'] === 200 && !(await A.group(gid))?.members.some((m: J) => m['did'] === D.me), JSON.stringify(k1).slice(0, 300));
    const dOut = await until(async () => { const g = await D.group(gid); return g?.status === 'removed' ? g : undefined; });
    ok('ui home: kicked: dan\'s page says removed, not banned', dOut?.banned === false, JSON.stringify(dOut).slice(0, 300));
    const dSend = await D.call('POST', '/api/groups/send', { group: gid, text: 'still here?' });
    ok('ui home: a removed member sends → 409', dSend['http'] === 409, errOf(dSend));
    const dd = await D.call('POST', '/api/groups/drop', { group: gid });
    const once = await D.call('POST', '/api/groups/join', { code: la['code'] });
    ok('ui home: a second request through the same link the same day → 409 home_once (the relay: one a day)', once['http'] === 409 && once['error']?.check === 'home_once' && (await D.group(gid)) === undefined, errOf(once));
    const la2 = await A.call('POST', '/api/groups/link', { group: gid, ttl: 86400, approve: 'auto' });
    const jd2 = await D.call('POST', '/api/groups/join', { code: la2['code'] });
    const dBack = await until(async () => { const g = await D.group(gid); return g?.status === 'member' ? g : undefined; });
    ok('ui home: a removed member deletes the chat (drop) and joins again by a new auto link → a member', dd['http'] === 200 && dd['was'] === 'removed' && jd2['http'] === 200 && dBack !== undefined,
      JSON.stringify([dd, jd2, await D.group(gid), (await A.group(gid))?.requests, (await A.call('GET', '/api/state'))['me'].error]).slice(0, 900));
    const k2 = await A.call('POST', '/api/groups/kick', { group: gid, member: D.me, bar: true });
    const gA = await A.group(gid);
    ok('ui home: Remove and ban → barred, named', k2['http'] === 200 && gA?.barred.length === 1 && gA.barred[0].did === D.me && typeof gA.barred[0].name === 'string', JSON.stringify(gA?.barred));
    const dBan = await until(async () => { const g = await D.group(gid); return g?.banned === true ? g : undefined; });
    ok('ui home: banned: dan\'s page says removed and banned', dBan?.status === 'removed', String(JSON.stringify(await D.group(gid))).slice(0, 300));
    const ub = await A.call('POST', '/api/groups/unbar', { group: gid, member: D.me });
    ok('ui home: Unban → barred empty', ub['http'] === 200 && (await A.group(gid))?.barred.length === 0, JSON.stringify(ub).slice(0, 300));
    const ul = await A.call('POST', '/api/groups/unlink', { group: gid, id: la['id'] });
    const pGone = await D.call('POST', '/api/groups/preview', { code: la['code'] });
    ok('ui home: Revoke the link → gone from the list; its code no longer found (400 group_code)', ul['http'] === 200 && !(await A.group(gid))?.links.some((l: J) => l['id'] === la['id']) && pGone['http'] === 400, `${errOf(ul)} ${errOf(pGone)}`);

    // Roles, hand over, leave, end.
    const ra = await A.call('POST', '/api/groups/role', { group: gid, member: B.me, role: 'admin' }), rb = await A.call('POST', '/api/groups/role', { group: gid, member: B.me, role: 'boss' });
    ok('ui home: Make admin → bob admin; a role that is none → 400', ra['http'] === 200 && ra['group']?.members.some((m: J) => m['did'] === B.me && m['role'] === 'admin') && rb['http'] === 400, JSON.stringify(ra).slice(0, 300));
    const bAdmin = await until(async () => { const g = await B.group(gid); return g?.role === 'admin' ? g : undefined; });
    ok('ui home: bob\'s page says admin', bAdmin !== undefined);
    const ho = await A.call('POST', '/api/groups/handover', { group: gid, member: B.me });
    ok('ui home: Hand over to bob → bob owner, alice admin', ho['http'] === 200 && ho['group']?.role === 'admin' && ho['group'].members.some((m: J) => m['did'] === B.me && m['role'] === 'owner'), JSON.stringify(ho).slice(0, 400));
    const bOwner = await until(async () => { const g = await B.group(gid); return g?.role === 'owner' && g.mine ? g : undefined; });
    ok('ui home: handed over: bob\'s page says owner (Delete group is his)', bOwner !== undefined, JSON.stringify(await B.group(gid)).slice(0, 300));
    const endA = await A.call('POST', '/api/groups/end', { group: gid });
    ok('ui home: an admin ends the group → 409 group_role (the owner only)', endA['http'] === 409 && endA['error']?.check === 'group_role', errOf(endA));
    const hist = await A.call('POST', '/api/groups/history', { group: gid });
    ok('ui home: ask for earlier messages (history) → 200', hist['http'] === 200, errOf(hist));
    const endB = await B.call('POST', '/api/groups/end', { group: gid });
    ok('ui home: the owner deletes the group → closed, ended end', endB['http'] === 200 && endB['group']?.status === 'closed' && endB['group'].ended === 'end', JSON.stringify(endB).slice(0, 300));
    const aEnd = await until(async () => { const g = await A.group(gid); return g?.status === 'closed' ? g : undefined; });
    ok('ui home: ended: alice\'s page says closed, ended end; sending → 409', aEnd?.ended === 'end' && (await A.call('POST', '/api/groups/send', { group: gid, text: 'x' }))['http'] === 409, JSON.stringify(await A.group(gid)).slice(0, 300));
    const dropA = await A.call('POST', '/api/groups/drop', { group: gid });
    ok('ui home: Delete chat of an ended group → gone', dropA['http'] === 200 && (await A.group(gid)) === undefined, errOf(dropA));

    // Leave: a second group, cy joins by an auto link and leaves.
    const mk2 = await A.call('POST', '/api/groups/create', { name: 'Book club' }), g2 = mk2['group'].gid as string;
    const l2 = await A.call('POST', '/api/groups/link', { group: g2, approve: 'auto' });
    await C.call('POST', '/api/groups/join', { code: l2['code'] });
    const cIn = await until(async () => { const g = await C.group(g2); return g?.status === 'member' ? g : undefined; });
    const lv = await C.call('POST', '/api/groups/leave', { group: g2 });
    const cOut = await C.group(g2);
    const aSees = await until(async () => { const g = await A.group(g2); return g?.members.length === 1 ? g : undefined; });
    ok('ui home: Leave → status left on cy\'s page; alice\'s members without cy', cIn !== undefined && lv['http'] === 200 && cOut?.status === 'left' && aSees !== undefined, JSON.stringify([lv, cOut?.status]).slice(0, 300));
    const sy = await A.call('POST', '/api/groups/sync', {}), syOne = await A.call('POST', '/api/groups/sync', { group: g2 });
    ok('ui home: sync (Check now) → the groups', sy['http'] === 200 && Array.isArray(sy['groups']) && syOne['http'] === 200 && syOne['groups'][0]?.gid === g2, JSON.stringify(sy).slice(0, 300));
    const unk = await A.call('POST', '/api/groups/kick', { group: 'f'.repeat(32), member: B.me }), unkH = await A.call('GET', `/api/groups/history?group=${'f'.repeat(32)}`);
    ok('ui home: a gid that is no group → 404 group_unknown (routes shared with groups of contacts)', unk['http'] === 404 && unkH['http'] === 404, `${errOf(unk)} ${errOf(unkH)}`);
  } finally {
    for (const p of pages) await p.close();
    await relay.close?.();
    rmSync(H, { recursive: true, force: true });
  }
}
if (import.meta.filename === process.argv[1]) { const { done } = await import('./test-helpers.ts'); await homeGroupsUi(); done(import.meta.filename); }
