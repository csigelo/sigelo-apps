// SPDX-License-Identifier: AGPL-3.0-only
// The identity verbs end to end, in a throwaway HOME: init, whoami, challenge accepted and refused,
// issuer + attestation, bundle, wallet-set/bind/receive/invoice, rotate, bundle again; then the
// emitted bundle is re-verified by sigelo's Go reference verifier (go/cmd/sigelo-verify) so the two
// implementations must agree; then adopt (a keeper's /delegate answer, a recovery rotation).
//   node test-identity.ts   (the Go cross-check SKIPs, loudly, when `go` is not on PATH)
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { attest, did, keygen, rotate, sign, verify, verifySig, type Binding, type Genesis, type Rotation } from 'sigelo';
import { agentIdentitySeed, deriveRoot, keeperRoot, newRoot, recoveryCommitment, rootFromMnemonic } from 'sigelo/dist/keys.js';
import { decodeAddress, subaddress } from 'sigelo/dist/monero.js';
import { receive, verifyInvoice } from './sigelo-agent-monero.ts';
import { load, save } from './sigelo-agent.ts';
import { CLI, PROTO, done, now, ok, posixModes, sigeloFile, tmpHome, type Bundle } from './test-helpers.ts';

const HOME = tmpHome('id');
const CTX = 'moadim.test';
const run = (...args: string[]): string =>
  execFileSync('node', [CLI, ...args], { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME }, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
const fails = (...args: string[]): string => {
  try {
    run(...args);
    return '';
  } catch (e) {
    return String((e as { stderr?: string }).stderr ?? '');
  }
};

// A recovery keypair, generated the way the CLI's own instructions say to generate it: offline,
// and only `key` (the public half) ever crosses to the agent.
const recovery = keygen({ recovery: new Uint8Array(32) });
// A world. It attests about us; its genesis is what makes that checkable by a stranger (§8).
const world = keygen({ recovery: new Uint8Array(32) });

// ── init ──────────────────────────────────────────────────────────────────────────────────
ok('init refuses a silently-null recovery', fails('init').includes('--no-recovery'));
const created = JSON.parse(run('init', '--recovery', recovery.key)) as { did: string; genesis: Genesis };
const path = join(HOME, '.config', 'moadim', 'sigelo.local.json');
ok('identity lands beside machine.local.toml', statSync(path).isFile());
if (!posixModes) console.log('SKIP file-mode checks (Windows has no POSIX modes)');
else {
  ok('identity file is 0600', (statSync(path).mode & 0o777) === 0o600, (statSync(path).mode & 0o777).toString(8));
  ok('identity dir is 0700', (statSync(join(HOME, '.config', 'moadim')).mode & 0o777) === 0o700);
}
ok('genesis carries the recovery commitment', created.genesis.recovery?.startsWith('sha256:') === true);
ok('init over an identity: refused, naming it and where a code goes, never "move it" (k\'s third list, point 3)', ((t) => t.includes('already holds this machine\'s identity') && t.includes('accept CODE') && !/move|delete/i.test(t))(fails('init', '--no-recovery')));

{
  // attest (CLUSTER.md "The service claim"): a free-form §5 attestation by this identity; the subject stores it and its bundle verifies.
  const HI = tmpHome('id-attest-iss'), HS = tmpHome('id-attest-sub');
  const rr = (H: string, a: string[], input?: string): { status: number | null; stdout: string; stderr: string } => spawnSync('node', [CLI, ...a], { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME: H }, encoding: 'utf8', input });
  const iss = JSON.parse(rr(HI, ['init', '--no-recovery']).stdout) as { did: string; genesis: Genesis }, sub = JSON.parse(rr(HS, ['init', '--no-recovery']).stdout) as { did: string };
  const claims = { service: 'billing', members: [sub.did, iss.did], exp: 1 };
  const a = rr(HI, ['attest', '--subject', sub.did, '--ctx', 'sigelo-service/0', '--claims', '-', '--days', '7'], JSON.stringify(claims));
  const at = JSON.parse(a.stdout || '{}') as { body: Record<string, unknown>; sig: string };
  ok('attest: a §5 attestation by the current DID about the subject, ctx and claims as given, exp 7 days on, admission invite by the issuer, signed',
    a.status === 0 && at.body['typ'] === 'attestation' && at.body['iss'] === iss.did && at.body['sub'] === sub.did && at.body['ctx'] === 'sigelo-service/0'
      && JSON.stringify(at.body['claims']) === JSON.stringify(claims) && (at.body['exp'] as number) - (at.body['iat'] as number) === 7 * 86400
      && at.body['admission'] === 'invite' && at.body['admission_by'] === iss.did && verifySig(iss.genesis.key, at.body, at.sig), a.stdout + a.stderr);
  rr(HS, ['add-issuer', JSON.stringify(iss.genesis)]);
  const add = rr(HS, ['add-attestation', '-'], a.stdout), b = JSON.parse(rr(HS, ['bundle']).stdout) as import('sigelo').Bundle, v = verify(b, Math.floor(Date.now() / 1000) + 5);
  ok('…the subject stores it (add-attestation -) and its bundle verifies with the claim, none rejected', add.status === 0 && (v.attestations[iss.did] ?? []).some((x) => x.ctx === 'sigelo-service/0' && JSON.stringify(x.claims) === JSON.stringify(claims)) && v.rejected.attestations === 0, add.stderr + JSON.stringify(v));
  const no = (args: string[], code: string, input?: string): boolean => { const r = rr(HI, ['attest', ...args], input); return r.status !== 0 && r.stdout === '' && r.stderr.includes(code); };
  const base = ['--subject', sub.did, '--claims', '{"a":1}'];
  ok('attest refuses a reserved ctx (sigelo-relay/operator, sigelo-relay/host, sigelo-spend, sigelo.ai/relays): attest_ctx_reserved, nothing signed',
    ['sigelo-relay/operator', 'sigelo-relay/host', 'sigelo-spend', 'sigelo.ai/relays'].every((c) => no([...base, '--ctx', c], 'attest_ctx_reserved')));
  ok('attest refuses claims that are not an object, a subject that is not a DID, days outside 1..365, an unknown admission, a missing --ctx',
    no(['--subject', sub.did, '--ctx', 'x.test', '--claims', '[1]'], 'attest_claims') && no(['--subject', 'bob', '--ctx', 'x.test', '--claims', '{}'], 'attest_subject')
      && no([...base, '--ctx', 'x.test', '--days', '0'], 'attest_days') && no([...base, '--ctx', 'x.test', '--days', '400'], 'attest_days')
      && no([...base, '--ctx', 'x.test', '--admission', 'vibes'], 'admission') && no(base, '--ctx needs a value'));
  rmSync(HI, { recursive: true, force: true }); rmSync(HS, { recursive: true, force: true });
}

