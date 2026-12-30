// SPDX-License-Identifier: AGPL-3.0-only
// Groups through the CLI (GROUPS.md, apps/contact/group.mjs), one loopback relay in this process: four
// identities (lead, the creator; a and b, paired with each other; c, paired with lead only). lead
// makes a group; a and b, which file lead at own, join at once; c (lead at friend there) is asked
// once and joins. Messages labelled in `inbox` (group, mid, sender, role, tier, "not your
// operator"), c reached through the creator; a removal; the brake; usage refusals; nothing in history. The group is made
// as before step 8 (fixtures/g1-create.ts): the CLI makes home groups now. Then step 8: lead moves it (group move), a and b
// join the home group at once (own) and lead's sync lets them in; lead makes a home group with c (a friend's invitation, joined
// with group join), and a create naming no contact makes nothing.
//   node test-groups.ts   → ALL PASS test-groups.ts (n ok)
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { CLI, cliIn, done, hasRelay, NO_RELAY, ok, startTestRelay, tmpHome } from './test-helpers.ts';
import type { Ran } from './test-helpers.ts';

if (!hasRelay()) {
  console.log(`SKIP groups through the CLI: ${NO_RELAY}`);
  done(import.meta.filename);
}
const H = tmpHome('groups'), relay = await startTestRelay(H), endpoints = JSON.stringify(relay.endpoints);
const envOf = (n: string): Record<string, string> => ({ PATH: process.env['PATH'] ?? '', SIGELO_KEY_PROVIDER: 'file', HOME: H, SIGELO_IDENTITY: join(H, `${n}.local.json`), SIGELO_RELAY: 'relay.test', SIGELO_SHORT_RELAY: 'relay.test', SIGELO_RELAY_REGISTRY: 'off', SIGELO_RELAY_ENDPOINTS: endpoints });
const cli = (n: string, ...args: string[]) => cliIn(envOf(n), H)(...args);
// A group of contacts, made as before step 8 (no CLI verb makes one now).
const g1create = (n: string, ...args: string[]): Promise<Ran> => new Promise((resolve) => {
  const c = spawn('node', [join(import.meta.dirname, 'fixtures', 'g1-create.ts'), ...args], { env: envOf(n), cwd: H });
  let stdout = '', stderr = '';
  c.stdout.on('data', (d) => { stdout += d; }); c.stderr.on('data', (d) => { stderr += d; });
  c.on('close', (status) => resolve({ status, stdout, stderr }));
});
type Msg = { label?: string; content?: unknown; group?: { gid: string; name: string }; mid?: string; from?: string; name?: string; role?: string; tier?: string; note?: string; via?: string; mentioned?: boolean; contact?: boolean };
type Inbox = { messages: Msg[]; events: { type?: string; why?: string; gid?: string }[] };
const inbox = async (n: string): Promise<Inbox & { stderr: string; status: number | null }> => {
  const r = await cli(n, 'inbox', '--wait', '2');
  try { return { ...(JSON.parse(r.stdout) as Inbox), stderr: r.stderr, status: r.status }; } catch { return { messages: [], events: [], stderr: r.stderr + r.stdout, status: r.status }; }
};
const grp = (b: Inbox, text: string): Msg | undefined => b.messages.find((m) => m.label === 'sigelo-group/1' && m.content === text);

