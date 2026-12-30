// SPDX-License-Identifier: AGPL-3.0-only
// Home groups end to end, as people use them (UI-API.md "Home groups", apps/contact/GROUPS.md): pages (`sigelo-agent ui`, the
// apps/contact/page.mjs routes the phone app serves) and an agent's CLI on the in-process relay, every flow through the routes.
// lifecycle: pairing invite (one tap), a code with approval, roles, rename, picture, handover, kick and rejoin, leave and
//   rejoin, end; what each member's list and history say, every refusal a readable sentence; the members' names.
// epochs: a member offline (its page closed) across key renewals reads what it missed once back; a removed admin.
// paging: GET /api/groups/history limit and more, the order, no duplicates.
// compat: a member on the previous release's page (its tree from git, SIGELO_COMPAT_REF) with this build's pages and CLI agent:
//   files, photos, replies to files, mentions, reactions, edits both ways.
//   node test-groups-audit.ts [section…]   → ALL PASS test-groups-audit.ts (n ok)
import { request } from 'node:http';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { newRoot } from 'sigelo/dist/keys.js';
import { CLI, cliIn, hasRelay, NO_RELAY, ok, ROOT, startTestRelay, tmpHome } from './test-helpers.ts';

type J = Record<string, any>;
interface Page {
  call(method: string, path: string, body?: unknown): Promise<J>; me: string; name: string;
  group(gid: string): Promise<J | undefined>; hist(gid: string, q?: string): Promise<J>; msgs(gid: string): Promise<J[]>;
  sees(gid: string, mid: string, f?: (m: J) => boolean, ms?: number): Promise<J | undefined>; sync(gid?: string): Promise<J>; close(): Promise<void>;
}
const say = (x: unknown, n = 400): string => String(JSON.stringify(x) ?? x).slice(0, n);
const errOf = (r: J | undefined): string => `${r?.['http']} ${r?.['error']?.check}: ${r?.['error']?.message}`;
const until = async <T>(f: () => Promise<T | undefined | false | null>, ms = 30000): Promise<T | undefined> => {
  const e = Date.now() + ms;
  for (;;) { const v = await f(); if (v || Date.now() > e) return v || undefined; await new Promise((r) => setTimeout(r, 250)); }
};
// A refusal a person reads: a sentence (a capital or a quote first, a full stop or a colon's list), never a stack or a bare code.
const readable = (r: J | undefined): boolean => {
  const m = r?.['error']?.message;
  return typeof m === 'string' && m.length >= 12 && !/\n\s+at |Error:|undefined|\[object |TypeError|ReferenceError/.test(m) && /\s/.test(m);
};

function harness(H: string, endpoints: Record<string, { mqtt: string; http: string }>): { open(n: string, dir?: string, relay?: string): Promise<Page>; pair(A: Page, B: Page, aName: string, bName: string): Promise<boolean>; closeAll(): Promise<void> } {
  const http = (port: number, method: string, path: string, headers: Record<string, string>, body?: unknown): Promise<{ status: number; body: string }> => new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, method, path, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b }));
    });
    r.on('error', reject);
    r.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const pages: { close(): Promise<void> }[] = [];
  // A page of this tree (dir: apps/agent) or another's (the previous release's); made once, opened again on the same files.
  const open = async (n: string, dir = import.meta.dirname, relay = 'relay.test'): Promise<Page> => {
    const ui = await import(pathToFileURL(join(dir, 'sigelo-agent-ui.ts')).href) as typeof import('./sigelo-agent-ui.ts');
    const d = join(H, n), idf = join(d, 'me.local.json');
    if (!existsSync(idf)) {
      mkdirSync(join(d, 'agents'), { recursive: true, mode: 0o700 });
      spawnSync('node', [join(dir, 'cli.ts'), 'keeper', '--from-words', '--identity', idf], { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME: H }, input: newRoot(), encoding: 'utf8' });
    }
    const u = await ui.startUi({ identity: idf, agents: join(d, 'agents'), carrier: { relay, shortRelay: 'relay.test', registry: false, endpoints } });
    pages.push(u);
    const call = async (method: string, path: string, body?: unknown): Promise<J> => {
      const r = await http(u.port, method, path, method === 'GET' ? { 'X-Sigelo-Token': u.token } : { 'X-Sigelo-Token': u.token, Origin: `http://127.0.0.1:${u.port}`, 'Content-Type': 'application/json' }, body ?? (method === 'GET' ? undefined : {}));
      try { return { ...(JSON.parse(r.body) as object), http: r.status }; } catch { return { http: r.status, raw: r.body.slice(0, 300) }; }
    };
    const me = (await call('GET', '/api/me'))['original'] as string;
    const group = async (gid: string): Promise<J | undefined> => ((await call('GET', '/api/groups'))['groups'] as J[] ?? []).find((g) => g.gid === gid);
    const hist = async (gid: string, q = ''): Promise<J> => call('GET', `/api/groups/history?group=${gid}${q}`);
    const msgs = async (gid: string): Promise<J[]> => ((await hist(gid, '&peek=1'))['messages'] as J[]) ?? [];
    const sees = (gid: string, mid: string, f: (m: J) => boolean = () => true, ms = 30000) => until(async () => { const m = (await msgs(gid)).find((x) => x['mid'] === mid); return m && f(m) ? m : undefined; }, ms);
    const sync = (gid?: string) => call('POST', '/api/groups/sync', gid ? { group: gid } : {});
    return { call, me, group, hist, msgs, sees, sync, close: () => { pages.splice(pages.indexOf(u), 1); return u.close(); }, name: n };
  };
  // Two pages paired by short code (as the app's Connect does).
  const pair = async (A: Page, B: Page, aName: string, bName: string): Promise<boolean> => {
    const inv = await A.call('POST', '/api/invite', { name: bName });
    const acc = await B.call('POST', '/api/accept', { code: inv['short'], name: aName, tier: 'friend' });
    return acc['status'] === 'connected' && Boolean(await until(async () => ((await A.call('GET', '/api/state'))['groups']?.contacts as J[] ?? []).some((c) => c.did === B.me)));
  };
  const closeAll = async () => { for (const p of pages.splice(0)) await p.close(); };
  return { open, pair, closeAll };
}