{
  // init --force: the identity there kept as <file>.bak first (its family too), then a new one; a .bak there already stops it.
  const H2 = tmpHome('id-force'), r2 = (...a: string[]): string => execFileSync('node', [CLI, ...a], { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME: H2 }, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  const p2 = join(H2, '.config', 'moadim', 'sigelo.local.json'), first = JSON.parse(r2('init', '--no-recovery')) as { did: string };
  const second = JSON.parse(r2('init', '--no-recovery', '--force')) as { did: string };
  const kept = JSON.parse(readFileSync(`${p2}.bak`, 'utf8')) as { genesis: Genesis };
  let again = '';
  try { r2('init', '--no-recovery', '--force'); } catch (e) { again = String((e as { stderr?: string }).stderr ?? ''); }
  ok('init --force: the old identity kept as <file>.bak first, a new one written; a second --force with the .bak there: refused, nothing moved',
    second.did !== first.did && did(kept.genesis) === first.did && again.includes('.bak exists') && (JSON.parse(r2('whoami')) as { did: string }).did === second.did, again);
  // Its spool, inbox log, links and kind move with it (Fable C-8); a key provider that fails puts the old identity back.
  const H3 = tmpHome('id-force2'), r3 = (env: Record<string, string>, ...a: string[]) => spawnSync('node', [CLI, ...a], { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME: H3, ...env }, encoding: 'utf8' });
  const p3 = join(H3, '.config', 'moadim', 'sigelo.local.json'), b3 = p3.replace(/\.json$/, ''), one = JSON.parse(r3({}, 'init', '--no-recovery').stdout) as { did: string };
  for (const x of ['.inbox.log', '.links.json', '.kind', '.passes.json']) writeFileSync(b3 + x, '{}', { mode: 0o600 });
  mkdirSync(`${b3}.spool`, { recursive: true });
  const was = readFileSync(p3, 'utf8'), bad = r3({ SIGELO_KEY_PROVIDER: 'agent', SIGELO_KEY_AGENT: join(H3, 'none', 'agent.sock') }, 'init', '--no-recovery', '--force');
  ok('init --force with a key provider that fails: refused, the old identity and its files back where they were, no .bak left',
    bad.status !== 0 && readFileSync(p3, 'utf8') === was && !existsSync(`${p3}.bak`) && existsSync(`${b3}.inbox.log`) && existsSync(`${b3}.spool`) && bad.stderr.includes('back as it was'), bad.stderr);
  const good = r3({}, 'init', '--no-recovery', '--force');
  ok('init --force: the spool, the inbox log, links, kind and passes kept as .bak with the identity',
    good.status === 0 && ['.json', '.inbox.log', '.links.json', '.kind', '.passes.json', '.spool'].every((x) => existsSync(`${b3}${x}.bak`)) && !existsSync(`${b3}.inbox.log`) && (JSON.parse(good.stdout) as { did: string }).did !== one.did, good.stderr);
  rmSync(H2, { recursive: true, force: true }); rmSync(H3, { recursive: true, force: true });
}

{
  // Who the operator is comes from attestations that verify: a planted sigelo-relay/operator attestation (bad signature,
  // an issuer whose genesis is not stored) is refused by add-attestation and, written into the file by other means,
  // names nobody (whoami has no operator, rotate is not refused as a worker's). A genuine one, its issuer stored: taken.
  const HW = tmpHome('id-operator'), rw = (a: string[], input?: string): { status: number | null; stdout: string; stderr: string } => spawnSync('node', [CLI, ...a], { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME: HW }, encoding: 'utf8', input });
  const w = JSON.parse(rw(['init', '--no-recovery']).stdout) as { did: string }, op = keygen({ recovery: new Uint8Array(32) }), t = Math.floor(Date.now() / 1000);
  const body = { v: 'sigelo/0', typ: 'attestation', iss: op.did, sub: w.did, iat: t - 60, exp: t + 86400, ctx: 'sigelo-relay/operator', admission: 'invite', admission_by: op.did, claims: { relay: 'r.test' } } as const;
  const planted = { body: { ...body, iat: 1, exp: 2 }, sig: 'AAAA' }, real = { body, sig: sign(op.secret, body) };
  const p1 = rw(['add-attestation', JSON.stringify(planted)]), p2 = rw(['add-attestation', JSON.stringify(real)]);
  ok('add-attestation: an operator attestation that does not verify (a junk signature; a real one whose issuer is not stored): refused, nothing stored',
    p1.status !== 0 && p1.stderr.includes('stored only when it verifies') && p2.status !== 0 && (JSON.parse(rw(['whoami']).stdout) as { attestations: number; operator?: string }).attestations === 0, p1.stderr + p2.stderr);
  const f = join(HW, '.config', 'moadim', 'sigelo.local.json'), st = load(f);
  st.attestations.push({ body: { ...body, sig: undefined } as never, sig: 'AAAA' }, { body: { ...body, iss: op.did, exp: 2, iat: 1 }, sig: sign(op.secret, { ...body, exp: 2, iat: 1 }) });
  st.attestations = st.attestations.map((a) => ({ body: Object.fromEntries(Object.entries(a.body).filter(([, v]) => v !== undefined)) as never, sig: a.sig }));
  save(f, st);
  const who = JSON.parse(rw(['whoami']).stdout) as { operator?: string }, rot = rw(['rotate']);
  ok('planted operator attestations in the file (a junk signature; a signed one whose issuer is not stored): whoami names no operator, rotate is not refused as a worker\'s',
    who.operator === undefined && rot.status === 0 && !rot.stderr.includes('rotate_worker'), JSON.stringify(who) + rot.stderr);
  const HG = tmpHome('id-operator-real'), rg = (a: string[]): { status: number | null; stdout: string; stderr: string } => spawnSync('node', [CLI, ...a], { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME: HG }, encoding: 'utf8' });
  const g = JSON.parse(rg(['init', '--no-recovery']).stdout) as { did: string }, gb = { ...body, sub: g.did }, ga = { body: gb, sig: sign(op.secret, gb) };
  const gi = rg(['add-issuer', JSON.stringify(op.genesis)]), gadd = rg(['add-attestation', JSON.stringify(ga)]), gw = JSON.parse(rg(['whoami']).stdout || '{}') as { operator?: string }, grot = rg(['rotate']);
  ok('a genuine operator attestation, its issuer stored first: stored; whoami names that operator; rotate refused (rotate_worker)',
    gi.status === 0 && gadd.status === 0 && gw.operator === op.did && grot.status !== 0 && grot.stderr.includes('rotate_worker'), gadd.stderr + JSON.stringify(gw) + grot.stderr);
  rmSync(HW, { recursive: true, force: true }); rmSync(HG, { recursive: true, force: true });
}

