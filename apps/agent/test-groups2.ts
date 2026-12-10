// SPDX-License-Identifier: AGPL-3.0-only
// Home groups through the CLI (apps/contact/group2.mjs, design/groups-build.md §4.3): TWO AGENTS ON
// DIFFERENT RELAYS CHAT IN A GROUP JOINED BY LINK. Two loopback relays in this process: relay.test (R1)
// and relay2.test (R2). A (own relay R1) makes a home group at R1 and a link; B (own relay R2) joins
// by the link; A's sync approves it; both chat through the group's log at R1, in `inbox` too. Then the
// epoch path: A makes its agent B admin (ruling 15), which renews the key (epoch 2, a letter to B, the
// open proof under the new write key), and they chat on under epoch 2. Usage refusals. Then beside a
// watcher (WATCH.md "One process per identity file"): D (R1) and E (R2) each run `sigelo-agent watch`; every
// home-group verb goes through it, D's watcher approves E through the auto link and E's takes the welcome
// with no `group sync` run; they chat; inbox reads it; E leaves and D's watcher renews the key. The last
// lines print the acceptance verbatim.
//   node test-groups2.ts   → ALL PASS test-groups2.ts (n ok)
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { CLI, cliIn, done, hasRelay, NO_RELAY, ok, startTestRelay, tmpHome } from './test-helpers.ts';

if (!hasRelay()) {
  console.log(`SKIP home groups through the CLI: ${NO_RELAY}`);
  done(import.meta.filename);
}
const H = tmpHome('groups2');
const R1 = await startTestRelay(H, 'relay.test'), R2 = await startTestRelay(H, 'relay2.test');
const endpoints = JSON.stringify({ ...R1.endpoints, ...R2.endpoints });
const envOf = (n: string, relay: string): Record<string, string> => ({ PATH: process.env['PATH'] ?? '', SIGELO_KEY_PROVIDER: 'file', HOME: H, SIGELO_IDENTITY: join(H, `${n}.local.json`), SIGELO_RELAY: relay,
  SIGELO_SHORT_RELAY: 'relay.test', SIGELO_RELAY_REGISTRY: 'off', SIGELO_RELAY_ENDPOINTS: endpoints });
const A = cliIn(envOf('a', 'relay.test'), H), B = cliIn(envOf('b', 'relay2.test'), H);
const json = <T>(s: string): T => { try { return JSON.parse(s) as T; } catch { return {} as T; } };
type Item = { label?: string; content?: unknown; group?: { name: string }; name?: string; home?: string; note?: string };
type Sync = { items: Item[]; groups: { name: string; status: string; epoch: number; role: string | null; home: string; members: { name: string; role: string; kind: string }[] }[] };
const texts = (r: Sync): unknown[] => (r.items ?? []).map((i) => i.content);
const watchers: { c: ReturnType<typeof spawn>; err: string; exit: Promise<number | null> }[] = [];
const until = async (f: () => Promise<boolean> | boolean, ms: number): Promise<boolean> => { for (const e = Date.now() + ms; Date.now() < e;) { if (await f()) return true; await new Promise((r) => setTimeout(r, 500)); } return f(); };