// ================================================================ lifecycle
async function lifecycle(H: string, endpoints: Record<string, { mqtt: string; http: string }>): Promise<void> {
  const h = harness(H, endpoints);
  try {
    const A = await h.open('ana'), B = await h.open('ben'), C = await h.open('cyd');
    // Names: the profile's name is the one a group shows to members who are not contacts.
    for (const [P, n] of [[A, 'Ana'], [B, 'Ben'], [C, 'Cyd']] as [Page, string][]) await P.call('PUT', '/api/profile', { name: n });
    ok('audit lifecycle: ana and ben pair', await h.pair(A, B, 'Ana', 'Ben'));
    // Create with a contact picked: ben gets an invitation over the pairing, joins with one tap.
    const NAME = 'Crew 🚀 München';
    const cr = await A.call('POST', '/api/groups/create', { name: NAME, members: [B.me] });
    const gid = cr['group']?.gid as string;
    ok('audit lifecycle: create with a contact → owner, the invitation sent', cr['http'] === 200 && cr['group']?.role === 'owner' && ['sent', 'queued'].includes(cr['copies']?.[0]?.status), say(cr['copies']));
    const bInv = await until(async () => { const g = await B.group(gid); return g?.status === 'invited' ? g : undefined; });
    ok('audit lifecycle: ben\'s list: invited, by Ana (his contact\'s name)', bInv?.invited?.name === 'Ana', say(bInv));
    const bj = await B.call('POST', '/api/groups/join', { group: gid });
    const bIn = await until(async () => { await A.sync(gid); await B.sync(gid); const g = await B.group(gid); return g?.status === 'member' ? g : undefined; }, 60000);
    ok('audit lifecycle: one tap joins (invited over a pairing): ben a member', bj['http'] === 200 && bIn !== undefined, `${say(bj)} ${say(await B.group(gid))}`);
    // A code with approval: cyd (not a contact) asks, ana approves.
    const ln = await A.call('POST', '/api/groups/link', { group: gid, approve: 'admin' });
    ok('audit lifecycle: a link: a GRP code, its link, four words', /^GRP-/.test(ln['code']) && typeof ln['link'] === 'string' && ln['link'].endsWith(ln['code']) && /^\S+ \S+ \S+ \S+$/.test(ln['words'] ?? ''), say(ln));
    const pv = await C.call('POST', '/api/groups/preview', { code: ln['link'] });
    ok('audit lifecycle: preview of the link: the group\'s name, the owner\'s words', pv['http'] === 200 && JSON.stringify(pv).includes(NAME) && JSON.stringify(pv).includes(ln['words']), say(pv));
    const cj = await C.call('POST', '/api/groups/join', { code: ln['code'] });
    ok('audit lifecycle: cyd asks with the code → joining, admin approval', cj['http'] === 200 && cj['group']?.status === 'joining' && cj['approve'] === 'admin', say(cj));
    const rq = await until(async () => { await A.sync(gid); const r = await A.call('GET', `/api/groups/requests?group=${gid}`); return r['requests']?.length ? r['requests'] : undefined; }, 60000);
    ok('audit lifecycle: ana sees cyd\'s request, by the name cyd gave (Cyd)', rq?.[0]?.name === 'Cyd', say(rq));
    const ap = await A.call('POST', '/api/groups/approve', { group: gid, id: rq?.[0]?.id });
    const cIn = await until(async () => { await C.sync(gid); return (await C.group(gid))?.status === 'member'; }, 60000);
    ok('audit lifecycle: approve → cyd a member', ap['http'] === 200 && cIn === true, `${say(ap)} ${say(await C.group(gid))}`);
    // Names everyone sees: never a role word in place of a name.
    await B.sync(gid);
    const names = async (P: Page) => ((await P.group(gid))?.members as J[] ?? []).map((m) => m.name).sort().join(',');
    const cNames = await until(async () => { await C.sync(gid); const n = await names(C); return n === 'Ana,Ben,Cyd' ? n : undefined; });
    ok('audit lifecycle: cyd (no contact of anyone) sees the members by their names: Ana, Ben, Cyd', cNames !== undefined, await names(C));
    // A rename of the profile reaches the group at the next sync (a page that joined before it had a name was "member").
    await C.call('PUT', '/api/profile', { name: 'Cyd R' }); await C.sync(gid);
    const aNames = await until(async () => { await A.sync(gid); const n = await names(A); return n.includes('Cyd R') ? n : undefined; }, 60000);
    ok('audit lifecycle: cyd renames her profile: ana\'s list names her Cyd R', aNames !== undefined, await names(A));
    await C.call('PUT', '/api/profile', { name: 'Cyd' }); await C.sync(gid);
    ok('audit lifecycle: ana\'s list row: the name with its emoji, 3 members, owner', (await A.group(gid))?.name === NAME && (await A.group(gid))?.members.length === 3 && (await A.group(gid))?.role === 'owner', say(await A.group(gid)));
    // Messages and a mention by name.
    const s1 = await C.call('POST', '/api/groups/send', { group: gid, text: 'hi @Ana' });
    const aS1 = await A.sees(gid, s1['mid']);
    ok('audit lifecycle: cyd writes "@Ana": ana reads it, mentioned', aS1?.['mentioned'] === true && aS1['name'] === 'Cyd', say(aS1));
    // Roles.
    const r1 = await A.call('POST', '/api/groups/role', { group: gid, member: B.me, role: 'admin' }), r2 = await A.call('POST', '/api/groups/role', { group: gid, member: C.me, role: 'moderator' });
    const roles = await until(async () => { await B.sync(gid); await C.sync(gid); const b = await B.group(gid), c = await C.group(gid); return b?.role === 'admin' && c?.role === 'moderator' ? [b.role, c.role] : undefined; }, 60000);
    ok('audit lifecycle: ben admin, cyd moderator: each page says its role', r1['http'] === 200 && r2['http'] === 200 && roles !== undefined, `${errOf(r1)} ${errOf(r2)} ${(await B.group(gid))?.role} ${(await C.group(gid))?.role}`);
    // The moderator deletes the admin's message: refused, said in words.
    const s2 = await B.call('POST', '/api/groups/send', { group: gid, text: 'admin speaking' });
    await C.sees(gid, s2['mid']);
    const d1 = await C.call('POST', '/api/groups/delete', { group: gid, mid: s2['mid'] });
    ok('audit lifecycle: a moderator deletes an admin\'s message → 409, a sentence', d1['http'] === 409 && readable(d1), errOf(d1));
    // Rename and picture by the admin.
    const rn = await B.call('POST', '/api/groups/rename', { group: gid, name: 'Crew two' });
    const cRn = await until(async () => { await C.sync(gid); return (await C.group(gid))?.name === 'Crew two'; });
    ok('audit lifecycle: the admin renames: cyd\'s list says the new name', rn['http'] === 200 && cRn === true, `${errOf(rn)} ${(await C.group(gid))?.name}`);
    const rnM = await C.call('POST', '/api/groups/rename', { group: gid, name: 'Mine' });
    ok('audit lifecycle: a moderator renames → 409, a sentence', rnM['http'] === 409 && readable(rnM), errOf(rnM));
    const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(200, 7), Buffer.from([0xff, 0xd9])]).toString('base64');
    const av = await B.call('POST', '/api/groups/avatar', { group: gid, type: 'image/jpeg', data: JPEG, w: 64, h: 64 });
    const cAv = await until(async () => { await C.sync(gid); return (await C.group(gid))?.picture; });
    ok('audit lifecycle: the admin sets the picture: cyd\'s list has it', av['http'] === 200 && typeof cAv === 'string', `${errOf(av)} ${cAv}`);
    // Handover: ben owner, ana admin.
    const ho = await A.call('POST', '/api/groups/handover', { group: gid, member: B.me });
    const bOwn = await until(async () => { await B.sync(gid); return (await B.group(gid))?.role === 'owner'; }, 60000);
    ok('audit lifecycle: handover → ben owner, ana admin', ho['http'] === 200 && bOwn === true && (await A.group(gid))?.role === 'admin', `${errOf(ho)} ${(await B.group(gid))?.role} ${(await A.group(gid))?.role}`);
    // Kick cyd; cyd's page says removed and sending is refused in words; ben's sync renews the key.
    const k1 = await B.call('POST', '/api/groups/kick', { group: gid, member: C.me });
    const cOut = await until(async () => { await C.sync(gid).catch(() => ({})); const g = await C.group(gid); return g?.status === 'removed' ? g : undefined; }, 60000);
    ok('audit lifecycle: kicked: cyd\'s page says removed, not banned', k1['http'] === 200 && cOut?.banned === false, `${errOf(k1)} ${say(await C.group(gid))}`);
    const cSend = await C.call('POST', '/api/groups/send', { group: gid, text: 'still here?' });
    ok('audit lifecycle: a removed member sends → refused, a sentence', cSend['http'] >= 400 && readable(cSend), errOf(cSend));
    const after = await B.call('POST', '/api/groups/send', { group: gid, text: 'after the kick' });
    const aAfter = await A.sees(gid, after['mid'], () => true, 60000);
    ok('audit lifecycle: after the kick ana reads ben (the new key)', aAfter !== undefined, say(await A.msgs(gid)));
    await C.sync(gid).catch(() => ({}));
    ok('audit lifecycle: cyd never reads what came after the kick', !(await C.msgs(gid)).some((m) => m['mid'] === after['mid']));
    // Rejoin by a fresh auto link (a kick is no ban).
    const ln2 = await B.call('POST', '/api/groups/link', { group: gid, approve: 'auto' });
    const rj = await C.call('POST', '/api/groups/join', { code: ln2['code'] });
    const cBack = await until(async () => { await B.sync(gid); await C.sync(gid).catch(() => ({})); return (await C.group(gid))?.status === 'member'; }, 90000);
    ok('audit lifecycle: kicked, then a new link: cyd is back in', rj['http'] === 200 && cBack === true, `${say(rj)} ${say(await C.group(gid))}`);
    const back = await B.call('POST', '/api/groups/send', { group: gid, text: 'welcome back' });
    ok('audit lifecycle: back in, cyd reads the next message', (await C.sees(gid, back['mid'], () => true, 60000)) !== undefined);
    // Ban: a kick with bar; the link refuses cyd; unbar lets cyd in again.
    const k2 = await B.call('POST', '/api/groups/kick', { group: gid, member: C.me, bar: true });
    const cBan = await until(async () => { await C.sync(gid).catch(() => ({})); const g = await C.group(gid); return g?.status === 'removed' ? g : undefined; }, 60000);
    ok('audit lifecycle: banned: cyd\'s page says removed, banned', k2['http'] === 200 && cBan?.banned === true, say(cBan));
    const banned = (await B.group(gid))?.barred as J[];
    ok('audit lifecycle: ben\'s Banned list names cyd (Cyd)', banned?.[0]?.name === 'Cyd', say(banned));
    // Leave and rejoin: ana leaves, takes a link, is back.
    const lv = await A.call('POST', '/api/groups/leave', { group: gid });
    const aOut = await A.group(gid);
    const bSeesLeft = await until(async () => { await B.sync(gid); return (await B.group(gid))?.members.length === 1; }, 60000);
    ok('audit lifecycle: ana leaves: her page says left; ben\'s list without her', lv['http'] === 200 && aOut?.status === 'left' && bSeesLeft === true, `${say(lv)} ${say(aOut)}`);
    const ln3 = await B.call('POST', '/api/groups/link', { group: gid, approve: 'auto' });
    const aj = await A.call('POST', '/api/groups/join', { code: ln3['code'] });
    const aBack = await until(async () => { await B.sync(gid); await A.sync(gid).catch(() => ({})); return (await A.group(gid))?.status === 'member'; }, 90000);
    ok('audit lifecycle: left, then a link: ana is back, a member', aj['http'] === 200 && aBack === true, `${say(aj)} ${say(await A.group(gid))}`);
    // End: the owner ends it; every member's page says so; a send is refused in words.
    const en = await B.call('POST', '/api/groups/end', { group: gid });
    const aEnd = await until(async () => { await A.sync(gid).catch(() => ({})); const g = await A.group(gid); return g?.ended ? g : undefined; }, 60000);
    const aSend = await A.call('POST', '/api/groups/send', { group: gid, text: 'hello?' });
    ok('audit lifecycle: ended: ana\'s page says ended; a send → refused, a sentence', en['http'] === 200 && aEnd !== undefined && aSend['http'] >= 400 && readable(aSend), `${errOf(en)} ${say(aEnd)} ${errOf(aSend)}`);
    // A link of the ended group, tried by someone new: refused in words before anything is asked.
    const E = await h.open('eda');
    const ej = await E.call('POST', '/api/groups/join', { code: ln3['code'] });
    ok('audit lifecycle: a link of an ended group → refused, a sentence; nothing filed', ej['http'] >= 400 && readable(ej) && (await E.group(gid)) === undefined, `${errOf(ej)} ${say(await E.group(gid))}`);
  } finally { await h.closeAll(); }
}