// ── whoami ────────────────────────────────────────────────────────────────────────────────
const me = JSON.parse(run('whoami')) as { did: string; genesis: Genesis; chain: string[] };
ok('whoami prints the DID of the genesis it prints', me.did === did(me.genesis) && me.did === created.did);

// ── sign-challenge ────────────────────────────────────────────────────────────────────────
const challenge = { v: 'sigelo/0', typ: 'challenge', did: me.did, ctx: CTX, nonce: 'z3vQB7B6MrGQZaxCuFg4oh' };
const signed = JSON.parse(run('sign-challenge', JSON.stringify(challenge))) as { did: string; sig: string };
ok('challenge signature verifies under the genesis key', verifySig(me.genesis.key, challenge, signed.sig));
ok('refuses a challenge naming another DID',
  fails('sign-challenge', JSON.stringify({ ...challenge, did: did(world.genesis) })).includes('not this identity'));
ok('refuses a non-challenge body (a rotation)',
  fails('sign-challenge', JSON.stringify({ v: 'sigelo/0', typ: 'rotation', id: me.did, next: did(world.genesis), iat: now, reason: 'voluntary' }))
    .includes('not "challenge"'));
ok('refuses an attestation body', fails('sign-challenge', JSON.stringify({ typ: 'attestation', did: me.did })).includes('not "challenge"'));

// ── issuer + attestation ──────────────────────────────────────────────────────────────────
const attestation = attest({
  secret: world.secret, iss: world.did, sub: me.did, iat: now - 60, exp: now + 30 * 86400,
  ctx: CTX, admission: 'invite', admission_by: world.did, claims: { runs: 412, standing: 'operator' },
});
ok('add-attestation refuses a malformed body',
  fails('add-attestation', JSON.stringify({ body: { ...attestation.body, admission: 'vibes' }, sig: attestation.sig })).includes('admission'));
ok('add-attestation refuses one about someone else',
  fails('add-attestation', JSON.stringify({ body: { ...attestation.body, sub: world.did }, sig: attestation.sig })).includes('not a DID of this identity'));
run('add-issuer', JSON.stringify(world.genesis));
run('add-attestation', JSON.stringify({ ...attestation, now: now * 1000, now_utc: 'stray' })); // a router's clock beside it: not stored (SPEC §3.1)
// SPEC §3: a file that is not valid UTF-8 is refused whole (fatal decode), as the Go verifier
// refuses it, instead of becoming U+FFFD and failing only one signature later.
{
  const bad = join(HOME, 'bad-utf8.json');
  const bytes = Buffer.from(JSON.stringify(attestation).replace('"operator"', '"@@"'));
  bytes[bytes.indexOf(0x40)] = 0xff; bytes[bytes.indexOf(0x40)] = 0xfe;
  writeFileSync(bad, bytes);
  ok('add-attestation refuses a file with invalid UTF-8, naming it', fails('add-attestation', bad).includes('invalid UTF-8 in document'));
}
// ── forget-issuer: the holder drops a retired issuer (SPEC §5, out-of-band notice) ─────────
{
  const old = keygen({ recovery: new Uint8Array(32) });
  run('add-issuer', JSON.stringify(old.genesis));
  run('add-attestation', JSON.stringify(attest({ secret: old.secret, iss: old.did, sub: me.did, iat: now - 60, exp: now + 86400, ctx: 'retired.test', admission: 'open', claims: {} })));
  const f = JSON.parse(run('forget-issuer', old.did)) as { removed: number; attestations: number; issuers: string[] };
  ok('forget-issuer drops that issuer\'s attestation and genesis, keeps the other', f.removed === 1 && f.attestations === 1 && f.issuers.join() === world.did);
  ok('forget-issuer of an unknown DID removes nothing', (JSON.parse(run('forget-issuer', old.did)) as { removed: number }).removed === 0);
  ok('forget-issuer refuses a malformed DID', fails('forget-issuer', 'did:sigelo:nope').includes('not a did:sigelo'));
}

// ── bundle ────────────────────────────────────────────────────────────────────────────────
const first = JSON.parse(run('bundle')) as Bundle;
ok('bundle carries the issuer genesis', first.issuers.length === 1 && did(first.issuers[0]!) === world.did);
ok('bundle carries the attestation, body and sig only', first.attestations.length === 1 && Object.keys(first.attestations[0]!).join() === 'body,sig');

// ── monero: the treasury is VIEW-ONLY here ───────────────────────────────────────────────
// A root derived in-test, exactly as the air-gapped box would (MONERO.md §2); only the
// `agent.treasury` projection of it — view key, public spend key, address — crosses over.
const hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
const S = new Uint8Array(32).fill(0x11);
const d = deriveRoot(S, 'stagenet');
const view = { net: 'stagenet', view_key: hex(d.treasury.a), public_spend_key: hex(d.treasury.B), address: d.treasury.address };

ok('wallet-set refuses a blob carrying a spend key',
  fails('wallet-set', JSON.stringify({ ...view, spend_key: hex(d.treasury.b) })).includes('SPEND key'));
ok('wallet-set refuses the operator/air-gapped spelling too',
  fails('wallet-set', JSON.stringify({ ...view, b: hex(d.treasury.b) })).includes('SPEND key'));
ok('wallet-set refuses an unknown field', fails('wallet-set', JSON.stringify({ ...view, restore_height: '1' })).includes('unknown field'));
ok('wallet-set refuses restore_height, as a number too, and says where a restore height lives (the keeper\'s wallet-restore)',
  ((e) => e.includes('unknown field') && e.includes('sigelo-spend wallet-restore') && e.includes('--restore-date'))(fails('wallet-set', JSON.stringify({ ...view, restore_height: 3000000 }))));
ok('wallet-set: any other unknown field gets no restore-height hint', !fails('wallet-set', JSON.stringify({ ...view, colour: 'red' })).includes('wallet-restore'));
ok('wallet-set refuses an address the keys do not produce',
  fails('wallet-set', JSON.stringify({ ...view, address: d.allowance.address })).includes('does not match the keys'));
ok('wallet-set refuses a net the address contradicts',
  fails('wallet-set', JSON.stringify({ ...view, net: 'mainnet' })).includes('net says mainnet'));
const installed = JSON.parse(run('wallet-set', JSON.stringify(view))) as { net: string; address: string };
ok('wallet-set installs the view-only treasury', installed.address === d.treasury.address && installed.net === 'stagenet');
// The whole point of the refusals above: this string must not exist anywhere in the file.
ok('the identity file holds no spend key', !readFileSync(path, 'utf8').includes(hex(d.treasury.b)));

// ── bind (SPEC §6) ────────────────────────────────────────────────────────────────────────
const binding = JSON.parse(run('bind')) as Binding;
ok('binding names this DID, method monero and the BASE address',
  binding.body.id === me.did && binding.body.method === 'monero' && binding.body.addr === d.treasury.address);