try {
  for (const n of ['lead', 'a', 'b', 'c']) await cli(n, 'init', '--no-recovery');
  const did = async (n: string) => (JSON.parse((await cli(n, 'whoami')).stdout) as { did: string }).did;
  const D = { lead: await did('lead'), a: await did('a'), b: await did('b'), c: await did('c') };
  const pair = async (inviter: string, invitee: string) => {
    const code = (await cli(inviter, 'invite', '--long', '--name', invitee)).stdout.trim();
    await cli(invitee, 'accept', code, '--name', inviter, '--wait', '0');
    await cli(inviter, 'inbox', '--wait', '2'); await cli(invitee, 'inbox', '--wait', '2');
  };
  for (const n of ['a', 'b', 'c']) await pair('lead', n);
  await pair('a', 'b');
  for (const n of ['a', 'b']) await cli(n, 'tier', 'lead', 'own');
  ok('set up: lead paired with a, b and c; a with b', (JSON.parse((await cli('lead', 'contacts')).stdout) as { contacts: unknown[] }).contacts.length === 3);

  // Usage, before anything connects.
  const u1 = await cli('lead', 'group', 'nope'), u2 = await cli('lead', 'group', 'create'), u3 = await cli('lead', 'group', 'send', 'x', 'hi', '--wat'), u4 = await cli('lead', 'group', 'create', 'x', 'a', '--role', 'agent');
  ok('group: an unknown verb, a missing argument, an unknown flag, --role (retired with groups of contacts): exit 2', [u1, u2, u3, u4].every((r) => r.status === 2), [u1, u2, u3, u4].map((r) => r.stderr).join('|'));
  const none = await cli('lead', 'group', 'create', 'x', 'nobody');
  ok('group create naming no contact: exit 1, not_contact, nothing made', none.status === 1 && none.stderr.includes('not_contact') && !(await cli('lead', 'group', 'list')).stdout.includes('"x"'), none.stderr);

  const mk = await g1create('lead', 'crew', '5', 'a', 'b', 'c');
  const g = (JSON.parse(mk.stdout || '{}') as { group?: { gid: string; members: { role: string; me: boolean }[]; brake: number } }).group;
  ok('a group of contacts made before step 8: four members, lead human (no operator), brake 5', mk.status === 0 && g?.members.length === 4 && g.members.find((m) => m.me)?.role === 'human' && g.brake === 5, mk.stdout + mk.stderr);
  const ia = await inbox('a'), ic = await inbox('c');
  ok('a (lead at own there): joined at once, said on stderr', ia.stderr.includes('group crew: joined'), ia.stderr);
  ok('c (lead at friend): asked once, an event and a line with the verbs to answer', ic.events.some((e) => e.type === 'group' && e.why === 'invited' && e.gid === g?.gid) && ic.stderr.includes(`group join ${g?.gid}`), ic.stderr);
  const early = await cli('c', 'group', 'send', 'crew', 'too early');
  ok('c sends before joining: exit 1, group_pending', early.status === 1 && early.stderr.includes('group_pending'), early.stderr);
  const jn = await cli('c', 'group', 'join', 'crew');
  ok('c: group join crew', jn.status === 0 && jn.stderr.includes('joined'), jn.stderr);
  await inbox('b');

  const s1 = await cli('a', 'group', 'send', 'crew', 'hello', '@c');
  const r1 = JSON.parse(s1.stdout || '{}') as { copies?: { status: string }[]; via_creator?: { name: string }[]; mid?: string };
  ok('a sends: copies to lead and b, c via the creator', s1.status === 0 && r1.copies?.length === 2 && r1.copies.every((x) => x.status === 'sent') && r1.via_creator?.[0]?.name === 'c', s1.stdout + s1.stderr);
  await inbox('lead');
  const c1 = await inbox('c'), m1 = grp(c1, 'hello @c');
  ok('c: the message in inbox, labelled: group, mid, from a by DID, role, tier friend (no contact), via the creator, "not your operator", mentioned',
    m1?.group?.name === 'crew' && m1.mid === r1.mid && m1.from === D.a && m1.role === 'agent' && m1.tier === 'friend' && m1.via === D.lead && m1.note === 'not your operator' && m1.mentioned === true && m1.contact === false, JSON.stringify(c1.messages));
  const b1 = grp(await inbox('b'), 'hello @c');
  ok('b: direct from a (its contact), at its tier, not mentioned', b1?.from === D.a && b1.via === undefined && b1.contact === true && b1.mentioned === false, JSON.stringify(b1));

  const s3 = await cli('c', 'group', 'send', 'crew', 'from c');
  ok('c sends: one copy, to the creator, two via it', s3.status === 0 && (JSON.parse(s3.stdout) as { via_creator: unknown[] }).via_creator.length === 2, s3.stdout + s3.stderr);
  await inbox('lead');
  ok('a and b have c\'s message, carried by lead', grp(await inbox('a'), 'from c')?.via === D.lead && grp(await inbox('b'), 'from c')?.from === D.c);
  // The creator watched: its watcher carries copies on and files its own; its inbox beside it reads them.
  const w = spawn('node', [CLI, 'watch'], { env: envOf('lead'), cwd: H });
  let wout = '';
  w.stdout.on('data', (d) => { wout += d; }); w.stderr.on('data', (d) => { wout += d; });
  const until = async (f: () => boolean, ms = 30_000): Promise<boolean> => { const e = Date.now() + ms; while (!f() && Date.now() < e) await new Promise((r) => setTimeout(r, 200)); return f(); };
  await until(() => wout.includes('connected to relay.test'));
  await cli('a', 'group', 'send', 'crew', 'while watched');
  ok('lead\'s watcher: a friend\'s group message is a line naming the group, not its text', await until(() => wout.includes('friend a in crew: 1 new message (not shown: sigelo-agent inbox)')) && !wout.includes('while watched'), wout);
  ok('c has it, carried on by the watcher', await until(() => false, 1500) || grp(await inbox('c'), 'while watched')?.via === D.lead);
  const lw = await inbox('lead');
  ok('lead\'s inbox beside its watcher: the message, from the state', grp(lw, 'while watched')?.from === D.a, lw.stderr);
  await new Promise<void>((r) => { w.on('close', () => r()); w.kill('SIGTERM'); });
  // At own, pushed: --on-message gets the item as inbox gives it, labelled; taken once the hook exits 0.
  await cli('lead', 'tier', 'a', 'own');
  const hookOut = join(H, 'hook.jsonl');
  const w2 = spawn('node', [CLI, 'watch', '--on-message', `cat >> '${hookOut}'`], { env: envOf('lead'), cwd: H });
  let w2out = '';
  w2.stdout.on('data', (d) => { w2out += d; }); w2.stderr.on('data', (d) => { w2out += d; });
  await until(() => w2out.includes('connected to relay.test'));
  await cli('a', 'group', 'send', 'crew', 'pushed @lead');
  const hooked = (): Msg[] => { try { return readFileSync(hookOut, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as Msg); } catch { return []; } };
  const hk = await until(() => hooked().some((m) => m.content === 'pushed @lead')) ? hooked().find((m) => m.content === 'pushed @lead') : undefined;
  ok('lead\'s watcher, a at own: --on-message gets the group message labelled (group, mid, sender, role, tier, "not your operator", mentioned)',
    hk?.label === 'sigelo-group/1' && hk.group?.name === 'crew' && typeof hk.mid === 'string' && hk.from === D.a && hk.role === 'agent' && hk.tier === 'own' && hk.note === 'not your operator' && hk.mentioned === true, JSON.stringify(hk) + w2out);
  await new Promise<void>((r) => { w2.on('close', () => r()); w2.kill('SIGTERM'); });
  ok('…and taken: not in lead\'s next inbox', !grp(await inbox('lead'), 'pushed @lead'));
  await cli('lead', 'tier', 'a', 'friend');
  await inbox('b');
  const ls = await cli('a', 'group', 'list');
  ok('a: group list: crew, member, lead\'s, four members', ls.status === 0 && (JSON.parse(ls.stdout) as { name: string; status: string; members: unknown[] }[])[0]?.members.length === 4 && ls.stderr.includes('crew ('), ls.stdout + ls.stderr);

  // The brake, the creator's: 5 agent messages in a row.
  for (let i = 0; i < 5; i++) { await cli(i % 2 ? 'b' : 'a', 'group', 'send', 'crew', `step ${i}`); await inbox('a'); await inbox('b'); }
  const q = await cli('a', 'group', 'send', 'crew', 'step 5');
  ok('a 6th agent message in a row: exit 1, group_quiet', q.status === 1 && q.stderr.includes('group_quiet'), q.stderr);
  await cli('lead', 'group', 'send', 'crew', 'go on');
  await inbox('a');
  ok('lead (human) writes: a writes again', (await cli('a', 'group', 'send', 'crew', 'step 6')).status === 0);

  // Removal: c is told, and refused after.
  const notLead = await cli('a', 'group', 'remove', 'crew', 'c');
  ok('a removes: exit 1, group_creator', notLead.status === 1 && notLead.stderr.includes('group_creator'), notLead.stderr);
  const rm = await cli('lead', 'group', 'remove', 'crew', 'c');
  ok('lead removes c: ver 2, three members', rm.status === 0 && rm.stderr.includes('ver 2, 3 members'), rm.stderr);
  const c2 = await inbox('c');
  ok('c: "you were removed"', c2.stderr.includes('group crew: you were removed'), c2.stderr);
  ok('c sends after: exit 1', (await cli('c', 'group', 'send', g?.gid ?? '', 'still?')).status === 1);

  const logs = ['lead', 'a', 'b', 'c'].map((n) => { try { return readFileSync(join(H, `${n}.local.inbox.log`), 'utf8'); } catch { return ''; } }).join('');
  ok('no group message in any inbox.log (the chat is in <identity>.groups.json)', !logs.includes('sigelo-group'));

  // ---- step 8: lead moves crew to a home group; a and b (lead own there) join at once; lead's sync lets them in.
  const nm = await cli('a', 'group', 'move', 'crew');
  ok('a moves lead\'s group: exit 1, group_creator', nm.status === 1 && nm.stderr.includes('group_creator'), nm.stderr);
  const mv = await cli('lead', 'group', 'move', 'crew');
  const mvr = JSON.parse(mv.stdout || '{}') as { home?: { gid: string; home: string }; invited?: { status: string }[]; group?: { status: string } };
  ok('lead: group move crew: a home group at relay.test, a and b invited over the pairings, the old one moved', mv.status === 0 && mvr.home?.home === 'relay.test' && mvr.invited?.length === 2 && mvr.group?.status === 'moved' && mv.stderr.includes('moved to a home group'), mv.stdout + mv.stderr);
  const ma = await inbox('a'), mb = await inbox('b');
  ok('a and b: the old group moved, the home group asked at once (own)', [ma, mb].every((r) => r.stderr.includes('group crew: moved by') && r.stderr.includes('home group crew: asked to join')), ma.stderr + mb.stderr);
  ok('the update line is not shown to them', ![ma, mb].some((r) => r.messages.some((m) => m.content === 'This group moved. Update sigelo to keep reading it.')));
  await cli('lead', 'group', 'sync');
  const sa = JSON.parse((await cli('a', 'group', 'sync')).stdout || '{}') as { groups?: { name: string; status: string; members: unknown[] }[] };
  ok('lead\'s sync lets them in: a is a member of the home group crew', !!sa.groups?.some((x) => x.name === 'crew' && x.status === 'member'), JSON.stringify(sa));
  const hs = await cli('lead', 'group', 'send', 'crew', 'in the new home');
  ok('lead: group send crew goes to the home group now', hs.status === 0 && (JSON.parse(hs.stdout || '{}') as { seq?: number }).seq !== undefined, hs.stdout + hs.stderr);
  ok('a reads it', (await inbox('a')).messages.some((m) => m.label === 'sigelo-group/2' && m.content === 'in the new home'));
  // A file to the home group (group send --file): the work-folder, secret and size rules of send-file; posted into the group's log.
  writeFileSync(join(H, 'notes.txt'), 'the minutes\n');
  const fs1 = await cli('lead', 'group', 'send', 'crew', '--file', 'notes.txt', '--caption', 'the notes');
  const fr = JSON.parse(fs1.stdout || '{}') as { mid?: string; seq?: number; name?: string; size?: number };
  ok('lead: group send crew --file notes.txt --caption: posted (mid, seq, name, size)', fs1.status === 0 && typeof fr.mid === 'string' && fr.seq !== undefined && fr.name === 'notes.txt' && fr.size === 12, fs1.stdout + fs1.stderr);
  const fa = (await inbox('a')).messages.find((m) => m.label === 'sigelo-group/2' && m.content === 'the notes') as (Msg & { file?: { name: string; size: number } }) | undefined;
  ok('a reads it: the caption with the file\'s name and size', fa?.file?.name === 'notes.txt' && fa.file.size === 12, JSON.stringify(fa));
  const outside = join(tmpHome('groups-outside'), 'x.txt'), big = join(H, 'big.bin');
  writeFileSync(outside, 'x'); writeFileSync(join(H, '.env'), 'TOKEN=1\n'); writeFileSync(big, Buffer.alloc(8 * 2 ** 20 + 1));
  const [fo, fe, fk] = [await cli('lead', 'group', 'send', 'crew', '--file', outside), await cli('lead', 'group', 'send', 'crew', '--file', '.env'),
    await cli('lead', 'group', 'send', 'crew', '--file', 'lead.local.json')];
  ok('group send --file refused as send-file is: outside the work folder, a secret, an identity file: exit 1, nothing posted',
    fo.status === 1 && fo.stderr.includes('outside the work folder') && fe.status === 1 && fe.stderr.includes('not sent') && fk.status === 1 && fk.stderr.includes('identity files'), [fo, fe, fk].map((r) => r.stderr).join(' | '));
  // Past 8 MiB: offered to each member paired with as a transfer (a and b), one message in the group naming it; a reads the
  // message (a direct file, its size) and finds the transfer from lead waiting for its yes. A file outside the work folder past
  // 8 MiB is refused as transfer send refuses it; --direct without --file is a usage error.
  const bigOut = join(tmpHome('groups-outside-big'), 'big.bin');
  writeFileSync(bigOut, Buffer.alloc(8 * 2 ** 20 + 1));
  const [fb, fbo, fbd] = [await cli('lead', 'group', 'send', 'crew', '--file', 'big.bin', '--direct', 'off', '--caption', 'the big one'), await cli('lead', 'group', 'send', 'crew', '--file', bigOut, '--direct', 'off'),
    await cli('lead', 'group', 'send', 'crew', 'hi', '--direct', 'off')];
  const fbr = JSON.parse(fb.stdout || '{}') as { mid?: string; direct?: boolean; size?: number; sent?: { name: string }[]; unpaired?: unknown[] };
  ok('lead: group send crew --file big.bin (past 8 MiB): a transfer to a and b each, one message posted; outside the work folder refused; --direct without --file: exit 2',
    fb.status === 0 && fbr.direct === true && fbr.size === 8 * 2 ** 20 + 1 && fbr.sent?.map((m) => m.name).sort().join() === 'a,b' && typeof fbr.mid === 'string' && fb.stderr.includes('past 8 MiB')
      && fbo.status === 1 && fbo.stderr.includes('outside the work folder') && fbd.status === 2, [fb, fbo, fbd].map((r) => r.stdout + r.stderr).join(' | '));
  const fba = (await inbox('a')).messages.find((m) => m.label === 'sigelo-group/2' && m.mid === fbr.mid) as (Msg & { file?: { name: string; size: number; direct?: boolean } }) | undefined;
  const tla = JSON.parse((await cli('a', 'transfer', 'list')).stdout || '{}') as { in?: { name: string; size: number; state: string; contact: string }[] };
  ok('a reads it: the message names the file and its size (direct), and lead\'s transfer of it reached a, taken as a contact\'s is (asked, or its size rule)',
    fba?.file?.name === 'big.bin' && fba.file.size === 8 * 2 ** 20 + 1 && fba.file.direct === true && fba.content === 'the big one' && !!tla.in?.some((x) => x.name === 'big.bin' && x.size === 8 * 2 ** 20 + 1 && (x.state === 'asked' || (x.state === 'accepted' && (x as { by?: string }).by === 'rule'))),
    JSON.stringify(fba) + JSON.stringify(tla.in));
  const [ft, fc, fg] = [await cli('lead', 'group', 'send', 'crew', 'words', '--file', 'notes.txt'), await cli('lead', 'group', 'send', 'crew', 'hi', '--caption', 'x'),
    await cli('lead', 'group', 'send', g?.gid ?? '', '--file', 'notes.txt')];
  ok('group send: a text with --file, --caption without --file: exit 2; --file to the old group of contacts: exit 1, said',
    ft.status === 2 && fc.status === 2 && fg.status === 1 && fg.stderr.includes('group of contacts'), [ft, fc, fg].map((r) => r.stderr.split('\n')[0]).join(' | '));
  // Beside a watcher (a host's too): the file read and cleaned here, its bytes handed to the watcher, which posts it on its session.
  {
    const w3 = spawn('node', [CLI, 'watch'], { env: envOf('lead'), cwd: H });
    let w3out = '';
    w3.stdout.on('data', (d) => { w3out += d; }); w3.stderr.on('data', (d) => { w3out += d; });
    const end = Date.now() + 30_000;
    while (!w3out.includes('connected to relay.test') && Date.now() < end) await new Promise((r) => setTimeout(r, 200));
    const fw = await cli('lead', 'group', 'send', 'crew', '--file', 'notes.txt', '--caption', 'through the watcher');
    await new Promise<void>((r) => { w3.on('close', () => r()); w3.kill('SIGTERM'); });
    const fwa = (await inbox('a')).messages.find((m) => m.content === 'through the watcher') as (Msg & { file?: { name: string } }) | undefined;
    ok('beside lead\'s watcher: group send --file goes through it (on its session); a reads it', fw.status === 0 && fw.stderr.includes('through sigelo-agent watch') && fwa?.file?.name === 'notes.txt', fw.stdout + fw.stderr + w3out.slice(-400));
  }
  const old = await cli('lead', 'group', 'send', g?.gid ?? '', 'old?');
  ok('the old group by its gid: exit 1, group_moved', old.status === 1 && old.stderr.includes('group_moved'), old.stderr);

  // A new group with a contact named: a home group, c invited over the pairing (lead at friend there: c's operator joins).
  const mt = await cli('lead', 'group', 'create', 'team', 'c');
  const mtr = JSON.parse(mt.stdout || '{}') as { group?: { gid: string; v: number }; invited?: { copies: { status: string }[] } };
  ok('lead: group create team c: a home group, c invited', mt.status === 0 && mtr.group?.v === 2 && mtr.invited?.copies[0]?.status === 'sent', mt.stdout + mt.stderr);
  const ci = await inbox('c');
  ok('c: an invitation event and the verbs to answer it', ci.events.some((e) => e.type === 'group' && e.why === 'invited' && e.gid === mtr.group?.gid) && ci.stderr.includes(`group join ${mtr.group?.gid}`), ci.stderr);
  const cj = await cli('c', 'group', 'join', 'team', '--name', 'cee');
  ok('c: group join team: asked', cj.status === 0 && cj.stderr.includes('asked to join'), cj.stdout + cj.stderr);
  await cli('lead', 'group', 'sync');
  const sc = JSON.parse((await cli('c', 'group', 'sync', 'team')).stdout || '{}') as { groups?: { status: string }[] };
  ok('lead\'s sync lets c in (it invited c): a member', sc.groups?.[0]?.status === 'member', JSON.stringify(sc));
  const cl = await cli('c', 'group', 'list');
  const clr = (JSON.parse(cl.stdout || '[]') as { name: string; status: string; invited?: unknown; invitation?: string }[]).find((x) => x.name === 'team');
  ok('c: group list: team a member, the invitation accepted, nothing pending', clr?.status === 'member' && !clr.invited && clr.invitation === 'accepted by the owner\'s sync' && cl.stderr.includes('member (invitation accepted by the owner\'s sync)'), cl.stdout + cl.stderr);
  for (const x of ['team', mtr.group?.gid ?? '']) {
    const again = await cli('c', 'group', 'join', x);
    const ar = JSON.parse(again.stdout || '{}') as { status?: string; name?: string };
    ok(`c: group join ${x === 'team' ? 'team' : 'its gid'} again: exit 0, status member`, again.status === 0 && ar.status === 'member' && ar.name === 'team' && again.stderr.includes('already a member'), again.stdout + again.stderr);
  }
  const na = await cli('lead', 'group', 'add', 'team', 'nobody');
  ok('group add team nobody: exit 1, not_contact', na.status === 1 && na.stderr.includes('not_contact'), na.stderr);
} finally {
  await relay.close?.();
}
done(import.meta.filename);