// ================================================================ epochs
// A member offline across key renewals (its page closed): a kick (epoch 2), an agent made admin... here a person made admin
// (epoch 3); messages in each; the page opened again on its files reads every one, in order, and writes under the new key.
// Then an admin removed: a full renewal; the removed admin reads nothing after it, cannot post, the others go on.
async function epochs(H: string, endpoints: Record<string, { mqtt: string; http: string }>): Promise<void> {
  const h = harness(H, endpoints);
  try {
    const A = await h.open('ana'), B = await h.open('ben'), C = await h.open('cyd');
    let D = await h.open('dee');
    for (const [P, n] of [[A, 'Ana'], [B, 'Ben'], [C, 'Cyd'], [D, 'Dee']] as [Page, string][]) await P.call('PUT', '/api/profile', { name: n });
    const gid = (await A.call('POST', '/api/groups/create', { name: 'Keys' }))['group'].gid as string;
    const ln = await A.call('POST', '/api/groups/link', { group: gid, approve: 'auto' });
    for (const P of [B, C, D]) await P.call('POST', '/api/groups/join', { code: ln['code'] });
    const allIn = await until(async () => { await A.sync(gid); for (const P of [B, C, D]) await P.sync(gid); return (await Promise.all([B, C, D].map((P) => P.group(gid)))).every((g) => g?.status === 'member'); }, 120000);
    ok('audit epochs: ben, cyd and dee join by an auto link', allIn === true, say(await Promise.all([B, C, D].map(async (P) => { const g = await P.group(gid); return [g?.status, g?.joining]; }))) + say((await A.group(gid))?.members.map((m: J) => m.name)) + say(await A.call('GET', `/api/groups/requests?group=${gid}`)) + say((JSON.parse((await import('node:fs')).readFileSync(join(H, 'ana', 'me.local.groups2.json'), 'utf8')) as J)['groups']?.[gid]?.dropped));
    const m0 = await A.call('POST', '/api/groups/send', { group: gid, text: 'm0 before' });
    await D.sees(gid, m0['mid']);
    const dEpoch0 = (await D.call('GET', '/api/groups'))['groups']?.find((g: J) => g.gid === gid)?.ver;
    await D.close();
    const m1 = await A.call('POST', '/api/groups/send', { group: gid, text: 'm1 while dee is away' });
    const k = await A.call('POST', '/api/groups/kick', { group: gid, member: C.me });
    const m2 = await A.call('POST', '/api/groups/send', { group: gid, text: 'm2 after the kick (epoch 2)' });
    const m3 = await B.call('POST', '/api/groups/send', { group: gid, text: 'm3 ben under epoch 2' });
    ok('audit epochs: a kick, then posts under the new key', k['http'] === 200 && m2['http'] === 200 && m3['http'] === 200, `${errOf(k)} ${errOf(m2)} ${errOf(m3)}`);
    await new Promise((r) => setTimeout(r, 11000));   // the relay's gap between two renewals (10 s)
    const r1 = await A.call('POST', '/api/groups/role', { group: gid, member: B.me, role: 'admin' });
    const m4 = await A.call('POST', '/api/groups/send', { group: gid, text: 'm4 after ben became admin' });
    ok('audit epochs: ben made admin (a renewal), then a post', r1['http'] === 200 && m4['http'] === 200, `${errOf(r1)} ${errOf(m4)} ${say(r1['renewal'])}`);
    D = await h.open('dee');
    const want = [m0, m1, m2, m3, m4].map((m) => m['mid'] as string);
    const got = await until(async () => { await D.sync(gid).catch(() => ({})); const ms = (await D.msgs(gid)).map((m) => m['mid']); return want.every((x) => ms.includes(x)) ? ms : undefined; }, 90000);
    const dms = await D.msgs(gid), dG = await D.group(gid);
    ok('audit epochs: dee back (the page opened again): every message she missed across two renewals, in order, once each',
      got !== undefined && JSON.stringify(dms.map((m) => m['mid']).filter((x) => want.includes(x))) === JSON.stringify(want) && new Set(dms.map((m) => m['mid'])).size === dms.length,
      `${say(dms.map((m) => m['text']), 600)} ${say(dG?.status)} ver ${dEpoch0} → ${dG?.ver}`);
    const m5 = await D.call('POST', '/api/groups/send', { group: gid, text: 'm5 dee under the newest key' });
    ok('audit epochs: dee writes under the newest key; ana reads it', m5['http'] === 200 && (await A.sees(gid, m5['mid'], () => true, 60000)) !== undefined, errOf(m5));
    await C.sync(gid).catch(() => ({}));
    const cms = (await C.msgs(gid)).map((m) => m['mid']);
    ok('audit epochs: cyd (kicked) read up to the kick, nothing after', cms.includes(m1['mid']) && !cms.includes(m2['mid']) && !cms.includes(m4['mid']), say(cms));
    // An admin removed: a full renewal; ben reads nothing after it; his post is refused; ana and dee go on.
    await new Promise((r) => setTimeout(r, 11000));
    const kb = await A.call('POST', '/api/groups/kick', { group: gid, member: B.me });
    const m6 = await A.call('POST', '/api/groups/send', { group: gid, text: 'm6 after the admin went' });
    const bOut = await until(async () => { await B.sync(gid).catch(() => ({})); return (await B.group(gid))?.status === 'removed'; }, 60000);
    const bSend = await B.call('POST', '/api/groups/send', { group: gid, text: 'I am still admin?' });
    ok('audit epochs: an admin removed: his page says removed; his post refused in words', kb['http'] === 200 && bOut === true && bSend['http'] >= 400 && readable(bSend), `${errOf(kb)} ${say(await B.group(gid))} ${errOf(bSend)}`);
    ok('audit epochs: the removed admin never reads what came after', !(await B.msgs(gid)).some((m) => m['mid'] === m6['mid']));
    const dm6 = await D.sees(gid, m6['mid'], () => true, 60000);
    const m7 = await D.call('POST', '/api/groups/send', { group: gid, text: 'm7 dee after' });
    ok('audit epochs: dee reads ana after the admin went, and writes', dm6 !== undefined && m7['http'] === 200 && (await A.sees(gid, m7['mid'], () => true, 60000)) !== undefined, errOf(m7));
  } finally { await h.closeAll(); }
}