ok('binding carries a view-mode SigV2 sig_addr', binding.sig_addr?.startsWith('SigV2') === true);
ok('binding sig_id verifies under the genesis key', verifySig(me.genesis.key, binding.body, binding.sig_id));
// Each CLI call reads its own clock, so a freshly minted `iat` can be a second past the `now`
// this test captured at startup — and `iat <= now` would then be false. Verify at the later of
// the two; `now` is a parameter precisely so this is a choice and not a race (CLAUDE.md).
const at = (...iats: number[]): number => Math.max(now, ...iats);
const bound = JSON.parse(run('bundle')) as Bundle;
const boundResult = verify(bound as never, at(binding.body.iat));
ok('bundle now carries the binding and it is PROVEN (§6.1)',
  boundResult.bindings.length === 1 && boundResult.bindings[0]!.proof === 'proven' && boundResult.rejected.bindings === 0);

// ── receive (MONERO.md §3) ────────────────────────────────────────────────────────────────
const got = [1, 2, 3].map(() => JSON.parse(run('receive')) as { account: number; index: number; address: string });
ok('receive hands out three distinct subaddresses', new Set(got.map((g) => g.address)).size === 3);
ok('receive reproduces subaddress(a, B, 0, 1..3), starting at 1 because (0,0) is the base address',
  got.every((g, i) => g.account === 0 && g.index === i + 1 &&
    g.address === subaddress({ a: d.treasury.a, B: d.treasury.B, major: 0, minor: i + 1, net: 'stagenet' })));
ok('a receive address is a stagenet SUBaddress', decodeAddress(got[0]!.address).kind === 'subaddress' && decodeAddress(got[0]!.address).net === 'stagenet');
ok('receive on another account starts at 0', (JSON.parse(run('receive', '--account', '1')) as { account: number; index: number }).index === 0);
// Past the default lookahead a RESTORED wallet does not scan the index, so money sent there
// is invisible until that is fixed by hand (wallet2.cpp:131). Warn, on stderr, do not refuse.
const bumped = JSON.parse(readFileSync(path, 'utf8')) as { monero: { next_minor: Record<string, number> } };
bumped.monero.next_minor['0'] = 201;
writeFileSync(path, JSON.stringify(bumped));
const past = spawnSync('node', [CLI, 'receive'], { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME }, encoding: 'utf8' });
ok('receive warns past the 200 lookahead but still hands out the address',
  past.status === 0 && past.stderr.includes('lookahead') && (JSON.parse(past.stdout) as { index: number }).index === 201);
// `load -> receive -> save` is a read-modify-write of one counter, and moadim runs its sidecar
// as a CLI it may invoke more than once at a time. Two payers handed ONE subaddress can link
// each other (MONERO.md §3), so the four racing runs below must get four different indices.
const racing = await Promise.all([0, 1, 2, 3].map(() => new Promise<{ stdout: string; stderr: string; code: number | null }>((resolve) => {
  const child = spawn('node', [CLI, 'receive', '--account', '2'], { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME } });
  let stdout = '', stderr = '';
  child.stdout.on('data', (c: Buffer) => { stdout += String(c); });
  child.stderr.on('data', (c: Buffer) => { stderr += String(c); });
  child.on('close', (code) => { resolve({ stdout, stderr, code }); });
})));
// a racer that died says why (exit code and stderr) instead of failing the JSON parse below
ok('four concurrent receives all exit 0 with output', racing.every((r) => r.code === 0 && r.stdout.trim() !== ''),
  racing.map((r) => `${r.code}: ${r.stderr.trim().split('\n').at(-1) ?? ''}`).join(' | '));
const raced = racing.map((o) => (o.stdout.trim() ? JSON.parse(o.stdout) : { index: -1, address: '' }) as { index: number; address: string });
ok('four concurrent receives hand out four distinct subaddresses',
  new Set(raced.map((r) => r.index)).size === 4 && new Set(raced.map((r) => r.address)).size === 4,
  JSON.stringify(raced.map((r) => r.index)));

// A race: only `receive` once took the lock. A `bind` that loaded before a
// `receive` saved wrote the old counter back, and the next `receive` handed the same
// subaddress out again. Hold the lock exactly as a racing `receive` holds it, start `bind`
// and `wallet-set`, bump the counter while they are (or are not) waiting, then release.
{
  const lock = `${path}.lock`;
  writeFileSync(lock, '', { flag: 'wx' });
  const start = (...args: string[]): { exited: () => boolean; done: Promise<number | null> } => {
    const c = spawn('node', [CLI, ...args], { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME }, stdio: 'ignore' });
    return { exited: () => c.exitCode !== null, done: new Promise((r) => { c.on('close', r); }) };
  };
  const racers = [start('bind'), start('wallet-set', JSON.stringify(view)), start('add-issuer', JSON.stringify(world.genesis))];
  await new Promise((r) => { setTimeout(r, 1200); }); // CLI start-up is ~0.3 s; the lock waits 2.5 s
  const waiting = racers.every((r) => !r.exited());
  const store = load(path);
  const won = receive(store, 2); // the `receive` that holds the lock
  save(path, store);
  rmSync(lock);
  const codes = await Promise.all(racers.map((r) => r.done));
  const next = JSON.parse(run('receive', '--account', '2')) as { index: number };
  ok('bind, wallet-set and add-issuer wait for the lock', waiting && codes.every((c) => c === 0), `waiting ${waiting}, exit codes ${codes}`);
  ok('so a counter bumped under the lock survives them: no subaddress handed out twice', next.index === won.index + 1, `held ${won.index}, next ${next.index}`);
}

// ── invoice / verify-invoice (SPEC §6.3) ──────────────────────────────────────────────────
const bundleFile = join(HOME, 'bound.json');
writeFileSync(bundleFile, JSON.stringify(bound));
const inv = JSON.parse(run('invoice', '--addr', got[0]!.address, '--amount', '150000000000', '--memo', 'one run')) as
  { body: { v: string; typ: string; did: string; method: string; addr: string; iat: number; exp: number; nonce: string; amount?: string; memo?: string }; sig: string };
ok('invoice is signed by the identity key', verifySig(me.genesis.key, inv.body, inv.sig));
ok('invoice names this DID, the subaddress, and amount as a STRING (no floats, SPEC §3)',
  inv.body.did === me.did && inv.body.addr === got[0]!.address && inv.body.amount === '150000000000' && inv.body.memo === 'one run');
ok('invoice ttl defaults to 24h', inv.body.exp - inv.body.iat === 86400);
const verdict = JSON.parse(run('verify-invoice', JSON.stringify(inv), '--bundle', bundleFile)) as
  { did: string; current: boolean; binding: { addr: string; proof: string }; net: string; amount: string | null };
ok('verify-invoice accepts it against the bundle whose binding anchors it',
  verdict.did === me.did && verdict.current && verdict.binding.proof === 'proven' &&
  verdict.binding.addr === d.treasury.address && verdict.net === 'stagenet' && verdict.amount === '150000000000');