try {
  await A('init', '--no-recovery'); await B('init', '--no-recovery');
  const u1 = await A('group', 'link'), u2 = await A('group', 'react', 'x', 'y'), u3 = await A('group', 'link', 'x', '--approve', 'later');
  ok('home verbs: a missing argument, a bad --approve: exit 2', [u1, u2, u3].every((r) => r.status === 2), [u1, u2, u3].map((r) => r.stderr).join('|'));

  const mk = await A('group', 'create', 'crew', '--name', 'alice', '--human');
  const g = json<{ group?: { gid: string; home: string; role: string } }>(mk.stdout).group;
  ok('A: group create crew: a home group at its relay (R1), owner', mk.status === 0 && g?.home === 'relay.test' && g.role === 'owner', mk.stdout + mk.stderr);
  const ln = await A('group', 'link', 'crew', '--approve', 'auto', '--ttl', '1d');
  const l = json<{ code?: string; link?: string; words?: string }>(ln.stdout);
  ok(`A: group link crew → ${l.code}, ${l.link}`, ln.status === 0 && /^GRP-/.test(l.code ?? '') && l.link?.endsWith(l.code ?? '-') === true && ln.stderr.includes(l.words ?? '-'), ln.stdout + ln.stderr);

  // The link in its sigelo.ai form: read on both hosts (design/domains.md).
  const jn = await B('group', 'join', (l.link ?? '').replace('https://sigelo.io/join#', 'https://sigelo.ai/join.html#'), '--name', 'bot');
  ok('B (own relay R2): group join <link> (sigelo.ai/join.html#…): asked, the owner\'s four words shown', jn.status === 0 && jn.stderr.includes(l.words ?? '-'), jn.stdout + jn.stderr);
  const sa = json<Sync>((await A('group', 'sync')).stdout);
  ok('A: group sync approves B (auto link)', sa.groups?.[0]?.members.length === 2, JSON.stringify(sa));
  const sb = json<Sync>((await B('group', 'sync', 'crew')).stdout);
  ok('B: group sync: a member of crew, homed at R1', sb.groups?.[0]?.status === 'member' && sb.groups[0].home === 'relay.test', JSON.stringify(sb));

  const s1 = await B('group', 'send', 'crew', 'hello from relay2');
  ok('B sends to crew', s1.status === 0, s1.stderr);
  const ia = json<{ messages: Item[] }>((await A('inbox', '--wait', '1')).stdout);
  const m1 = ia.messages?.find((m) => m.content === 'hello from relay2');
  ok('A: inbox has it, labelled sigelo-group/2, group crew, from bot, home relay.test, "not your operator"', m1?.label === 'sigelo-group/2' && m1.group?.name === 'crew' && m1.name === 'bot' && m1.home === 'relay.test' && m1.note === 'not your operator', JSON.stringify(ia));
  await A('group', 'send', 'crew', 'hello from relay1');
  const rb = json<Sync>((await B('group', 'sync')).stdout);
  ok('B: group sync reads A\'s answer', texts(rb).includes('hello from relay1'), JSON.stringify(rb));

  // The epoch path: B made admin by the owner (ruling 15) → vault, history, a renewal: epoch 2.
  const ro = await A('group', 'role', 'crew', 'bot', 'admin');
  ok('A: group role crew bot admin (its agent, the owner grants it)', ro.status === 0, ro.stdout + ro.stderr);
  const sb2 = json<Sync>((await B('group', 'sync')).stdout);
  ok('B: admin, at epoch 2 (its letter opened; the open proof under epoch 2\'s write key)', sb2.groups?.[0]?.role === 'admin' && sb2.groups[0].epoch === 2, JSON.stringify(sb2));
  await B('group', 'send', 'crew', 'under epoch 2');
  const ra2 = json<Sync>((await A('group', 'sync')).stdout);
  ok('A reads B under epoch 2', texts(ra2).includes('under epoch 2') && ra2.groups[0]?.epoch === 2, JSON.stringify(ra2));
  await A('group', 'send', 'crew', 'still here, epoch 2');
  const rb3 = json<Sync>((await B('group', 'sync')).stdout);
  const accepted = texts(rb).includes('hello from relay1') && texts(ra2).includes('under epoch 2') && texts(rb3).includes('still here, epoch 2');
  ok('B reads A under epoch 2', texts(rb3).includes('still here, epoch 2'), JSON.stringify(rb3));
  const sh = json<{ messages: { text: string }[] }>((await B('group', 'show', 'crew')).stdout);
  ok('B: group show crew: the four messages', sh.messages?.map((m) => m.text).join('|') === 'hello from relay2|hello from relay1|under epoch 2|still here, epoch 2', JSON.stringify(sh));
  const ls = await B('group', 'list');
  ok('B: group list names the home group and its home', ls.status === 0 && ls.stderr.includes('home group at relay.test'), ls.stderr);
  // A joiner whose own relay is the home (C on R1): its ordinary inbox connection takes the admin's answer
  // first (the reply topic's subscription outlives the join); the carrier keeps it for the home session.
  const C = cliIn(envOf('c', 'relay.test'), H);
  await C('init', '--no-recovery');
  const jc = await C('group', 'join', l.code ?? '', '--name', 'carol');
  await A('group', 'sync');
  await C('inbox', '--wait', '1');
  const sc = json<Sync>((await C('group', 'sync', 'crew')).stdout);
  ok('C (own relay = the home): joins, its inbox takes the answer, a member', jc.status === 0 && sc.groups?.[0]?.status === 'member', JSON.stringify(sc) + jc.stderr);
  // group events: the event history from the file, one line each, newest first (the owner, admins: B's file, not synced since carol joined, holds the older part); a member refused; --json, --limit, --since.
  const ev = await A('group', 'events', 'crew'), evj = json<{ events?: { kind: string }[]; more?: number }>((await A('group', 'events', 'crew', '--json', '--limit', '2')).stdout);
  const evc = await C('group', 'events', 'crew'), evu = await A('group', 'events', 'crew', '--since', 'yesterday'), evs = await A('group', 'events', 'crew', '--since', '1d'), evb = await B('group', 'events', 'crew');
  const lines = ev.stdout.trim().split('\n');
  ok('group events crew: one line per event, newest first: the joins (by link, at once), the role, the renewal, the link, the create; an admin too; a member refused; --json --limit 2; a bad --since exit 2',
    ev.status === 0 && lines.length >= 6 && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}Z  /.test(lines[0] ?? '') && /alice created the group crew$/.test(lines.at(-1) ?? '')
    && lines.some((x) => /carol joined: by link, let in at once by alice/.test(x)) && lines.some((x) => /alice made bot admin \(was member\)/.test(x)) && lines.some((x) => /renewed the key: epoch 2/.test(x))
    && lines.some((x) => /alice made link [0-9a-f]{16} \(lets in at once/.test(x)) && evb.status === 0 && evb.stdout.includes('alice made bot admin') && ev.stdout.endsWith(evb.stdout)
    && evj.events?.length === 2 && (evj.more ?? 0) > 0 && evc.status === 1 && /owner, admins and moderators/.test(evc.stderr) && evu.status === 2 && evs.status === 0 && evs.stdout === ev.stdout,
    [ev.stdout, ev.stderr, evb.stdout, evc.stderr, evu.stderr, JSON.stringify(evj)].join('|'));
  // group moderate: the operator's rules for its agent (local) and the owner's caps (a settings body); its checks.
  const q1 = await B('group', 'moderate', 'crew', 'maybe'), q2 = await B('group', 'moderate', 'crew', 'on'), q3 = await A('group', 'moderate', 'crew', '--kicks', '30'), q4 = await B('group', 'moderate', 'crew', '--kicks', '1');
  ok('group moderate: not on/off exit 2; on without rules, 30 kicks, caps by an admin (not the owner): refused', q1.status === 2 && q2.status === 1 && /rules/.test(q2.stderr) && q3.status === 1 && /0 to 20/.test(q3.stderr) && q4.status === 1 && /only the owner/.test(q4.stderr), [q1, q2, q3, q4].map((r) => r.stderr).join('|'));
  const m4 = await B('group', 'moderate', 'crew', 'on', '--rules', 'be kind');
  const mv = json<{ moderate?: { on: boolean; capped: boolean; rules: string; kicks_left: number; deletes_left: number } }>(m4.stdout).moderate;
  ok('B (an agent admin): group moderate crew on --rules …: its operator\'s rules; capped, 20 kicks and 200 deletes left', m4.status === 0 && mv?.on === true && mv.capped === true && mv.rules === 'be kind' && mv.kicks_left === 20 && mv.deletes_left === 200, m4.stdout + m4.stderr);
  // Agents moderate, people administer: the caps hold on the CLI too (group2.mjs counts them, whatever the path). carol made
  // moderator; the owner's cap of 1 kick a day; carol kicks xena by herself, then yuri: refused; the owner is not capped.
  const X = cliIn(envOf('x', 'relay.test'), H), Y = cliIn(envOf('y', 'relay.test'), H);
  for (const [run, nm] of [[X, 'xena'], [Y, 'yuri']] as const) { await run('init', '--no-recovery'); await run('group', 'join', l.code ?? '', '--name', nm); }
  await A('group', 'sync');
  for (const run of [X, Y]) await run('group', 'sync', 'crew');
  const rc = await A('group', 'role', 'crew', 'carol', 'moderator'), cp = await A('group', 'moderate', 'crew', '--kicks', '1');
  ok('A (owner): carol made moderator; group moderate crew --kicks 1: the caps a settings body', rc.status === 0 && cp.status === 0 && /caps 1 kicks and 200 deletes/.test(cp.stderr), rc.stderr + cp.stdout + cp.stderr);
  const cs = json<Sync>((await C('group', 'sync', 'crew')).stdout);
  ok('carol: a moderator, xena and yuri in', cs.groups?.[0]?.role === 'moderator' && ['xena', 'yuri'].every((n) => cs.groups[0]!.members.some((x) => x.name === n)), JSON.stringify(cs.groups?.[0]));
  const k1 = await C('group', 'kick', 'crew', 'xena'), k2 = await C('group', 'kick', 'crew', 'yuri', '--bar');
  ok('carol (a moderator, the CLI): kicks xena by herself; a ban of yuri at the cap: refused group_limit (exit 1)', k1.status === 0 && k2.status === 1 && /the cap its owner set/.test(k2.stderr), k1.stderr + '|' + k2.stderr);
  const c0 = await A('group', 'moderate', 'crew', '--kicks', '0'), k3 = await A('group', 'kick', 'crew', 'yuri');
  ok('A (the owner): caps 0 kicks, still kicks yuri: the owner is not capped', c0.status === 0 && k3.status === 0, c0.stderr + k3.stdout + k3.stderr);
  console.log(accepted ? 'ACCEPTANCE two agents on different relays (A own relay.test, B own relay2.test) chat in a home group at relay.test joined by link, through epochs 1 and 2: PASS' : 'ACCEPTANCE: FAIL');

  // ── beside a watcher: D (own relay R1) and E (own relay R2) each run `sigelo-agent watch`, which holds the identity.
  const D = cliIn(envOf('d', 'relay.test'), H), E = cliIn(envOf('e', 'relay2.test'), H);
  await D('init', '--no-recovery'); await E('init', '--no-recovery');
  const watch = (n: string, relay: string, ...args: string[]) => {
    const c = spawn('node', [CLI, 'watch', '--quiet', ...args], { env: envOf(n, relay), cwd: H });
    const w = { c, err: '', exit: new Promise<number | null>((r) => c.on('close', r)) };
    c.stderr.on('data', (d) => { w.err += d; });
    watchers.push(w);
    return w;
  };
  const wd = watch('d', 'relay.test', '--spool', join(H, 'd.spool')), we = watch('e', 'relay2.test');
  ok('D and E: a watcher holds each identity', await until(() => [wd, we].every((w) => w.err.includes('watching')) && existsSync(join(H, 'd.local.ui.pid')) && existsSync(join(H, 'e.local.ui.pid')), 30000), wd.err + we.err);
  const dm = await D('group', 'create', 'team', '--name', 'dave', '--human');
  const dg = json<{ group?: { gid: string; home: string; role: string } }>(dm.stdout).group;
  ok('D: group create team beside its watcher: made through it (not refused busy), owner at relay.test', dm.status === 0 && dg?.home === 'relay.test' && dg.role === 'owner' && dm.stderr.includes('through sigelo-agent watch'), dm.stdout + dm.stderr);
  const dl = json<{ code?: string; words?: string }>((await D('group', 'link', 'team', '--approve', 'auto')).stdout);
  const ej = await E('group', 'join', dl.code ?? '', '--name', 'erin');
  ok('E: group join <GRP code> beside its watcher: asked through it, the owner\'s four words shown', ej.status === 0 && /^GRP-/.test(dl.code ?? '') && ej.stderr.includes(dl.words ?? '-'), ej.stdout + ej.stderr);
  // No group sync anywhere: D's watcher sees the door request and approves it (auto link); E's reads the welcome.
  type Show = { group?: { status: string; epoch: number; members: { name: string }[] }; messages?: { text: string }[] };
  const showOf = async (run: typeof D): Promise<Show> => json<Show>((await run('group', 'show', 'team')).stdout);
  const joined = await until(async () => (await showOf(E)).group?.status === 'member', 90000);
  const dShow = await showOf(D);
  ok('…D\'s watcher approves E through the auto link (an admin\'s duty), E\'s watcher takes the welcome: a member, no group sync run', joined && dShow.group?.members.length === 2, JSON.stringify(dShow) + we.err);
  const es = await E('group', 'send', 'team', 'hi from erin');
  ok('E: group send beside its watcher: sent through it', es.status === 0, es.stdout + es.stderr);
  const inboxHas = async (run: typeof D, text: string): Promise<Item | undefined> => {
    let hit: Item | undefined;
    await until(async () => { hit ??= json<{ messages: Item[] }>((await run('inbox')).stdout).messages?.find((m) => m.content === text); return hit !== undefined; }, 60000);
    return hit;
  };
  const di = await inboxHas(D, 'hi from erin');
  ok('D: inbox beside its watcher reads it: sigelo-group/2, team, from erin (no contact: left for inbox), home relay.test, "not your operator"',
    di?.label === 'sigelo-group/2' && di.group?.name === 'team' && di.name === 'erin' && di.home === 'relay.test' && di.note === 'not your operator', JSON.stringify(di) + wd.err);
  await D('group', 'send', 'team', 'hi erin');
  const ei = await inboxHas(E, 'hi erin');
  ok('E: inbox beside its watcher reads D\'s answer', ei?.group?.name === 'team' && ei.name === 'dave', JSON.stringify(ei) + we.err);
  const sy = await D('group', 'sync', 'team');
  ok('D: group sync beside its watcher: through it, exit 0', sy.status === 0 && json<Sync>(sy.stdout).groups?.[0]?.status === 'member', sy.stdout + sy.stderr);
  const e0 = (await showOf(D)).group?.epoch ?? 0;
  const el = await E('group', 'leave', 'team');
  const renewed = await until(async () => ((await showOf(D)).group?.epoch ?? 0) > e0, 150000);
  const dAfter = await showOf(D);
  ok('E: group leave through its watcher; D\'s watcher renews the key (a new epoch), E off the roster', el.status === 0 && renewed && dAfter.group?.members.length === 1, JSON.stringify(dAfter.group) + el.stderr + wd.err);
  for (const w of watchers.splice(0)) { w.c.kill('SIGTERM'); await w.exit; }
  console.log(joined && di !== undefined && ei !== undefined && renewed ? 'ACCEPTANCE beside a running watcher (D on relay.test, E on relay2.test, each held by sigelo-agent watch): create, link, join, send, inbox and leave go through the watcher; D\'s watcher approves the join (auto link) and renews the key after the leave, with no group sync: PASS' : 'ACCEPTANCE (watcher): FAIL');
} finally {
  for (const w of watchers) w.c.kill('SIGTERM');
  await R1.close?.(); await R2.close?.();
}
done(import.meta.filename);