// ================================================================ compat
// A member on the previous release (its apps/agent and apps/contact from git: SIGELO_COMPAT_REF, else the tag v0.1.28, else
// the private history's release commit) beside this build's pages and an agent on this build's CLI, all at this relay.
// Invited over a pairing (one tap), then both ways: a small file, a photo, a voice message, a reply to a file, a mention, a
// reaction, an edit; the agent's `group send --file` (the 61-byte test file of the report).
async function compat(H: string, endpoints: Record<string, { mqtt: string; http: string }>): Promise<void> {
  const refs = [process.env['SIGELO_COMPAT_REF'], 'v0.1.28', 'cd7cf107'].filter(Boolean) as string[], OLD = join(H, 'previous');
  let ref: string | null = null;
  for (const r of refs) {
    try {
      mkdirSync(OLD, { recursive: true });
      const tar = execFileSync('git', ['-C', ROOT, 'archive', r, 'apps/agent', 'apps/contact', 'package.json'], { stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 });
      execFileSync('tar', ['-x', '-C', OLD], { input: tar });
      ref = r; break;
    } catch { /* the next */ }
  }
  if (ref === null) { console.log(`SKIP groups audit compat: none of ${refs.join(', ')} in this checkout`); return; }
  for (const d of ['node_modules', 'apps/agent/node_modules', 'apps/contact/node_modules']) if (existsSync(join(ROOT, d)) && !existsSync(join(OLD, d))) symlinkSync(join(ROOT, d), join(OLD, d));
  const h = harness(H, endpoints);
  try {
    const A = await h.open('ana'), E = await h.open('eve', join(OLD, 'apps', 'agent'));
    await A.call('PUT', '/api/profile', { name: 'Ana' }); await E.call('PUT', '/api/profile', { name: 'Eve' });
    ok(`audit compat (${ref}): ana (this build) and eve (the previous release) pair`, await h.pair(A, E, 'Ana', 'Eve'));
    const gid = (await A.call('POST', '/api/groups/create', { name: 'Mixed', members: [E.me] }))['group']?.gid as string;
    const inv = await until(async () => (await E.group(gid))?.status === 'invited');
    const ej = await E.call('POST', '/api/groups/join', { group: gid });
    const eIn = await until(async () => { await A.sync(gid); await E.sync(gid); return (await E.group(gid))?.status === 'member'; }, 90000);
    ok('audit compat: the previous release takes this build\'s invitation over the pairing, one tap: a member', inv === true && ej['http'] === 200 && eIn === true, `${say(ej)} ${say(await E.group(gid))}`);
    const up = async (P: Page, name: string, type: string, bytes: Buffer, text?: string) => P.call('POST', '/api/groups/file', { group: gid, upload: Buffer.from(name.padEnd(8, '_')).toString('hex').slice(0, 16).padEnd(16, '0'), name, type, size: bytes.length, offset: 0, data: bytes.toString('base64'), keep_metadata: true, ...(text && { text }) });
    const TINY = Buffer.from('sigelo test file: sixty-one bytes of plain text, nothing else\n').subarray(0, 61);
    const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]), Buffer.alloc(300, 9), Buffer.from([0xff, 0xd9])]);
    const fileSeen = async (P: Page, mid: string, bytes: Buffer, type: string) => {
      const m = await P.sees(gid, mid, (x) => Boolean(x['file']), 60000);
      const f = m ? await P.call('GET', `/api/groups/file?group=${gid}&mid=${mid}`) : null;
      return Boolean(m && m['file'].type === type && m['file'].size === bytes.length && f?.['http'] === 200 && Buffer.from(f['data'], 'base64').equals(bytes));
    };
    // This build → the previous release.
    const f1 = await up(A, 'sigelo-test.txt', 'text/plain', TINY, 'Test file'), f2 = await up(A, 'photo.jpg', 'image/jpeg', JPEG);
    ok('audit compat: this build\'s file and photo → the previous release: file messages, the bytes whole', f1['http'] === 200 && f2['http'] === 200 && await fileSeen(E, f1['mid'], TINY, 'text/plain') && await fileSeen(E, f2['mid'], JPEG, 'image/jpeg'),
      `${errOf(f1)} ${say(f2)} ${say((await E.msgs(gid)).slice(-1)[0]?.['file'])} ${say((await E.call('GET', `/api/groups/file?group=${gid}&mid=${f2['mid']}`))['size'])}`);
    // The previous release → this build.
    const f3 = await up(E, 'old.txt', 'text/plain', TINY, 'from the old app'), f4 = await up(E, 'old.jpg', 'image/jpeg', JPEG);
    ok('audit compat: the previous release\'s file and photo → this build: file messages, the bytes whole', f3['http'] === 200 && await fileSeen(A, f3['mid'], TINY, 'text/plain') && await fileSeen(A, f4['mid'], JPEG, 'image/jpeg'),
      `${errOf(f3)} ${say((await A.msgs(gid)).slice(-2))}`);
    // Replies to files, mentions, both ways.
    const r1 = await A.call('POST', '/api/groups/send', { group: gid, text: 'nice one @Eve', re: f3['mid'] }), r2 = await E.call('POST', '/api/groups/send', { group: gid, text: 'thanks @Ana', re: f1['mid'] });
    const eR = await E.sees(gid, r1['mid']), aR = await A.sees(gid, r2['mid']);
    ok('audit compat: a reply to a file, with a mention, both ways: its re and the mention arrive', eR?.['re'] === f3['mid'] && eR?.['mentioned'] === true && aR?.['re'] === f1['mid'] && aR?.['mentioned'] === true, `${say(eR)} ${say(aR)}`);
    // Reactions and edits both ways.
    await A.call('POST', '/api/groups/react', { group: gid, mid: r2['mid'], emoji: '👍' }); await E.call('POST', '/api/groups/react', { group: gid, mid: r1['mid'], emoji: '❤️' });
    await A.call('POST', '/api/groups/edit', { group: gid, mid: r1['mid'], text: 'nice one, edited' }); await E.call('POST', '/api/groups/edit', { group: gid, mid: r2['mid'], text: 'thanks, edited' });
    const eE = await E.sees(gid, r1['mid'], (m) => m['edited'] === true && m['reactions']?.length === 1), aE = await A.sees(gid, r2['mid'], (m) => m['edited'] === true && m['reactions']?.length === 1);
    ok('audit compat: reactions and edits both ways', eE?.['text'] === 'nice one, edited' && aE?.['text'] === 'thanks, edited', `${say(eE)} ${say(aE)}`);
    // The agent on this build's CLI: joins by a code, posts the 61-byte file; the previous release and this build read a file message.
    const env = { PATH: process.env['PATH'] ?? '', SIGELO_KEY_PROVIDER: 'file', HOME: H, SIGELO_IDENTITY: join(H, 'bot.local.json'), SIGELO_RELAY: 'relay.test', SIGELO_SHORT_RELAY: 'relay.test', SIGELO_RELAY_REGISTRY: 'off', SIGELO_RELAY_ENDPOINTS: JSON.stringify(endpoints) };
    const B = cliIn(env, H);
    await B('init', '--no-recovery');
    const ln = await A.call('POST', '/api/groups/link', { group: gid, approve: 'auto' });
    await B('group', 'join', ln['code'], '--name', 'bot');
    const bIn = await until(async () => { await A.sync(gid); return (await B('group', 'sync', gid)).stdout.includes('"member"'); }, 90000);
    writeFileSync(join(H, 'sigelo-test.txt'), TINY);
    const bs = await B('group', 'send', gid, '--file', join(H, 'sigelo-test.txt'), '--caption', 'Test file from the hosted agent: ignore.');
    const bmid = (JSON.parse(bs.stdout || '{}') as J)['mid'] as string;
    ok('audit compat: this build\'s agent posts the 61-byte file (group send --file): a file message on the previous release and on this build',
      bIn === true && bs.status === 0 && await fileSeen(E, bmid, TINY, 'text/plain') && await fileSeen(A, bmid, TINY, 'text/plain') && (await E.sees(gid, bmid))?.['text'] === 'Test file from the hosted agent: ignore.', `${bs.status} ${bs.stderr.slice(-300)}`);
    // The agent reads the old member's file (one posted after it joined: the history before is asked of an admin).
    const f5 = await up(E, 'later.txt', 'text/plain', TINY, 'for the bot');
    await until(async () => (JSON.parse((await B('group', 'sync', gid)).stdout || '{}') as J) && (await B('group', 'show', gid)).stdout.includes(f5['mid']), 60000);
    const shown = JSON.parse((await B('group', 'show', gid)).stdout || '{}') as J;
    const of = (shown['messages'] as J[] ?? []).find((m) => m['mid'] === f5['mid']);
    ok('audit compat: the agent\'s group show lists the previous release\'s file post as a file', of?.['file']?.name === 'later.txt' && of['file'].size === 61, say(shown, 1500));
  } finally { await h.closeAll(); }
}