ok('invoice refuses the base address', fails('invoice', '--addr', d.treasury.address).includes('standard address'));
ok('invoice refuses a subaddress of another network',
  fails('invoice', '--addr', subaddress({ a: d.treasury.a, B: d.treasury.B, major: 0, minor: 1, net: 'mainnet' })).includes('mainnet address'));
ok('invoice refuses a non-integer amount', fails('invoice', '--addr', got[1]!.address, '--amount', '0.15').includes('atomic units'));
// THREAT-MODEL §4: `--addr` is a string this process was handed, and a payer pays what the
// invoice names. A well-formed stagenet subaddress of SOMEONE ELSE'S wallet must not get the
// identity key's signature — that would hand them the money, and a coin does not rotate back.
const theirs = deriveRoot(new Uint8Array(32).fill(0xAA), 'stagenet');
const foreignSub = subaddress({ a: theirs.treasury.a, B: theirs.treasury.B, major: 0, minor: 1, net: 'stagenet' });
ok('invoice refuses a subaddress this wallet never handed out',
  fails('invoice', '--addr', foreignSub).includes('not a subaddress this wallet has handed out'));
ok('verify-invoice refuses without a bundle', fails('verify-invoice', JSON.stringify(inv)).includes('--bundle'));

// `now` is a parameter, never a clock read (CLAUDE.md), so expiry is testable without waiting.
const refused = (i: unknown, t: number): string => {
  try {
    verifyInvoice(i, bound as never, t);
    return '';
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
};
ok('an expired invoice is refused', refused(inv, inv.body.exp).includes('expired or not yet valid'));
ok('a tampered invoice is refused', refused({ body: { ...inv.body, amount: '1' }, sig: inv.sig }, at(inv.body.iat)).includes('signature does not verify'));
ok('an invoice naming a DID the bundle does not describe is refused',
  refused({ body: { ...inv.body, did: world.did }, sig: inv.sig }, at(inv.body.iat)).includes('not a node of the bundle'));
// A well-signed invoice for the right wallet on the WRONG network: §6.2 warns that the
// signature hash does not cover the network prefix, so only this check catches it.
const secret = Uint8Array.from(Buffer.from((JSON.parse(readFileSync(path, 'utf8')) as { secret: string }).secret, 'hex'));
const foreign = { ...inv.body, addr: subaddress({ a: d.treasury.a, B: d.treasury.B, major: 0, minor: 1, net: 'mainnet' }) };
ok('verify-invoice refuses an addr on another network', refused({ body: foreign, sig: sign(secret, foreign) }, at(inv.body.iat)).includes('the bound wallet is stagenet'));
// MONERO.md §4: an invoice names a SUBaddress. A well-signed one naming a standard address —
// here the bound base address itself — is refused, as sigelo-spend refuses it.
const standard = { ...inv.body, addr: d.treasury.address };
ok('verify-invoice refuses an invoice naming a standard address', refused({ body: standard, sig: sign(secret, standard) }, at(inv.body.iat)).includes('an invoice names a subaddress'));

// ── rotate ────────────────────────────────────────────────────────────────────────────────
ok('rotate refuses a recovery rotation in the agent runtime', fails('rotate', '--recovery').includes('voluntary rotations only'));
const rotated = JSON.parse(run('rotate')) as { did: string; chain: string[] };
ok('rotation produces a 2-node chain', rotated.chain.length === 2 && rotated.chain[0] === me.did && rotated.did !== me.did);
// Bind again under the new key. The CLI keeps one binding per method — a stale one names an
// address nobody watches — so the old one is put back by hand here to check the protocol
// rule: a binding whose `id` is a RETIRED DID is still accepted while that DID is in the chain.
const binding2 = JSON.parse(run('bind')) as Binding;
ok('bind after rotation names the new DID', binding2.body.id === rotated.did && binding2.body.addr === d.treasury.address);
const store = JSON.parse(readFileSync(path, 'utf8')) as { bindings: Binding[] };
ok('bind replaced the binding for its method rather than appending', store.bindings.length === 1);
store.bindings = [binding, binding2];
writeFileSync(path, JSON.stringify(store));
const second = JSON.parse(run('bundle')) as Bundle;
ok('bundle root is still the ORIGINAL genesis', did(second.genesis) === me.did);
ok('the attestation still names the old DID', second.attestations[0]!.body.sub === me.did);

// ── the library's own verifier ────────────────────────────────────────────────────────────
const T = at(binding.body.iat, binding2.body.iat); // the whole bundle, at a clock no earlier than its newest iat
const result = verify(second as never, T);
ok('verify: current DID is the rotated one', result.did === rotated.did);
ok('verify: chain is 2 nodes', result.chain.length === 2);
ok('verify: recovery commitment carried forward', result.recovery === created.genesis.recovery);
ok('verify: attestation grouped under the world DID', result.attestations[world.did]?.length === 1);
ok('verify: nothing rejected', result.rejected.attestations === 0 && result.rejected.bindings === 0);
ok('verify: both bindings proven, the old one under the retired DID',
  result.bindings.length === 2 && result.bindings.every((b) => b.proof === 'proven') &&
  result.bindings[0]!.body.id === me.did && result.bindings[1]!.body.id === rotated.did);

// ── a RETIRED key must not name a payment address (THREAT-MODEL §2.4, §3.6) ───────────────
// `secret` above is the pre-rotation key. An attacker holding it signs a structurally perfect
// invoice for a wallet of their own; every other check passes — the DID is in the chain, the
// bundle has a proven binding, the networks agree — so only the current-DID check refuses it.
const stale = { ...inv.body, did: me.did, addr: foreignSub, iat: T - 60, exp: T + 3600 };
const staleVerdict = ((): string => {
  try {
    verifyInvoice({ body: stale, sig: sign(secret, stale) }, second as never, T);
    return '';
  } catch (e) { return e instanceof Error ? e.message : String(e); }
})();
ok('verify-invoice refuses an invoice signed by the ROTATED-AWAY key', staleVerdict.includes('ROTATED AWAY'), staleVerdict || 'ACCEPTED IT');

// ── cross-check with the Go reference ─────────────────────────────────────────────────────
// Same bytes, a second implementation: if these disagree, one of them is wrong (SPEC §10).
// `go run ./cmd/sigelo-verify` from go/ is the verifier exactly as a user runs it; a prebuilt
// go/sigelo-verify is used instead when present (CI builds it statically first).
const bundlePath = join(HOME, 'bundle.json');
writeFileSync(bundlePath, JSON.stringify(second));
const GO = join(PROTO ?? '/nonexistent', 'go');
const built = join(GO, 'sigelo-verify');
const hasGo = PROTO !== null && spawnSync('go', ['version'], { encoding: 'utf8' }).status === 0;
const [cmd, args] = existsSync(built)
  ? [built, [bundlePath, '--now', String(T)]]
  : ['go', ['run', './cmd/sigelo-verify', bundlePath, '--now', String(T)]];
if (!existsSync(built) && !hasGo) {
  console.log(`SKIP go cross-check — ${PROTO ? '`go` is not on PATH and go/sigelo-verify is not built; install Go to run it' : 'no go/ (SIGELO_PROTOCOL_DIR=<a checkout of csigelo/sigelo>)'}`);
} else {
  const run = spawnSync(cmd, args, { cwd: GO, encoding: 'utf8' });
  if (run.status !== 0) ok('go cross-check ran and accepted the bundle', false, `${run.error ?? ''}${run.stderr}`.trim().split('\n').slice(-2).join(' '));
  else {
    const ref = JSON.parse(run.stdout) as { did: string; chain: string[]; recovery: string;
      attestations: Record<string, unknown[]>; rejected: Record<string, number>;
      bindings: { body: { id: string; method: string; addr: string }; proof: string }[] };
    console.log(`go: ${run.stdout.trim().slice(0, 200)}…`);
    ok('go: same current DID', ref.did === result.did);
    ok('go: same chain', JSON.stringify(ref.chain) === JSON.stringify(result.chain));
    ok('go: same recovery commitment', ref.recovery === result.recovery);
    ok('go: same issuer accepted', Object.keys(ref.attestations).length === 1 && Object.keys(ref.attestations)[0] === world.did);
    ok('go: nothing rejected', ref.rejected['attestations'] === 0 && ref.rejected['bindings'] === 0);
    // The Monero SigV2 signature made here with the view key, checked by a second implementation.
    ok('go: both monero bindings proven, same addr',
      ref.bindings.length === 2 && ref.bindings.every((b) => b.proof === 'proven' && b.body.method === 'monero' && b.body.addr === d.treasury.address) &&
      JSON.stringify(ref.bindings.map((b) => b.body.id)) === JSON.stringify(result.bindings.map((b) => b.body.id)));
  }
}

// ── adopt: a key this process did not make (a keeper's POST /delegate, then a recovery) ────
// The keeper mints agent 3's identity from K_0 of a throwaway root; the subagent adopts the
// /delegate answer; a world attests it; a thief with the key forks it twice; the Owner runs
// `sigelo-offline recover` from the last honest node; the subagent adopts the rotation.
{
  const idFile = join(HOME, 'delegate.local.json');
  const at2 = (...args: string[]): string => execFileSync('node', [CLI, ...args],
    { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME, SIGELO_IDENTITY: idFile }, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  const at2In = (input: string, ...args: string[]): string => execFileSync('node', [CLI, ...args],
    { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME, SIGELO_IDENTITY: idFile }, encoding: 'utf8', input, stdio: ['pipe', 'pipe', 'pipe'] });
  const at2Fails = (input: string, ...args: string[]): string => { try { at2In(input, ...args); return ''; } catch (e) { return String((e as { stderr?: string }).stderr ?? ''); } };
  const words = newRoot(), S = rootFromMnemonic(words), K0 = keeperRoot(S, 0);
  const seed = agentIdentitySeed(K0, 3, 0), hex = (b: Uint8Array): string => Buffer.from(b).toString('hex');
  const minted = keygen({ seed, recovery: recoveryCommitment(S) });
  const answer = { name: 'sub', account: 3, address: '5…', did: minted.did, genesis: minted.genesis, identity_seed_hex: hex(seed),
    url: 'http://127.0.0.1:1', token: 'tok-secret-shown-once', shown_once: '…', fund: null };
  ok('adopt refuses a seed that is not the genesis key',
    at2Fails(JSON.stringify({ ...answer, identity_seed_hex: hex(agentIdentitySeed(K0, 4, 0)) }), 'adopt', '-').includes('does not produce'));
  ok('adopt refuses a did that is not the genesis DID', at2Fails(JSON.stringify({ ...answer, did: me.did }), 'adopt', '-').includes('is not the DID'));
  ok('adopt wrote nothing on refusal', !existsSync(idFile));
  const adopted = JSON.parse(at2In(JSON.stringify(answer), 'adopt', '-')) as { did: string };
  const f = JSON.parse(readFileSync(idFile, 'utf8')) as Record<string, unknown>;
  ok('adopt takes the whole /delegate answer: same DID, init\'s file format, 0600, no token',
    adopted.did === minted.did && JSON.stringify(Object.keys(f)) === JSON.stringify(['v', 'secret', 'genesis', 'rotations', 'attestations', 'issuers']) &&
    f['secret'] === hex(seed) && (!posixModes || (statSync(idFile).mode & 0o777) === 0o600) && !readFileSync(idFile, 'utf8').includes('tok-secret'));
  ok('adopt refuses to overwrite without --force', at2Fails(JSON.stringify(answer), 'adopt', '-').includes('refusing to overwrite'));
  at2In(JSON.stringify(answer), 'adopt', '-', '--force');
  ok('adopt --force replaces it, the old identity kept as <file>.bak first (THREAT-MODEL §2.11a)', JSON.parse(at2('whoami')).did === minted.did && existsSync(`${idFile}.bak`) && did((JSON.parse(readFileSync(`${idFile}.bak`, 'utf8')) as { genesis: Genesis }).genesis) === adopted.did);
  const att = attest({ secret: world.secret, iss: world.did, sub: minted.did, iat: now - 60, exp: now + 86400, ctx: CTX, admission: 'open', claims: { n: 1 } });
  at2In(JSON.stringify(world.genesis), 'add-issuer', '-');
  at2In(JSON.stringify(att), 'add-attestation', '-');
  // The adopted identity signs challenges like an init'ed one.
  const ch = { v: 'sigelo/0', typ: 'challenge', did: minted.did, ctx: CTX, nonce: 'zAdopt' };
  ok('adopted identity signs a challenge under the minted key', verifySig(minted.genesis.key, ch, (JSON.parse(at2(`sign-challenge`, JSON.stringify(ch))) as { sig: string }).sig));
  // The compromised agent rotates voluntarily (its file now has a 2-node chain the thief shares),
  // and the thief forks from the genesis too. The Owner recovers from the genesis.
  at2('rotate');
  const thief: Rotation[] = [1, 2].map((x) => rotate({ genesis: minted.genesis, next_genesis: keygen({ seed: new Uint8Array(32).fill(x), recovery: minted.genesis.recovery }).genesis, iat: now + 5, reason: 'voluntary', secret: seed, next_secret: new Uint8Array(32).fill(x) }));
  const gFile = join(HOME, 'honest-genesis.json'), recFile = join(HOME, 'recovery.local.json');
  writeFileSync(gFile, JSON.stringify(minted.genesis));
  const rec = spawnSync('node', [sigeloFile('dist/offline.js'), 'recover', '--genesis', gFile, '-', '--agent', '3', '--n', '1', '--iat', String(now)], { input: words, encoding: 'utf8' });
  ok('sigelo-offline recover signs from the honest genesis', rec.status === 0, rec.stderr);
  writeFileSync(recFile, rec.stdout);
  const r = JSON.parse(rec.stdout) as { did: string; rotation: Rotation; identity_seed_hex: string };
  const foreign = keygen({ seed: new Uint8Array(32).fill(9), recovery: minted.genesis.recovery });
  ok('adopt --rotation refuses a rotation that is not from this chain',
    at2Fails('', 'adopt', '--rotation', JSON.stringify({ ...r, rotation: rotate({ genesis: foreign.genesis, next_genesis: r.rotation.next_genesis, iat: now, reason: 'voluntary', secret: foreign.secret, next_secret: Buffer.from(r.identity_seed_hex, 'hex') }) })).includes('not a DID of this identity'));
  // §7 sig_next: the envelope is carried whole, so verify() sees the countersignature or its absence.
  const { sig_next: _sn, ...bare } = r.rotation;
  ok('adopt --rotation refuses a rotation without sig_next',
    at2Fails('', 'adopt', '--rotation', JSON.stringify({ ...r, rotation: bare })).includes('missing sig_next'));
  ok('adopt --rotation refuses a rotation whose sig_next is not the new key\'s',
    at2Fails('', 'adopt', '--rotation', JSON.stringify({ ...r, rotation: { ...r.rotation, sig_next: sign(foreign.secret, r.rotation.body) } })).includes('does not follow'));
  ok('adopt --rotation refuses a seed that is not the new key',
    at2Fails('', 'adopt', '--rotation', JSON.stringify({ ...r, identity_seed_hex: hex(seed) })).includes('does not produce'));
  ok('adopt --rotation refuses a voluntary rotation from a retired node (a fork)',
    at2Fails('', 'adopt', '--rotation', JSON.stringify({ rotation: thief[0], identity_seed_hex: hex(new Uint8Array(32).fill(1)) })).includes('is a fork'));
  const after = JSON.parse(at2('adopt', '--rotation', recFile)) as { did: string; chain: string[] };
  ok('adopt --rotation (a file): the head is the recovered DID, the compromised rotation dropped, chain of two',
    after.did === r.did && JSON.stringify(after.chain) === JSON.stringify([minted.did, r.did]));
  ok('adopt --rotation refuses the same rotation twice', at2Fails('', 'adopt', '--rotation', recFile).includes('already in this chain'));
  const rb = JSON.parse(at2('bundle')) as Bundle;
  const withThief = { ...rb, rotations: [...thief, ...rb.rotations] };
  const rv = verify(withThief as never, now + 10);
  ok('recovered bundle + thief\'s fork: recovery wins, chain of two, the old attestation still counts',
    rv.did === r.did && rv.chain.length === 2 && rv.attestations[world.did]?.length === 1 && rv.rejected.attestations === 0);
  const recovered = JSON.parse(readFileSync(idFile, 'utf8')) as { secret: string };
  ok('the identity file now holds the recovered secret', recovered.secret === r.identity_seed_hex);
  const p2 = join(HOME, 'recovered-bundle.json');
  writeFileSync(p2, JSON.stringify(withThief));
  if (!existsSync(built) && !hasGo) console.log('SKIP go cross-check of the recovered bundle');
  else {
    const g = spawnSync(existsSync(built) ? built : 'go', existsSync(built) ? [p2, '--now', String(now + 10)] : ['run', './cmd/sigelo-verify', p2, '--now', String(now + 10)], { cwd: GO, encoding: 'utf8' });
    const gr = g.status === 0 ? JSON.parse(g.stdout) as { did: string; chain: string[]; attestations: Record<string, unknown[]> } : null;
    ok('go: recovered bundle, same DID and chain, thief fork not followed, attestation counted',
      gr !== null && gr.did === rv.did && JSON.stringify(gr.chain) === JSON.stringify(rv.chain) && gr.attestations[world.did]?.length === 1, g.stderr);
  }
}

{
  // The lease: a verb that writes the identity refuses while a live watch/host (or page) holds its pid lock; reads go on;
  // --force passes from outside the holder, never from a process under it, never for init or adopt; a dead pid does not block.
  const HL = tmpHome('id-lease'), f = join(HL, 'lease.json'), lock = join(HL, 'lease.ui.pid');
  const rl = (...a: string[]): { status: number | null; stdout: string; stderr: string } => spawnSync('node', [CLI, ...a, '--identity', f], { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME: HL }, encoding: 'utf8' });
  const made = JSON.parse(rl('init', '--no-recovery').stdout) as { did: string; genesis: Genesis };
  // The holder: a live process that is not this test (an ancestor of the CLI children).
  const holder = spawn('node', ['-e', 'setTimeout(() => {}, 600000)', 'sigelo-agent'], { stdio: 'ignore' }), hp = holder.pid!;
  try {
    writeFileSync(lock, `${hp} watch`);
    const before = readFileSync(f, 'utf8'), r = rl('rotate');
    ok('lease: rotate beside a live watch/host: exit 4, identity_in_use, the pid and the file named, no --force hint, the file unchanged',
      r.status === 4 && r.stderr.includes(`identity_in_use: rotate: sigelo-agent watch/host (pid ${hp}) holds ${f}: stop it first\n`) && !r.stderr.includes('--force') && readFileSync(f, 'utf8') === before, r.stderr);
    const w = keygen({ recovery: null });
    const refused = [['add-issuer', JSON.stringify(w.genesis)], ['forget-issuer', w.genesis.key], ['keys', 'unwrap', '--plain'], ['seal'], ['adopt', '--rotation', '{}'], ['attest', '--subject', made.did, '--ctx', 'x.test', '--claims', '{}'], ['bind'], ['wallet-set', '{}'], ['recover', '--recovery-key', f]].map((a) => [a[0], rl(...a).status] as const);
    ok('…and every other verb that writes it: exit 4 (add-issuer, forget-issuer, keys unwrap, seal, adopt, attest, bind, wallet-set, recover)', refused.every(([, st]) => st === 4) && readFileSync(f, 'utf8') === before, JSON.stringify(refused));
    const ia = [rl('init', '--no-recovery', '--force'), rl('adopt', JSON.stringify({ identity_seed_hex: '11'.repeat(32), genesis: w.genesis }), '--force')];
    ok('…init --force and adopt --force: still exit 4 (their --force overwrites, it never passes the lease), the file unchanged', ia.every((x) => x.status === 4 && !x.stderr.includes('--force')) && readFileSync(f, 'utf8') === before, ia.map((x) => x.stderr).join(''));
    const reads = [['whoami'], ['keys', 'status'], ['bundle'], ['sign-challenge', JSON.stringify({ v: 'sigelo/0', typ: 'challenge', did: made.did, ctx: 'x.test', nonce: 'zLeaseNonce0000000000' })]].map((a) => [a[0], rl(...a).status] as const);
    ok('…the reads beside it are not refused (whoami, keys status, bundle, sign-challenge)', reads.every(([, st]) => st === 0), JSON.stringify(reads));
    writeFileSync(lock, String(hp));
    const ui = rl('rotate');
    ok('…a page\'s lock too: exit 4, named as ui', ui.status === 4 && ui.stderr.includes(`sigelo-agent ui (pid ${hp}) holds`), ui.stderr);
    if (process.platform === 'linux') {
      // The holder is this test, an ancestor of the CLI child: a model's shell under a host. --force is refused there.
      writeFileSync(lock, `${process.pid} watch`);
      const here = rl('rotate', '--force');
      ok('…rotate --force from a process the holder started (its child): exit 4, identity_in_use_here, the file unchanged',
        here.status === 4 && here.stderr.includes(`identity_in_use_here: rotate: this runs under sigelo-agent watch/host (pid ${process.pid})`) && readFileSync(f, 'utf8') === before, here.stderr);
    } else console.log('SKIP identity_in_use_here (parent pids are read on Linux only)');
    writeFileSync(lock, `${hp} watch`);
    const forced = rl('rotate', '--force');
    ok('…rotate --force from outside it: rotated', forced.status === 0 && (JSON.parse(forced.stdout || '{}') as { chain?: string[] }).chain?.length === 2, forced.stderr);
  } finally { holder.kill(); }
  const dead = spawnSync('node', ['-e', 'process.stdout.write(String(process.pid))'], { encoding: 'utf8' }).stdout;
  writeFileSync(lock, `${dead} watch`);
  const stale = rl('rotate');
  ok('…a lock whose pid is gone does not block: rotated', stale.status === 0 && (JSON.parse(stale.stdout || '{}') as { chain?: string[] }).chain?.length === 3, stale.stderr);
  rmSync(HL, { recursive: true, force: true });
}

// --help (or -h) anywhere after any verb: that verb's usage block on stderr, exit 0, nothing run (enrol --help said `unexpected "--help"`).
{
  const { VERBS } = await import('./sigelo-agent-contact.ts');
  const own = ['ui', 'enrol', 'keeper', 'watch', 'host', 'sdk', 'device', 'group', 'transfer', 'control', 'service', 'init', 'adopt', 'whoami', 'kin', 'keys', 'seal', 'unseal',
    'sign-challenge', 'attest', 'sign-http', 'pass', 'add-issuer', 'add-attestation', 'forget-issuer', 'bundle', 'rotate', 'wallet-set', 'bind', 'receive', 'invoice', 'verify-invoice'];
  const HH = tmpHome('id-help'), bad: string[] = [];
  const help = (a: string[]) => spawnSync('node', [CLI, ...a], { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME: HH }, encoding: 'utf8' });
  for (const v of [...new Set([...VERBS, ...own])]) {
    const r = help([v, '--help']);
    if (r.status !== 0 || !r.stderr.includes(v) || /unexpected|not a verb|no verb|unknown flag/.test(r.stderr) || r.stdout !== '') bad.push(`${v}: exit ${r.status} ${r.stderr.slice(0, 120)}`);
  }
  const late = help(['enrol', '--finish', '-h']), sub = help(['device', 'add', '--help']);
  ok(`every verb (${VERBS.length + own.length}) answers --help with its usage block, exit 0 (${bad.join(' | ')})`, bad.length === 0);
  ok('-h, and --help after other arguments: the same, exit 0; the enrol block names enrol --finish; nothing written', late.status === 0 && late.stderr.includes('enrol --finish [--wait <s>]')
    && sub.status === 0 && sub.stderr.includes('device add --name') && !existsSync(join(HH, '.config')), late.stderr.slice(0, 200) + sub.stderr.slice(0, 200));
  ok('a word that is not a verb with --help: still "not a verb", exit 2', help(['bogus', '--help']).status === 2);
  rmSync(HH, { recursive: true, force: true });
}