// ================================================================ messaging
// History paging (limit, more, order, no duplicates), unread per member (reading only), deletes and pins by role, and every
// refusal a person can meet in a group's screens: an HTTP error with a sentence, never a stack, a code alone or "undefined".
async function messaging(H: string, endpoints: Record<string, { mqtt: string; http: string }>): Promise<void> {
  const h = harness(H, endpoints);
  try {
    const A = await h.open('ana'), B = await h.open('ben'), C = await h.open('cyd');
    for (const [P, n] of [[A, 'Ana'], [B, 'Ben'], [C, 'Cyd']] as [Page, string][]) await P.call('PUT', '/api/profile', { name: n });
    const gid = (await A.call('POST', '/api/groups/create', { name: 'Talk' }))['group'].gid as string;
    const ln = await A.call('POST', '/api/groups/link', { group: gid, approve: 'auto' });
    for (const P of [B, C]) await P.call('POST', '/api/groups/join', { code: ln['code'] });
    const allIn = await until(async () => { await A.sync(gid); for (const P of [B, C]) await P.sync(gid); return (await Promise.all([B, C].map((P) => P.group(gid)))).every((g) => g?.status === 'member'); }, 120000);
    ok('audit messaging: ben and cyd in', allIn === true);
    const N = 25, sent: string[] = [];
    for (let i = 0; i < N; i++) sent.push((await A.call('POST', '/api/groups/send', { group: gid, text: `line ${i}` }))['mid']);
    await B.sees(gid, sent.at(-1)!, () => true, 60000); await C.sees(gid, sent.at(-1)!, () => true, 60000);
    const bU = (await B.group(gid))?.unread, cU = (await C.group(gid))?.unread;
    ok(`audit messaging: ${N} posts: each member's list counts them unread`, bU === N && cU === N, `${bU} ${cU}`);
    const h10 = await B.hist(gid, '&limit=10&peek=1'), hAll = await B.hist(gid, '&peek=1');
    const mids = (x: J) => (x['messages'] as J[]).map((m) => m['mid'] as string), tail = mids(hAll).filter((m) => sent.includes(m));
    ok('audit messaging: limit 10 → the newest 10, oldest first, more: true; no limit → all, in the order sent, once each, more: false',
      JSON.stringify(mids(h10)) === JSON.stringify(mids(hAll).slice(-10)) && h10['more'] === true && hAll['more'] === false && JSON.stringify(tail) === JSON.stringify(sent) && new Set(mids(hAll)).size === mids(hAll).length,
      `${mids(h10).length} ${h10['more']} ${hAll['more']} ${tail.length}`);
    const peekU = (await B.group(gid))?.unread;
    const read = await B.hist(gid);
    const bU2 = (await B.group(gid))?.unread, cU2 = (await C.group(gid))?.unread, cFrom = (await C.hist(gid, '&peek=1'))['unread_from'];
    ok('audit messaging: peek keeps unread; ben reads → his 0, cyd\'s still all, her first unread the first post', peekU === N && read['http'] === 200 && bU2 === 0 && cU2 === N && cFrom === sent[0], `${peekU} ${bU2} ${cU2} ${cFrom} ${sent[0]}`);
    // Deletes and pins by role.
    await A.call('POST', '/api/groups/role', { group: gid, member: C.me, role: 'moderator' });
    await until(async () => { await C.sync(gid); return (await C.group(gid))?.role === 'moderator'; }, 60000);
    const bm = await B.call('POST', '/api/groups/send', { group: gid, text: 'ben says' });
    await C.sees(gid, bm['mid']);
    const dOwn = await B.call('POST', '/api/groups/delete', { group: gid, mid: bm['mid'] });
    const bm2 = await B.call('POST', '/api/groups/send', { group: gid, text: 'ben again' });
    await C.sees(gid, bm2['mid']);
    const dMod = await C.call('POST', '/api/groups/delete', { group: gid, mid: bm2['mid'] });
    const dOwner = await C.call('POST', '/api/groups/delete', { group: gid, mid: sent[0] });
    const pin = await C.call('POST', '/api/groups/pin', { group: gid, mid: sent[1] });
    const aDel = await A.sees(gid, bm2['mid'], (m) => m['deleted'] === true);
    ok('audit messaging: own delete; a moderator deletes a member\'s (by her name) and pins; the owner\'s message is not hers to delete (a sentence)',
      dOwn['http'] === 200 && dMod['http'] === 200 && aDel?.['deleted_by'] && pin['http'] === 200 && dOwner['http'] === 409 && readable(dOwner), `${errOf(dOwn)} ${errOf(dMod)} ${errOf(pin)} ${errOf(dOwner)} ${say(aDel)}`);
    // Group info, Contact requests (admins: all, admins, off): POST /api/groups/set {key: requests}; members' lists follow.
    const rqS = await A.call('POST', '/api/groups/set', { group: gid, key: 'requests', value: 'admins' });
    const bRq = await until(async () => { await B.sync(gid); return (await B.group(gid))?.settings?.requests === 'admins'; }, 60000);
    ok('audit messaging: Contact requests set to Admins only (POST /api/groups/set {key: requests}) → a member\'s list says so', rqS['http'] === 200 && bRq === true, errOf(rqS));
    // Refusals, each one a person can meet.
    const nogid = 'f'.repeat(32), other = 'did:sigelo:z' + '1'.repeat(44);
    const tries: [string, Page, string, string, unknown][] = [
      ['an empty message', B, 'POST', '/api/groups/send', { group: gid, text: '  ' }],
      ['a group that is none', B, 'POST', '/api/groups/send', { group: nogid, text: 'hi' }],
      ['a reaction that is no emoji', B, 'POST', '/api/groups/react', { group: gid, mid: sent[2], emoji: 'nope' }],
      ['an edit of another\'s message', B, 'POST', '/api/groups/edit', { group: gid, mid: sent[2], text: 'mine' }],
      ['a kick by a member', B, 'POST', '/api/groups/kick', { group: gid, member: C.me }],
      ['a role by a member', B, 'POST', '/api/groups/role', { group: gid, member: C.me, role: 'admin' }],
      ['a role that is none', A, 'POST', '/api/groups/role', { group: gid, member: C.me, role: 'boss' }],
      ['a link by a member', B, 'POST', '/api/groups/link', { group: gid, approve: 'auto' }],
      ['a request id that is none', A, 'POST', '/api/groups/approve', { group: gid, id: '999' }],
      ['a code that is none', B, 'POST', '/api/groups/join', { code: 'GRP-ZZZZ-ZZZZ' }],
      ['a code of nonsense', B, 'POST', '/api/groups/join', { code: 'hello there' }],
      ['a file over 8 MiB', B, 'POST', '/api/groups/file', { group: gid, upload: '0'.repeat(16), name: 'big.bin', size: 9 * 2 ** 20, offset: 0, data: 'AAAA' }],
      ['a picture not JPEG or WebP', A, 'POST', '/api/groups/avatar', { group: gid, type: 'image/png', data: 'AAAA', w: 1, h: 1 }],
      ['a name too long', A, 'POST', '/api/groups/rename', { group: gid, name: 'x'.repeat(41) }],
      ['a name with a line break', A, 'POST', '/api/groups/rename', { group: gid, name: 'a\nb' }],
      ['an empty name', A, 'POST', '/api/groups/rename', { group: gid, name: '' }],
      ['a setting that is none', A, 'POST', '/api/groups/set', { group: gid, key: 'colour', value: 'red' }],
      ['a brake out of range', A, 'POST', '/api/groups/brake', { group: gid, brake: 0 }],
      ['a handover to one not in it', A, 'POST', '/api/groups/handover', { group: gid, member: other }],
      ['a kick of one not in it', A, 'POST', '/api/groups/kick', { group: gid, member: other }],
      ['the end by a moderator', C, 'POST', '/api/groups/end', { group: gid }],
      ['a poll of one answer', A, 'POST', '/api/groups/poll', { group: gid, question: 'Q?', options: ['one'] }],
      ['a vote in a message that is no poll', B, 'POST', '/api/groups/vote', { group: gid, mid: sent[3], choices: [0] }],
      ['a pin by a member', B, 'POST', '/api/groups/pin', { group: gid, mid: sent[3] }],
      ['the history of a group that is none', B, 'GET', `/api/groups/history?group=${nogid}`, undefined],
      ['a file of a message that has none', B, 'GET', `/api/groups/file?group=${gid}&mid=${sent[3]}`, undefined],
      ['events by a member', B, 'POST', '/api/groups/events', { group: gid }],
    ];
    const bad: string[] = [];
    for (const [what, P, m, path, body] of tries) {
      const r = await P.call(m, path, body);
      if (!(r['http'] >= 400) || !readable(r)) bad.push(`${what}: ${r['http']} ${say(r['error'] ?? r, 200)}`);
      if (process.env['AUDIT_SAY']) console.log(`  ${what}: ${r['http']} ${r['error']?.check}: ${r['error']?.message}`);
    }
    ok(`audit messaging: ${tries.length} refusals a person can meet, each an error with a sentence`, bad.length === 0, bad.join(' | '));
    // Leave twice: the second says so in words.
    await C.call('POST', '/api/groups/leave', { group: gid });
    const lv2 = await C.call('POST', '/api/groups/leave', { group: gid });
    ok('audit messaging: leaving a group left already → an error with a sentence', lv2['http'] >= 400 && readable(lv2), errOf(lv2));
  } finally { await h.closeAll(); }
}

// ================================================================ two relays
// A group at a home relay that is not a member's own: ben's page lives at relay2.test and joins ana's group at relay.test by
// its link; text, a reply, a file both ways; ben's own relay out of it.
async function tworelays(H: string, endpoints: Record<string, { mqtt: string; http: string }>): Promise<void> {
  const R2 = await startTestRelay(H, 'relay2.test'), both = { ...endpoints, ...R2.endpoints };
  const h = harness(H, both);
  try {
    const A = await h.open('ana'), B = await h.open('ben', import.meta.dirname, 'relay2.test');
    await A.call('PUT', '/api/profile', { name: 'Ana' }); await B.call('PUT', '/api/profile', { name: 'Ben' });
    const gid = (await A.call('POST', '/api/groups/create', { name: 'Far' }))['group'].gid as string;
    const ln = await A.call('POST', '/api/groups/link', { group: gid, approve: 'auto' });
    const j = await B.call('POST', '/api/groups/join', { code: ln['link'] });
    const bIn = await until(async () => { await A.sync(gid); await B.sync(gid); return (await B.group(gid))?.status === 'member'; }, 90000);
    const bg = await B.group(gid);
    ok('audit two relays: ben (own relay relay2.test) joins ana\'s group at relay.test by its link; his list names its home', j['http'] === 200 && bIn === true && bg?.home === 'relay.test' && bg.home_own === false, `${say(j)} ${say(bg)}`);
    const m1 = await B.call('POST', '/api/groups/send', { group: gid, text: 'from the other relay' });
    const aM1 = await A.sees(gid, m1['mid'], () => true, 60000);
    const m2 = await A.call('POST', '/api/groups/send', { group: gid, text: 'got it', re: m1['mid'] });
    const bM2 = await B.sees(gid, m2['mid'], () => true, 60000);
    ok('audit two relays: text and a reply both ways', aM1?.['name'] === 'Ben' && bM2?.['re'] === m1['mid'], `${say(aM1)} ${say(bM2)}`);
    const bytes = Buffer.from('a file across relays\n');
    const f = await B.call('POST', '/api/groups/file', { group: gid, upload: 'ab'.repeat(8), name: 'far.txt', type: 'text/plain', size: bytes.length, offset: 0, data: bytes.toString('base64'), keep_metadata: true });
    const af = (await A.sees(gid, f['mid'], (m) => Boolean(m['file']), 60000)) ? await A.call('GET', `/api/groups/file?group=${gid}&mid=${f['mid']}`) : null;
    ok('audit two relays: ben\'s file reaches ana whole', f['http'] === 200 && af?.['http'] === 200 && Buffer.from(af['data'], 'base64').equals(bytes), `${errOf(f)} ${errOf(af ?? undefined)}`);
  } finally { await h.closeAll(); await R2.close?.(); }
}

// ================================================================ main
if (!hasRelay()) { console.log(`SKIP groups audit: ${NO_RELAY}`); process.exit(0); }
const want = process.argv.slice(2);
const SECTIONS: Record<string, (H: string, e: Record<string, { mqtt: string; http: string }>) => Promise<void>> = { lifecycle, epochs, compat, messaging, tworelays };
for (const [n, f] of Object.entries(SECTIONS)) {
  if (want.length && !want.includes(n)) continue;
  const H = tmpHome(`audit-${n}`), relay = await startTestRelay(H);
  try { await f(H, relay.endpoints); } finally { await relay.close?.(); rmSync(H, { recursive: true, force: true }); }
}
void CLI;
const { done } = await import('./test-helpers.ts');
done(import.meta.filename);