// accept with an enrol code (ENROL.md "Place a worker"): one line naming init --enrol (the MCP tool: sigelo_enrol), exit 2, nothing fetched,
// no pairing tried; in every shape a model typed it: after flags, in pieces, lowercase, with dashes of another kind. A contact named enrol-bot is not one.
{
  const HE = tmpHome('id-enrol');
  const acc = (...a: string[]) => spawnSync('node', [CLI, 'accept', ...a], { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME: HE, SIGELO_RELAY: 'relay.test',
    SIGELO_RELAY_ENDPOINTS: JSON.stringify({ 'relay.test': { mqtt: 'mqtt://127.0.0.1:9', http: 'http://127.0.0.1:9' } }) }, encoding: 'utf8', timeout: 30_000 });
  const shapes: string[][] = [['ENROL-K7F3-Q9ZP'], ['--name', 'boss', 'ENROL-K7F3-Q9ZP'], ['ENROL', 'K7F3', 'Q9ZP', '--wait', '5'], ['enrol-k7f3-q9zp'], ['ENROL\u2013K7F3\u2013Q9ZP'], ['ENROLK7F3Q9ZP', '--tier', 'friend'],
    // Pasted from a chat, a phone keyboard or a link: a zero-width space, fullwidth letters, the link before it, ENROLL.
    ['ENROL-K7F3\u200b-Q9ZP'], ['\uff25\uff2e\uff32\uff2f\uff2c\uff0d\uff2b\uff17\uff26\uff13\uff0d\uff31\uff19\uff3a\uff30'], ['https://sigelo.io/enrol/ENROL-K7F3-Q9ZP'], ['ENROLL-K7F3-Q9ZP']];
  const bad = shapes.map((a) => [a, acc(...a)] as const).filter(([, r]) => !(r.status === 2 && r.stderr.trim().split('\n').length === 1 && r.stderr.includes('that is an enrol code: run init --enrol CODE')
    && r.stderr.includes('sigelo-agent init --enrol') && r.stderr.includes('nothing was fetched')));
  ok(`accept with an enrol code, ${shapes.length} shapes: exit 2, one line naming init --enrol, nothing fetched (${bad.map(([a, r]) => `${a.join(' ')}: ${r.status} ${r.stderr.slice(0, 160)}`).join(' | ')})`, bad.length === 0);
  ok('…and nothing written: no identity, state or contact store', !existsSync(join(HE, '.config')));
  const named = acc('K7F3-Q9ZP', '--name', 'enrol-bot', '--wait', '1');
  ok('a pairing code with a contact named enrol-bot: not taken for an enrol code', !named.stderr.includes('enrol code'), named.stderr);
  rmSync(HE, { recursive: true, force: true });
}

console.log(`HOME was ${HOME}`);
done(import.meta.filename);
