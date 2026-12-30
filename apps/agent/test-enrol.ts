// SPDX-License-Identifier: AGPL-3.0-only
// Enrolment end to end (ENROL.md, apps/contact/enrol.mjs): worker i derived from the operator's seed.
// HOMEs as machines, one loopback relay in this process behind a recording proxy, so every byte a
// client sends the relay is kept: the operator makes its keeper root from 25 words on stdin, enrols
// worker 0 on a server (`enrol --wait` / `init --enrol`), the server ends up as the DID derived
// directly from the same root, the temporary DID is gone on both sides, the code works once; worker
// 1 goes `--here` into the agents' directory and a sub-agent runs a verb on it; `--restore 0` onto a
// third machine gives the same DID; `--restore 0 --rotate` gives rotation 1 and the operator's
// contact follows. No worker key, and not K, ever reaches the relay in clear. The operator identity
// itself is the root identity of the words: `keeper --from-words` writes it (a random one in its way
// is refused, then set aside with --replace-me), gives the same DID again after a loss, refuses a
// random `rotate`, and `--rotate-me` derives rotation 1.
//   node test-enrol.ts   → ALL PASS test-enrol.ts (n ok)
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, connect, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { decodeKey, did, keygen, sign, verify } from 'sigelo';
import * as keys from 'sigelo/dist/keys.js';
import { agentIdentitySeed, identitySeed, keeperRoot, newRoot, recoveryCommitment, rootFromMnemonic } from 'sigelo/dist/keys.js';
// Monero's twelve word languages where the installed sigelo has them (0.1.25 or later); English only with 0.1.24.
const TWELVE = typeof (keys as { mnemonicLanguage?: unknown }).mnemonicLanguage === 'function';
import { CLI, done, hasRelay, NO_RELAY, ok, RELAY } from './test-helpers.ts';

if (!hasRelay()) {
  console.log(`SKIP enrol end to end: ${NO_RELAY}`);
  done(import.meta.filename);
}

// The direct derivation the server's DID must equal: keys.ts agentIdentitySeed(K_1, i, n), the
// genesis pinned as SPEC §4 allows (created fixed, nonce = SHA-256 of the raw key, 16 bytes).
const words = newRoot(), S = rootFromMnemonic(words), K = keeperRoot(S, 1), RC = recoveryCommitment(S);
const pinned = (seed: Uint8Array) => {
  const key = keygen({ seed, recovery: RC, created: '1970-01-01T00:00:00Z', nonce: new Uint8Array(16) }).key;
  return { seed, ...keygen({ seed, recovery: RC, created: '1970-01-01T00:00:00Z', nonce: new Uint8Array(createHash('sha256').update(decodeKey(key)).digest().subarray(0, 16)) }) };
};
const derived = (i: number, n: number) => pinned(agentIdentitySeed(K, i, n));
// The operator: the root identity of S, keys.ts identitySeed(S, n), pinned the same way.
const rootId = (n: number) => pinned(identitySeed(S, n));

// The relay, and a proxy in front of each of its ports that keeps every byte clients send.
const { startRelay } = await import(pathToFileURL(join(RELAY, 'server.mjs')).href) as { startRelay(o: object): Promise<{ ports: { tcp: number; http: number }; close(): Promise<void> }> };
const { relayPolicy } = await import(pathToFileURL(join(RELAY, 'allowance.mjs')).href) as { relayPolicy(ctx: unknown, o: object): unknown };
const D = mkdtempSync(join(tmpdir(), 'sigelo-moadim-enrol-'));
const relay = await startRelay({ host: 'relay.test', db: join(D, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, diskUsed: () => 0.1, log: () => {},
  // One network (loopback): each enrolment's park, fetches and spend at the grant count as lookups (relay/test/run.mjs has the brakes).
  park: { lookups: { n: 1000, window: 600 }, parks: { n: 1000, window: 3600 }, lookupsAll: { n: 8000, window: 600 } },
  policy: (ctx: unknown) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } } }) });
const seen: Buffer[] = [];
const proxy = (port: number): Promise<{ s: Server; port: number }> => new Promise((done) => {
  const s = createServer((c) => {
    const up = connect(port, '127.0.0.1');
    c.on('data', (d: Buffer) => { seen.push(Buffer.from(d)); up.write(d); });
    up.on('data', (d: Buffer) => c.write(d));
    c.on('error', () => up.destroy()); up.on('error', () => c.destroy());
    c.on('close', () => up.end()); up.on('close', () => c.end());
  });
  s.listen(0, '127.0.0.1', () => done({ s, port: (s.address() as { port: number }).port }));
});
const [pm, ph] = [await proxy(relay.ports.tcp), await proxy(relay.ports.http)];
const endpoints = JSON.stringify({ 'relay.test': { mqtt: `mqtt://127.0.0.1:${pm.port}`, http: `http://127.0.0.1:${ph.port}` } });
const env = (home: string, extra: Record<string, string> = {}): Record<string, string> => ({ PATH: process.env['PATH'] ?? '', SIGELO_KEY_PROVIDER: 'file', HOME: home, SIGELO_RELAY: 'relay.test', SIGELO_SHORT_RELAY: 'relay.test', SIGELO_RELAY_REGISTRY: 'off', SIGELO_RELAY_ENDPOINTS: endpoints, ...extra });
type Run = { status: number | null; stdout: string; stderr: string };
const cli = (home: string, args: string[], o: { onLine?: (l: string) => void; input?: string; extra?: Record<string, string> } = {}) => new Promise<Run>((resolve) => {
  const c = spawn('node', [CLI, ...args], { env: env(home, o.extra), cwd: home });
  let stdout = '', stderr = '', onLine = o.onLine;
  c.stdout.on('data', (d) => { stdout += d; if (onLine && stdout.includes('\n')) { onLine(stdout.split('\n')[0]!); onLine = undefined; } });
  c.stderr.on('data', (d) => { stderr += d; });
  c.on('close', (status) => resolve({ status, stdout, stderr }));
  c.stdin.end(o.input ?? '');
});
const verbose = (what: string, r: Run): void => { if (process.env['SIGELO_TEST_VERBOSE'] === '1') console.log(`  ${what} exit ${r.status}\n${r.stdout}${r.stderr}`.replace(/^/gm, '  | ')); };
const words4 = (s: string): string | undefined => /Check with them: (\w+ \w+ \w+ \w+)/.exec(s)?.[1];
// The operator's `enrol …` (it prints the code first) beside the machine's `init --enrol <code>`.
async function enrolOn(home: string, args: string[], machineArgs: string[] = [], machineEnv?: Record<string, string>): Promise<{ op: Run; m: Run; code: string }> {
  let code = '';
  const got = new Promise<void>((r) => { const t = setInterval(() => { if (code) { clearInterval(t); r(); } }, 50); });
  const op = cli(OP, ['enrol', ...args, '--wait', '90'], { onLine: (l) => { code = l.trim(); } });
  await Promise.race([got, op]);
  const m = await cli(home, ['init', '--enrol', code, '--wait', '90', ...machineArgs], machineEnv ? { extra: machineEnv } : {});
  const r = { op: await op, m, code };
  verbose(`enrol ${args.join(' ')}`, r.op); verbose(`init --enrol (${home})`, r.m);
  return r;
}

const OP = mkdtempSync(join(tmpdir(), 'sigelo-enrol-op-')), SRV = mkdtempSync(join(tmpdir(), 'sigelo-enrol-srv-')), THIRD = mkdtempSync(join(tmpdir(), 'sigelo-enrol-3-'));
const FOURTH = mkdtempSync(join(tmpdir(), 'sigelo-enrol-4-')), FIFTH = mkdtempSync(join(tmpdir(), 'sigelo-enrol-5-')), OTHER = mkdtempSync(join(tmpdir(), 'sigelo-enrol-x-'));
const SIXTH = mkdtempSync(join(tmpdir(), 'sigelo-enrol-6-')), SEVENTH = mkdtempSync(join(tmpdir(), 'sigelo-enrol-7-')), EIGHTH = mkdtempSync(join(tmpdir(), 'sigelo-enrol-8-'));
const NINTH = mkdtempSync(join(tmpdir(), 'sigelo-enrol-9-')), FRIEND = mkdtempSync(join(tmpdir(), 'sigelo-enrol-f-'));
const human = join(OP, '.config', 'sigelo', 'me.local.json'), agentFile = (h: string): string => join(h, '.config', 'moadim', 'sigelo.local.json');
const contactsOf = (f: string) => (JSON.parse(readFileSync(f.replace(/\.json$/, '.contacts.json'), 'utf8')) as { contacts: Record<string, { did: string; current_did: string; revoked: boolean; tier: string; tier_by?: string; name: string; enrolled?: unknown }> }).contacts;
// The operator's `contacts` verb: each contact's ours, tier and tier_by, and the lines for people.
type Listed = { did: string; ours: boolean; tier: string; tier_by: string | null };
const listOp = async (): Promise<{ list: Listed[]; stderr: string }> => {
  const r = await cli(OP, ['contacts'], { extra: { SIGELO_IDENTITY: human } });
  return { list: (JSON.parse(r.stdout || '{}') as { contacts?: Listed[] }).contacts ?? [], stderr: r.stderr };
};
try {
  const none = await cli(OP, ['enrol', '--name', 'vps']);
  ok('enrol without an operator identity: exit 2, says keeper --from-words makes it', none.status === 2 && none.stderr.includes(`no operator identity at ${human}`) && none.stderr.includes('sigelo-agent keeper --from-words'), none.stderr);
  const inAgents = await cli(OP, ['enrol', '--name', 'vps', '--identity', join(OP, '.config', 'moadim', 'sigelo.me.local.json')]);
  ok('enrol with an operator identity in the agents\' directory: refused, exit 2', inAgents.status === 2 && inAgents.stderr.includes('in the agents\' directory'), inAgents.stderr);
  // An operator identity of the old kind (a random key, `ui --recovery`) is in the way.
  const mk = spawnSync('node', [CLI, 'init', '--no-recovery'], { env: { ...env(OP), SIGELO_IDENTITY: human }, encoding: 'utf8' });
  const randomDid = (JSON.parse(mk.stdout) as { did: string }).did, opDid = rootId(0).did;
  const noKeeper = await cli(OP, ['enrol', '--name', 'vps']);
  ok('enrol without a keeper root: exit 2, says keeper --from-words', noKeeper.status === 2 && noKeeper.stderr.includes('sigelo-agent keeper --from-words'), noKeeper.stderr);

  // The keeper root, once, from the 25 words on stdin: never argv, never index 0.
  ok('keeper: words on the command line are refused, exit 2', (await cli(OP, ['keeper', '--from-words', ...words.split(' ').slice(0, 3)])).status === 2);
  ok('keeper --keeper 0: refused (the ceremony\'s agents\' keeper), exit 2', (await cli(OP, ['keeper', '--from-words', '--keeper', '0'], { input: words })).status === 2);
  const typo = await cli(OP, ['keeper', '--from-words'], { input: words.split(' ').reverse().join(' ') });
  ok('keeper: a wrong word order: refused by the checksum, exit 1, nothing written', typo.status === 1 && /checksum|mnemonic/.test(typo.stderr) && !existsSync(human.replace(/\.json$/, '.keeper.json')), typo.stderr);
  // The words in any of Monero's twelve languages; --lang names one (src/mnemonic.ts). Piped words two languages
  // both decode are refused naming both (a terminal would ask); an unknown code is a usage error.
  ok('keeper --from-words --lang pl: exit 2, naming the twelve', (await cli(OP, ['keeper', '--from-words', '--lang', 'pl'], { input: words })).status === 2);
  ok('keeper --lang without --from-words: exit 2', (await cli(OP, ['keeper', '--lang', 'de'])).status === 2);
  if (TWELVE) {
    const ambW = 'cause cause olive mobile science vague buffet atlas second foyer cuisine igloo divers igloo buffet palace atlas taxi niche vampire lion divers mobile nuance igloo';
    const amb = await cli(OP, ['keeper', '--from-words'], { input: ambW });
    ok('keeper --from-words: piped words valid in English and French: exit 1, both named with --lang, nothing written',
      amb.status === 1 && amb.stderr.includes('English (en), Français (fr)') && amb.stderr.includes('--lang en|fr') && !existsSync(human.replace(/\.json$/, '.keeper.json')), amb.stderr);
  } else {
    const de = await cli(OP, ['keeper', '--from-words', '--lang', 'de'], { input: words });
    ok('keeper --from-words --lang de with an English-only sigelo: exit 2, saying so, nothing written',
      de.status === 2 && de.stderr.includes('this protocol package has English only') && !existsSync(human.replace(/\.json$/, '.keeper.json')), de.stderr);
  }
  const kfile0 = human.replace(/\.json$/, '.keeper.json'), meDid = (): string => { const x = JSON.parse(readFileSync(human, 'utf8')) as { genesis: object; rotations: { next_genesis: object }[] }; return did((x.rotations.at(-1)?.next_genesis ?? x.genesis) as never); };
  const inWay = await cli(OP, ['keeper', '--from-words'], { input: words });
  ok('keeper --from-words over a random operator identity: exit 1, says what is lost and --replace-me, nothing written', inWay.status === 1 && inWay.stderr.includes('--replace-me')
    && inWay.stderr.includes('loses its contacts and the attestations it issued') && inWay.stderr.includes('enrolled again') && !existsSync(kfile0) && meDid() === randomDid, inWay.stderr);
  ok('keeper --replace-me without --from-words: exit 2', (await cli(OP, ['keeper', '--replace-me'])).status === 2);
  const kp = await cli(OP, ['keeper', '--from-words', '--replace-me'], { input: `${words}\n` });
  const aside = human.replace(/\.json$/, `.old-${randomDid.slice(-8)}.json`);
  ok('keeper --from-words --replace-me: the operator identity is the root identity of the words (identitySeed(S, 0), pinned), 0600; the random one set aside',
    kp.status === 0 && meDid() === opDid && (statSync(human).mode & 0o777) === 0o600 && existsSync(aside) && JSON.parse(kp.stdout).me?.did === opDid
    && (JSON.parse(readFileSync(human, 'utf8')) as { secret: string; derived: { n: number; path: string } }).secret === Buffer.from(rootId(0).seed).toString('hex')
    && JSON.parse(readFileSync(human, 'utf8')).derived.path === 'sigelo/v1/identity/ed25519/0', kp.stdout + kp.stderr);
  const kfile = human.replace(/\.json$/, '.keeper.json'), kjson = existsSync(kfile) ? readFileSync(kfile, 'utf8') : '';
  ok('keeper --from-words: K_1 beside the operator identity, 0600, the trust said', kp.status === 0 && (statSync(kfile).mode & 0o777) === 0o600 && kjson.includes(Buffer.from(K).toString('hex'))
    && JSON.parse(kp.stdout).keeper === 1 && kp.stderr.includes('whoever reads it can derive every worker under it'), kp.stderr);
  ok('the keeper file holds K, not the seed', !kjson.includes(Buffer.from(S).toString('hex')) && !kjson.includes(words.split(' ')[0]!) && JSON.parse(kjson).recovery === RC);
  ok('the keeper file records created, its UTC day (YYYY-MM-DD)', [0, 1].map((d) => new Date(Date.now() - d * 86400_000).toISOString().slice(0, 10)).includes(JSON.parse(kjson).created));
  const twice = await cli(OP, ['keeper', '--from-words'], { input: words });
  ok('keeper --from-words again: the same DID, kept, said; created unchanged', JSON.parse(readFileSync(kfile, 'utf8')).created === JSON.parse(kjson).created && twice.status === 0 && meDid() === opDid && twice.stderr.includes('is the root identity of your words') && twice.stderr.includes(': kept'), twice.stderr);
  rmSync(human);
  const back = await cli(OP, ['keeper', '--from-words'], { input: words });
  ok('the operator identity lost: keeper --from-words gives the same DID back', back.status === 0 && meDid() === opDid, back.stderr);
  {
    // The derived marker is a write too: beside a live watcher on the operator's file, keeper --from-words refuses (busy), nothing written.
    const holder = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 600000)', 'sigelo-agent'], { stdio: 'ignore' }), lk = human.replace(/\.json$/, '.ui.pid');
    try {
      const j = JSON.parse(readFileSync(human, 'utf8')) as Record<string, unknown>;
      delete j['derived'];
      writeFileSync(human, JSON.stringify(j, null, 2), { mode: 0o600 });
      writeFileSync(lk, `${holder.pid} watch`);
      const was = readFileSync(human, 'utf8'), kb = await cli(OP, ['keeper', '--from-words'], { input: words });
      ok('keeper --from-words beside a watcher on the operator\'s file, its marker to write: refused (busy), the file unchanged', kb.status === 1 && kb.stderr.includes(`is open in sigelo-agent watch (pid ${holder.pid})`) && readFileSync(human, 'utf8') === was, kb.stderr);
    } finally { rmSync(lk, { force: true }); holder.kill(); }
  }

  // Remote: worker 0 on the server.
  const w0 = derived(0, 0);
  const e1 = await enrolOn(SRV, ['--name', 'vps'], ['--name', 'owner']);
  // Its reason first when it fails: the release export keeps the first 200 characters of a FAIL line (the plain-hex note left out).
  ok(`enrol prints an enrol code on stdout (${e1.code}): ENROL-, then the short code`, /^ENROL-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/.test(e1.code),
    `enrol exit ${e1.op.status}: ${e1.op.stderr.split('\n').filter((l) => !l.includes('identity key in plain hex')).join(' | ')}`);
  const res = JSON.parse(e1.m.stdout || '{}') as { did: string; operator: string; worker: number };
  ok('init --enrol: exit 0; the server is worker 0, the DID derived directly from the same root', e1.m.status === 0 && res.did === w0.did && res.worker === 0 && res.operator === opDid, e1.m.stderr);
  ok('the server says it: enrolled, its identity replaced with the operator\'s', e1.m.stderr.includes(`enrolled: this machine's identity replaced with the operator's: worker 0 (${w0.did}), run by ${opDid}`), e1.m.stderr);
  ok('enrol --wait: exit 0, "enrolled, its identity replaced with yours: worker 0", checked by its derived DID; no four words asked on either side', e1.op.status === 0
    && e1.op.stderr.includes(`enrolled, its identity replaced with yours: worker 0 (${w0.did}), run by you`) && e1.op.stderr.includes('Checked: its DID is worker 0 derived here from your words')
    && words4(e1.op.stderr) === undefined && words4(e1.m.stderr) === undefined, e1.op.stderr + e1.m.stderr);
  const uiData = JSON.parse(readFileSync(human.replace(/\.json$/, '.ui.json'), 'utf8')) as { checked: Record<string, string> };
  ok('the worker is words-checked for the page (ui.json checked), without a tap', typeof uiData.checked[w0.did] === 'string' && uiData.checked[w0.did]!.length === 32, JSON.stringify(uiData));
  ok('init --enrol --name: not the operator\'s name any more (said so)', e1.m.stderr.includes('--name "owner" is not used'), e1.m.stderr);
  const sfile = agentFile(SRV), stored = JSON.parse(readFileSync(sfile, 'utf8')) as { secret: string; genesis: { recovery: string } };
  ok('the server\'s identity file: worker 0\'s derived key, 0600, committing to the seed\'s recovery key', stored.secret === Buffer.from(w0.seed).toString('hex') && (statSync(sfile).mode & 0o777) === 0o600 && stored.genesis.recovery === RC);
  const b = await cli(SRV, ['bundle']);
  const v = verify(JSON.parse(b.stdout) as never, Math.floor(Date.now() / 1000));
  ok('offline: the server\'s bundle verifies an operator attestation by the operator, ≤ 90 days', v.did === w0.did && v.attestations[opDid]?.[0]?.ctx === 'sigelo-relay/operator'
    && v.attestations[opDid]![0]!.exp - v.attestations[opDid]![0]!.iat <= 90 * 86400 && v.rejected.attestations === 0);
  const oc = contactsOf(human), temps = Object.values(oc).filter((c) => c.did !== w0.did);
  ok('the operator\'s contact: the worker\'s derived DID, tier own, no enrolled flag', oc[w0.did]?.tier === 'own' && oc[w0.did]!.name === 'vps' && !oc[w0.did]!.revoked && oc[w0.did]!.enrolled === undefined, JSON.stringify(oc));
  ok('the temporary DID is forgotten at the operator', temps.length === 1 && temps[0]!.revoked === true);
  const l0 = (await listOp()).list.find((x) => x.did === w0.did);
  ok('contacts JSON: the default enrolment is ours, tier own (detected)', l0?.ours === true && l0.tier === 'own' && l0.tier_by === 'auto' && e1.op.stderr.includes('vps: yours (worker 0), trusted'), JSON.stringify(l0));
  const sc = contactsOf(sfile);
  ok('the server\'s contacts start with the operator (own), filed as "operator", not the --name given; no temporary file is left', Object.keys(sc).join() === opDid && sc[opDid]!.tier === 'own' && sc[opDid]!.name === 'operator'
    && !readdirSync(join(SRV, '.config', 'moadim')).some((f) => f.includes('.enrol-')), readdirSync(join(SRV, '.config', 'moadim')).join());
  const again = await cli(OTHER, ['init', '--enrol', e1.code, '--wait', '2']);
  ok('the same code a second time: exit 1, park_unknown, no identity left behind', again.status === 1 && again.stderr.includes('park_unknown') && !existsSync(agentFile(OTHER))
    && (!existsSync(join(OTHER, '.config', 'moadim')) || !readdirSync(join(OTHER, '.config', 'moadim')).some((f) => f.includes('sigelo.local'))), again.stderr);
  ok('init --enrol with --recovery: refused, exit 2', (await cli(OTHER, ['init', '--enrol', 'K7F3-Q9ZP', '--no-recovery'])).status === 2);
  ok('enrol --finish on the server, its enrolment finished: exit 0, done, nothing pending', ((r) => r.status === 0 && r.stderr.includes('enrol: done: this machine is worker 0') && r.stderr.includes('nothing is pending'))(await cli(SRV, ['enrol', '--finish'])));
  // Renewal (ENROL.md "Renewal"): the worker's 90-day vouching renewed by the seat (here: the operator's inbox, no device list)
  // over the pairing, adopted by the worker's inbox; automatic by default, not with its switch off; after it ended, taken still.
  {
    const DV = await import('./sigelo-agent-device.ts'), kfile = human.replace(/\.json$/, '.keeper.json'), t = Math.floor(Date.now() / 1000), DAY = 86400;
    type Att = { body: { ctx: string; iat: number; exp: number }; sig: string };
    const attOf = (): Att => (JSON.parse(readFileSync(sfile, 'utf8')) as { attestations: Att[] }).attestations.filter((x) => x.body.ctx === 'sigelo-relay/operator').sort((x, y) => y.body.exp - x.body.exp)[0]!;
    const roster = (fn: (w: Record<string, unknown>) => void): void => { const k = JSON.parse(readFileSync(kfile, 'utf8')) as { workers: Record<string, Record<string, unknown>> }; fn(k.workers['0']!); writeFileSync(kfile, JSON.stringify(k)); };
    // Its attestation as if enrolled long ago: iat and exp moved back, signed again by the operator; the roster's end the same.
    const aged = (iat: number, exp: number): number => {
      const st = JSON.parse(readFileSync(sfile, 'utf8')) as { attestations: Att[] }, a = attOf(), body = { ...a.body, iat, exp };
      st.attestations = [...st.attestations.filter((x) => x.body.ctx !== 'sigelo-relay/operator'), { body, sig: sign(rootId(0).secret, body as never) as unknown as string }];
      writeFileSync(sfile, JSON.stringify(st));
      roster((w) => { w['until'] = exp; });
      return exp;
    };
    const round = async (): Promise<{ op: Run; srv: Run }> => ({ op: await cli(OP, ['inbox'], { extra: { SIGELO_IDENTITY: human } }), srv: await cli(SRV, ['inbox', '--wait', '15']) });
    const e85 = aged(t - 85 * DAY, t + 5 * DAY);
    const before = DV.operatorsOf(sfile, e85 + DAY).size;
    const r1 = await round(), a1 = attOf();
    ok('renewal, automatic (the default): day 85 of 90 → the seat renews it over the pairing, the worker takes it: operators 1 at day 91 (0 before)',
      before === 0 && r1.op.stderr.includes('vouching renewed: vps') && a1.body.exp > e85 + 80 * DAY && DV.operatorsOf(sfile, e85 + DAY).size === 1
        && ((JSON.parse(readFileSync(kfile, 'utf8')) as { workers: Record<string, { until?: number; renewed?: number }> }).workers['0']!.until === a1.body.exp), r1.op.stderr + r1.srv.stderr);
    roster((w) => { w['renew'] = false; });
    const e85b = aged(t - 85 * DAY, t + 5 * DAY), r2 = await round();
    ok('renewal with its switch off (Renew automatically off): nothing sent, the worker\'s vouching still ends at day 90', !r2.op.stderr.includes('vouching renewed') && attOf().body.exp === e85b && DV.operatorsOf(sfile, e85b + DAY).size === 0, r2.op.stderr);
    roster((w) => { delete w['renew']; });
    const ended = aged(t - 95 * DAY, t - 5 * DAY), lapsedOps = DV.lapsedOperatorsOf(sfile).size, r3 = await round();
    ok('its vouching ended (day 95): the worker still takes its operator\'s renewal (only a renewal), and has an operator again',
      ended < t && lapsedOps === 1 && r3.op.stderr.includes('vouching renewed: vps') && attOf().body.exp > t + 80 * DAY && DV.operatorsOf(sfile).size === 1, r3.op.stderr + r3.srv.stderr);
  }
  // What models got wrong in setup (refused init over a key, codes to the wrong verb, whose, verb guesses, waits) and the enrolment boundary (THREAT-MODEL §2.11a), on the CLI.
  {
    const who = await cli(SRV, ['whoami']), wj = JSON.parse(who.stdout || '{}') as { worker?: number; operator?: string; operator_name?: string; tier?: string };
    ok('whoami on a worker: its index, its operator\'s DID and name, the tier', who.status === 0 && wj.worker === 0 && wj.operator === opDid && wj.operator_name === 'operator' && wj.tier === 'own'
      && who.stderr.includes(`worker 0 of operator (${opDid})`), who.stdout + who.stderr);
    // A second operator's code (or any enrol code) on an enrolled worker: refused, never "move it away".
    let other = '';
    const op2 = cli(OP, ['enrol', '--name', 'second', '--ttl', '60'], { onLine: (l) => { other = l.trim(); } });
    await op2;
    const over = await cli(SRV, ['init', '--enrol', other, '--wait', '2']), plain = await cli(SRV, ['init', '--no-recovery']);
    const line = `this machine is already worker 0 of operator (${opDid})`;
    ok('init --enrol on an enrolled worker: exit 2, "already worker 0 of <operator>", where a pairing code goes, nothing about moving the key; the key unchanged',
      over.status === 2 && over.stderr.includes(line) && over.stderr.includes('accept CODE') && !/move|delete|remove/i.test(over.stderr)
      && (JSON.parse(readFileSync(sfile, 'utf8')) as { secret: string }).secret === Buffer.from(w0.seed).toString('hex'), over.stderr);
    ok('plain init on it: the same refusal, exit 2', plain.status === 2 && plain.stderr.includes(line) && !/move|delete|remove/i.test(plain.stderr), plain.stderr);
    const acc = await cli(SRV, ['accept', other]), pairAlias = await cli(SRV, ['pair', other]);
    ok('accept (and its alias pair) with an enrol code: exit 2, "that is an enrol code: run init --enrol CODE", nothing fetched', acc.status === 2 && acc.stderr.includes('that is an enrol code: run init --enrol CODE')
      && pairAlias.status === 2 && pairAlias.stderr.includes('that is an enrol code'), acc.stderr + pairAlias.stderr);
    const listed = await cli(OP, ['enrol', '--list']), rows = JSON.parse(listed.stdout || '[]') as { name: string; state: string }[];
    ok('enrol --list: the pending enrolment, waiting', listed.status === 0 && rows.some((r) => r.name === 'second' && r.state === 'waiting'), listed.stdout + listed.stderr);
    const cancelled = await cli(OP, ['enrol', '--cancel', other]);
    const late = await cli(FOURTH, ['init', '--enrol', other, '--wait', '2']);
    ok('enrol --cancel <code>: cancelled, the index free again; the code then gives park_unknown at the relay', cancelled.status === 0 && cancelled.stderr.includes('the index is free again')
      && late.status === 1 && late.stderr.includes('park_unknown') && !existsSync(agentFile(FOURTH)), cancelled.stderr + late.stderr);
    // A contact's pairing code given to init --enrol: refused, nothing pending, no identity.
    const inv = await cli(OP, ['invite', '--name', 'a-friend'], { extra: { SIGELO_IDENTITY: human } });
    const pc = inv.stdout.trim().split('\n')[0]!, asEnrol = await cli(FOURTH, ['init', '--enrol', pc, '--wait', '2']);
    ok('a pairing code at init --enrol: refused (enrol_not, "that is a pairing code"), no identity, nothing pending', asEnrol.status === 1 && asEnrol.stderr.includes('that is a pairing code')
      && !existsSync(agentFile(FOURTH)) && !readdirSync(join(FOURTH, '.config', 'moadim')).some((f) => f.includes('.enrol-')), asEnrol.stderr);
    await cli(OP, ['invite', '--cancel', pc], { extra: { SIGELO_IDENTITY: human } });
    const dotted = await cli(OP, ['enrol', '--name', 'k.bench-1', '--ttl', '60']), dottedHere = await cli(OP, ['enrol', '--name', 'k.bench-2', '--here']);
    ok('enrol --name with dots: taken for a code; refused with --here (it names a file) in one line, not the whole help', dotted.status === 0 && dottedHere.status === 2 && dottedHere.stderr.split('\n').filter(Boolean).length === 1, dotted.stderr + dottedHere.stderr);
    ok('enrol --cancel by name', (await cli(OP, ['enrol', '--cancel', 'k.bench-1'])).status === 0);
    const guess = await cli(SRV, ['enrol', '--enrol', other]), typo = await cli(SRV, ['acept', 'X']);
    ok('enrol --enrol: refused, names init --enrol; a typo of a verb: "did you mean accept?"', guess.status === 2 && guess.stderr.includes('init --enrol') && typo.status === 2 && typo.stderr.includes('did you mean accept?'), guess.stderr + typo.stderr);
    // A lock left by a killed CLI (its pid gone): removed with one line, the verb goes on.
    const dead = spawnSync('node', ['-e', '0']).pid, lockF = sfile.replace(/\.json$/, '') + '.carrier.json.lock';
    writeFileSync(lockF, `${dead}\n`);
    const unlocked = await cli(SRV, ['contacts']);
    ok('a stale carrier lock (its process gone): removed, said in one line, the verb runs', unlocked.status === 0 && unlocked.stderr.includes(`removed the stale lock ${lockF}`) && !existsSync(lockF), unlocked.stderr);
    const help = await cli(SRV, ['--help']);
    ok('--help starts with "You were given a code?": enrol code → init --enrol, pairing code → accept, giving one → invite', /^sigelo-agent — [^\n]*\n\nYou were given a code\?/.test(help.stderr)
      && /ENROL-K7F3-Q9ZP.*init --enrol/.test(help.stderr) && /from a contact.*accept <code>/.test(help.stderr) && /You give a contact a code.*invite/.test(help.stderr), help.stderr.slice(0, 600));
  }
  ok('enrol --index 0 again: refused (enrol_index), points to --restore', ((r) => r.status === 1 && r.stderr.includes('enrol --restore 0'))(await cli(OP, ['enrol', '--name', 'x', '--index', '0'])));

  // --here: worker 1 into the agents' directory; a sub-agent runs a verb on it.
  const w1 = derived(1, 0), here = await cli(OP, ['enrol', '--name', 'helper', '--here']);
  const pool = join(OP, '.config', 'moadim', 'sigelo.helper.local.json');
  ok('enrol --here: worker 1 in the agents\' directory, 0600, nothing sent', here.status === 0 && (JSON.parse(here.stdout) as { did: string }).did === w1.did && (statSync(pool).mode & 0o777) === 0o600
    && here.stderr.includes(`SIGELO_IDENTITY=${pool}`), here.stderr);
  const sub = await cli(OP, ['bundle'], { extra: { SIGELO_IDENTITY: pool } });
  const sv = ((): { did?: string; attestations: Record<string, { ctx: string }[]> } => { try { return verify(JSON.parse(sub.stdout) as never, Math.floor(Date.now() / 1000)); } catch { return { attestations: {} }; } })();
  ok('a sub-agent with SIGELO_IDENTITY = the pooled file: bundle → worker 1, run by the operator', sub.status === 0 && sv.did === w1.did && sv.attestations[opDid]?.[0]?.ctx === 'sigelo-relay/operator', sub.stderr);
  ok('enrol --here onto a name in use: refused, nothing overwritten', (await cli(OP, ['enrol', '--name', 'helper', '--here'])).status === 1);
  // rotate on a worker: its key comes from K (ENROL.md "Restore, rotate"); a random one would leave the roster on the old key.
  const poolBefore = readFileSync(pool, 'utf8'), wr = await cli(OP, ['rotate'], { extra: { SIGELO_IDENTITY: pool } });
  ok('rotate on an enrolled worker: refused (rotate_worker), exit 1, naming enrol --revoke; the file unchanged', wr.status === 1 && wr.stderr.includes('rotate_worker') && wr.stderr.includes('enrol --revoke') && readFileSync(pool, 'utf8') === poolBefore, wr.stderr);

  // Restore worker 0 on a third machine: the same DID.
  const e3 = await enrolOn(THIRD, ['--restore', '0']);
  ok('enrol --restore 0 onto a third machine: the same DID', e3.m.status === 0 && e3.op.status === 0 && (JSON.parse(e3.m.stdout || '{}') as { did: string }).did === w0.did, e3.m.stderr + e3.op.stderr);
  ok('restore says the lost copy\'s contacts are gone, the DID stays', e3.op.stderr.includes('the contacts of the lost copy are gone') && e3.op.stderr.includes(`sees the same DID ${w0.did}`), e3.op.stderr);
  // --rotate: rotation 1, placed on a fourth machine; the operator's contact follows.
  const w01 = derived(0, 1), e4 = await enrolOn(FOURTH, ['--restore', '0', '--rotate']);
  const r4 = JSON.parse(e4.m.stdout || '{}') as { did: string; original: string };
  ok('enrol --restore 0 --rotate: rotation 1, the same original DID', e4.m.status === 0 && e4.op.status === 0 && r4.did === w01.did && r4.original === w0.did, e4.m.stderr + e4.op.stderr);
  const oc2 = contactsOf(human);
  ok('the operator\'s contact follows: current DID = rotation 1, still own', oc2[w0.did]?.current_did === w01.did && oc2[w0.did]!.tier === 'own', JSON.stringify(oc2[w0.did]));
  const roster = JSON.parse(readFileSync(kfile, 'utf8')) as { workers: Record<string, { n: number; did: string }> };
  ok('the roster: worker 0 at rotation 1, worker 1 here', roster.workers['0']?.n === 1 && roster.workers['0'].did === w01.did && roster.workers['1']?.did === w1.did);
  const rk = await cli(OP, ['keeper']);
  ok('keeper (no words): the roster again, no secret printed', rk.status === 0 && !rk.stdout.includes(Buffer.from(K).toString('hex')) && (JSON.parse(rk.stdout) as { workers: unknown[] }).workers.length === 2);

  // Lazily, nobody waiting: `enrol` prints the code and exits; `init --enrol` exits 3 (pending); then
  // `enrol --finish` on each side in turn, each run doing its part, until both are done.
  const w2 = derived(2, 0);
  let lazyCode = '';
  // enrol --ttl: the code's life, 60 s to 24 hours (a slow machine fetches it late); else exit 2, nothing issued.
  for (const [args, what] of [[['--ttl', '30'], '--ttl 30'], [['--ttl', '25h'], '--ttl 25h'], [['--here', '--ttl', '10m'], '--here --ttl 10m']] as const) {
    const u = await cli(OP, ['enrol', '--name', 'lazy', ...args]);
    ok(`enrol ${what}: refused, exit 2`, u.status === 2 && u.stderr.includes('--ttl'), u.stderr);
  }
  const lop = await cli(OP, ['enrol', '--name', 'lazy', '--ttl', '1h'], { onLine: (l) => { lazyCode = l.trim(); } });
  const lm = await cli(FIFTH, ['init', '--enrol', lazyCode, '--wait', '2']);
  const lm2 = await cli(FIFTH, ['init', '--enrol', lazyCode, '--wait', '1']);
  ok('lazy: the same init --enrol again takes the pending enrolment up: nothing fetched twice, no second temporary identity, exit 3',
    lm2.status === 3 && lm2.stderr.includes('pending here already') && readdirSync(join(FIFTH, '.config', 'moadim')).filter((f) => /\.enrol-[0-9a-f]{8}\.json$/.test(f)).length === 1, lm2.stderr);
  ok('lazy: enrol --ttl 1h exits 0 with the code, good for an hour; init --enrol exits 3, pending', lop.status === 0 && lop.stderr.includes('good for 1 hour') && lm.status === 3 && lm.stderr.includes('enrol --finish'), lop.stderr + lm.stderr);
  // The machine alone, the operator not there: it waits --wait s, then exit 1 with why, no JSON on stdout.
  const alone = await cli(FIFTH, ['enrol', '--finish', '--wait', '3']);
  verbose('finish machine alone', alone);
  ok('lazy: enrol --finish on the machine, the operator away: waits, then exit 1 with why (the operator\'s grant has not come), no JSON, no four words',
    alone.status === 1 && alone.stderr.includes('enrol: not joined within 3 s: the operator\'s grant has not come') && alone.stdout.trim() === '' && words4(alone.stderr) === undefined, alone.stdout + alone.stderr);
  // enrol status on each side: the machine (the code fetched, its pairing not made while the operator is away),
  // a machine with no operator identity asking --list, the operator, a joined worker.
  {
    const st = await cli(FIFTH, ['enrol', 'status']), sj = JSON.parse(st.stdout || '[]') as { step: string; operator?: string; until?: string }[];
    ok('enrol status on the machine, the operator away: "waiting for the code", the time left of its 24 hours, what next; JSON step code',
      st.status === 0 && st.stderr.includes('enrol: step: waiting for the code: this machine fetched the enrol code') && /\d+ h \d+ min left of its 24 hours\. Next: sigelo-agent enrol --finish/.test(st.stderr)
      && sj.length === 1 && sj[0]!.step === 'code' && sj[0]!.operator === opDid && typeof sj[0]!.until === 'string', st.stdout + st.stderr);
    const wl = await cli(FIFTH, ['enrol', '--list']);
    ok('enrol --list on a machine with no operator identity: one line pointing at enrol status, exit 2 (not the operator-only error)', wl.status === 2 && wl.stderr.trim().split('\n').length === 1
      && wl.stderr.includes('sigelo-agent enrol status') && !wl.stderr.includes('keeper --from-words'), wl.stderr);
    const os = await cli(OP, ['enrol', 'status']), ol = await cli(OP, ['enrol', '--list']);
    ok('enrol status on the operator: its pending enrolments, as --list (the same JSON)', os.status === 0 && ol.status === 0 && os.stdout === ol.stdout && (JSON.parse(os.stdout) as { name: string }[]).some((r) => r.name === 'lazy'), os.stdout + os.stderr);
    const ss = await cli(SRV, ['enrol', 'status']), sx = JSON.parse(ss.stdout || '[]') as { step: string; worker?: number }[];
    ok('enrol status on a joined worker: "joined", whose worker, nothing pending', ss.status === 0 && sx[0]?.step === 'joined' && sx[0].worker === 0 && ss.stderr.includes(`enrol: step: joined: this machine is worker 0 of operator (${opDid}); nothing pending`), ss.stdout + ss.stderr);
    // enrol --finish asked again after the enrolment finished (a client that gave up on its wait): done, who this machine is.
    const fd = await cli(SRV, ['enrol', '--finish', '--wait', '1']), fj = JSON.parse(fd.stdout || '{}') as { status?: string; worker?: number; did?: string; operator?: string; operator_name?: string };
    ok('enrol --finish on a joined worker: done (exit 0), worker index, its DID, the operator\'s DID and name, not "nothing pending here"', fd.status === 0 && fj.status === 'done' && fj.worker === 0
      && /^did:sigelo:z/.test(fj.did ?? '') && fj.operator === opDid && fj.operator_name === 'operator' && !fd.stderr.includes('nothing pending here')
      && fd.stderr.includes(`enrol: done: this machine is worker 0 of operator (${opDid}) as ${fj.did}`), fd.stdout + fd.stderr);
  }
  // In turn, short waits, until the machine's identity is replaced while the operator is away: exit 1, why, no JSON,
  // no four words (the reported case: the grant came only to a second run a minute later).
  let placedRun: { status: number | null; stdout: string; stderr: string } | null = null;
  const opRuns: string[] = [], mRuns: string[] = [];
  for (let k = 0; k < 6 && placedRun === null; k++) {
    const a = await cli(OP, ['enrol', '--finish', '--wait', '4']), m = await cli(FIFTH, ['enrol', '--finish', '--wait', '4']);
    verbose(`finish op ${k}`, a); verbose(`finish machine ${k}`, m);
    opRuns.push(a.stderr); mRuns.push(m.stderr);
    if (m.stderr.includes('identity replaced:')) placedRun = m;
  }
  ok('lazy: the identity replaced with the operator away: waits for its grant, then exit 1 with why; no JSON fragment, no four words',
    placedRun?.status === 1 && /enrol: waiting (up to \d+ s )?for the operator's grant \(the app gives it by itself/.test(placedRun.stderr) && placedRun.stderr.includes('enrol: not joined within')
      && placedRun.stdout.trim() === '' && words4(mRuns.join('')) === undefined && !placedRun.stderr.includes('"status"'), JSON.stringify(placedRun) + mRuns.join(''));
  const gs = await cli(FIFTH, ['enrol', 'status']), gj = JSON.parse(gs.stdout || '[]') as { step: string; worker?: number }[];
  ok('enrol status, the identity replaced: "waiting for the grant", worker 2, what next', gs.status === 0 && gj[0]?.step === 'grant' && gj[0].worker === 2
    && gs.stderr.includes('enrol: step: waiting for the grant: this machine is worker 2 of your operator (') && gs.stderr.includes('Next: sigelo-agent enrol --finish'), gs.stdout + gs.stderr);
  // One run on the machine that waits for the grant: the operator's side comes 22 s later (a progress line meanwhile).
  const mOne = cli(FIFTH, ['enrol', '--finish']);
  await new Promise((r) => setTimeout(r, 22_000));
  const op2 = await cli(OP, ['enrol', '--finish', '--wait', '90']), m1 = await mOne;
  const op1 = { stderr: opRuns.join('') };
  verbose('finish op (the grant)', op2); verbose('finish machine (one run)', m1);
  const lc = existsSync(agentFile(FIFTH)) ? contactsOf(agentFile(FIFTH)) : {};
  const wui = (() => { try { return JSON.parse(readFileSync(agentFile(FIFTH).replace(/\.json$/, '.ui.json'), 'utf8')) as { checked?: Record<string, string> }; } catch { return {}; } })();
  ok(`lazy: one enrol --finish on the machine (default --wait 120) waits for the operator's grant and exits 0 (op ${op2.status}; machine ${m1.status}); the machine is worker 2, paired with the operator`,
    m1.status === 0 && op2.status === 0 && (JSON.parse(readFileSync(agentFile(FIFTH), 'utf8')) as { secret: string }).secret === Buffer.from(w2.seed).toString('hex')
    && lc[opDid]?.tier === 'own' && contactsOf(human)[w2.did]?.tier === 'own' && !readdirSync(join(FIFTH, '.config', 'moadim')).some((f) => f.includes('.enrol-')), m1.stdout + m1.stderr + op2.stderr);
  ok('…a plain progress line every 20 s while it waits, then "joined"; no JSON fragment',
    /enrol: still waiting for the operator's grant \(\d+ s left\)/.test(m1.stderr) && m1.stderr.includes('enrol: joined: the operator\'s grant came') && m1.stdout.trim() === '', m1.stdout + m1.stderr);
  ok('…no second four words on the machine (its own pairing came over the code\'s): none printed, the operator words-checked for its page',
    words4(m1.stderr) === undefined && words4(op1.stderr + op2.stderr) === undefined && typeof wui.checked?.[opDid] === 'string', m1.stderr + JSON.stringify(wui));

  // Cancelled after the machine joined (its side died meanwhile): the machine's later enrol --finish is refused in one
  // line, exit 1, and nothing is left pending there.
  {
    let cc = '';
    await cli(OP, ['enrol', '--name', 'gone', '--ttl', '1h'], { onLine: (l) => { cc = l.trim(); } });
    const cm = await cli(EIGHTH, ['init', '--enrol', cc, '--wait', '2']), co = await cli(OP, ['enrol', '--finish', '--wait', '3']);
    verbose('cancel: machine joins', cm); verbose('cancel: operator sees the pairing', co);
    // Joined now, words pending (the run that joined cut off): enrol --finish says the joined line with the four words,
    // and says it again at every run at that step, as enrol status does.
    // The words' numbers beside them (design/words-l10n.md W3): each word's place in BIP-39, read when the two sides' languages differ.
    const joined = /joined (did:sigelo:\w+) through the enrol code \(four words, only if your operator asks: ([a-z]+ [a-z]+ [a-z]+ [a-z]+) \(numbers (\d{4} \d{4} \d{4} \d{4})\)\)/;
    const { numbersOf } = await import(pathToFileURL(join(import.meta.dirname, '..', 'contact', 'short.mjs')).href) as { numbersOf(w: string): string | null };
    const f1 = await cli(EIGHTH, ['enrol', '--finish', '--wait', '2']), f2 = await cli(EIGHTH, ['enrol', '--finish', '--wait', '1']), ws = await cli(EIGHTH, ['enrol', 'status']);
    const w1 = joined.exec(f1.stderr), wj = JSON.parse(ws.stdout || '[]') as { step: string; words?: string }[];
    ok(`joined, words pending: enrol --finish says "joined <operator> through the enrol code (four words, …: ${w1?.[2]} (numbers ${w1?.[3]}))", again at the next run; enrol status the same line, step words`,
      w1 !== null && w1[1] === opDid && w1[3] === numbersOf(w1[2]!) && joined.exec(f2.stderr)?.[2] === w1[2] && joined.exec(ws.stderr)?.[2] === w1[2] && ws.stderr.includes('enrol: step: joined, words pending:')
      && wj[0]?.step === 'words' && wj[0].words === w1[2], f1.stderr + f2.stderr + ws.stdout + ws.stderr);
    const cx = await cli(OP, ['enrol', '--cancel', 'gone']), cf = await cli(EIGHTH, ['enrol', '--finish', '--wait', '30']), cs = await cli(EIGHTH, ['enrol', 'status']);
    verbose('cancel', cx); verbose('cancel: machine finishes', cf);
    ok('cancelled after the machine joined: its enrol --finish is refused in one line (exit 1), quickly; nothing pending there after; no identity placed',
      cm.status === 3 && !co.stderr.includes('sent worker') && cx.status === 0 && cf.status === 1
      && cf.stderr.includes('enrol: refused: your operator cancelled this enrolment, so nothing was placed here and nothing is pending. Ask them for a new code') && !cf.stderr.includes('not joined within')
      && cs.status === 0 && cs.stdout.trim() === '[]' && cs.stderr.includes('enrol: nothing pending here') && !existsSync(agentFile(EIGHTH))
      && !readdirSync(join(EIGHTH, '.config', 'moadim')).some((f) => f.includes('.enrol-')), cm.stderr + co.stderr + cx.stderr + cf.stderr + cs.stderr);
  }

  // The roster is recoverable: the keeper file lost, the words make it again and the scan finds
  // workers 0 (a contact, at rotation 1), 1 (the agents' directory) and 2, and stops at 3.
  rmSync(kfile);
  const rb = await cli(OP, ['keeper', '--from-words'], { input: words });
  const ws = (JSON.parse(rb.stdout || '{}') as { workers?: { worker: number; n: number; did: string; placed: string }[] }).workers ?? [];
  ok('keeper --from-words after the file was lost: the roster rebuilt from contacts and the agents\' directory', rb.status === 0 && ws.map((w) => w.worker).join() === '0,1,2'
    && ws[0]!.n === 1 && ws[0]!.did === w01.did && ws[1]!.placed === 'here' && ws[2]!.did === w2.did, rb.stdout + rb.stderr);
  ok('and the next new worker is 3', ((r) => r.status === 0 && (JSON.parse(r.stdout) as { worker: number; did: string }).did === derived(3, 0).did)(await cli(OP, ['enrol', '--name', 'four', '--here'])));

  // Low trust at enrolment: ours by key, its messages not pushed (--tier friend|quiet, tier_by owner).
  ok('enrol --tier own: refused, exit 2 (own is the default)', (await cli(OP, ['enrol', '--name', 'x', '--tier', 'own'])).status === 2);
  ok('enrol --confirm-words without a terminal: refused, exit 2, nothing issued', ((r) => r.status === 2 && r.stderr.includes('/dev/tty'))(await cli(OP, ['enrol', '--name', 'asked', '--confirm-words'])));
  const w4 = derived(4, 0), e6 = await enrolOn(SIXTH, ['--name', 'reviewer', '--tier', 'friend', '--operator-name', 'boss'], [], { SIGELO_IDENTITY_PASSPHRASE: 'a passphrase for the worker' });
  // A passphrase on the machine (Fable C-7): the worker's key is sealed under it, as init would; never plain hex.
  const f6 = existsSync(agentFile(SIXTH)) ? readFileSync(agentFile(SIXTH), 'utf8') : '';
  ok('init --enrol with SIGELO_IDENTITY_PASSPHRASE: the worker\'s key sealed under it (no plain hex), said', e6.m.status === 0 && /"secret": \{/.test(f6) && f6.includes('sigelo-seal/1') && e6.m.stderr.includes('sealed under the passphrase'), e6.m.stderr + f6.slice(0, 300));
  ok('enrol --operator-name boss: the worker files its operator as "boss"', contactsOf(agentFile(SIXTH))[opDid]?.name === 'boss', JSON.stringify(contactsOf(agentFile(SIXTH))));
  const r6 = JSON.parse(e6.op.stdout.split('\n').slice(1).join('\n') || '{}') as { ours?: boolean; tier?: string; did?: string };
  const l4 = (await listOp()), c4 = l4.list.find((x) => x.did === w4.did);
  ok('enrol --tier friend: the contact is ours, tier friend, tier_by owner; the output says both', e6.op.status === 0 && e6.m.status === 0 && r6.did === w4.did && r6.ours === true && r6.tier === 'friend'
    && c4?.ours === true && c4.tier === 'friend' && c4.tier_by === 'owner' && e6.op.stderr.includes('reviewer: yours (worker 4), low trust: its messages wait in the inbox (tier friend)')
    && l4.stderr.includes('reviewer: yours (worker 4), low trust'), e6.op.stdout + e6.op.stderr + JSON.stringify(c4));
  const e7 = await enrolOn(SEVENTH, ['--restore', '4']), c7 = contactsOf(human)[w4.did];
  ok('enrol --restore 4 without --tier: the same DID, the tier stays friend (by the owner)', e7.op.status === 0 && e7.m.status === 0 && c7?.tier === 'friend' && c7.tier_by === 'owner', e7.op.stderr + JSON.stringify(c7));
  const rq = await cli(OP, ['enrol', '--restore', '4', '--here', '--tier', 'quiet', '--name', 'reviewer2']), c7q = contactsOf(human)[w4.did];
  ok('enrol --restore 4 --here --tier quiet: the contact now quiet, still ours', rq.status === 0 && c7q?.tier === 'quiet' && (await listOp()).list.find((x) => x.did === w4.did)?.ours === true, rq.stderr);
  const w5 = derived(5, 0), h5 = await cli(OP, ['enrol', '--name', 'browser', '--here', '--tier', 'friend']);
  const preset = (JSON.parse(readFileSync(human.replace(/\.json$/, '.contacts.json'), 'utf8')) as { preset?: Record<string, string> }).preset ?? {};
  ok('enrol --here --tier friend: not a contact yet, the tier kept for its pairing; ours, tier friend in the output', h5.status === 0 && preset[w5.did] === 'friend'
    && (JSON.parse(h5.stdout) as { ours: boolean; tier: string }).tier === 'friend' && h5.stderr.includes('browser: yours (worker 5), low trust'), h5.stdout + h5.stderr);
  // Revoked stays revoked: --restore of a revoked index is refused in one plain sentence, the roster unchanged.
  {
    const k0 = readFileSync(kfile, 'utf8'), kx = JSON.parse(k0) as { workers: Record<string, { revoked?: number }> };
    kx.workers['5']!.revoked = Math.floor(Date.now() / 1000);
    writeFileSync(kfile, JSON.stringify(kx), { mode: 0o600 });
    const rr = await cli(OP, ['enrol', '--restore', '5', '--here']), after = JSON.parse(readFileSync(kfile, 'utf8')) as typeof kx;
    ok('enrol --restore of a revoked worker: refused (exit 1, one sentence naming a new enrolment), still revoked', rr.status === 1
      && rr.stderr.includes('browser (worker 5) is revoked, and a revoked agent is never placed again. Enrol a new one instead: sigelo-agent enrol --name browser') && after.workers['5']!.revoked === kx.workers['5']!.revoked, rr.stderr);
    writeFileSync(kfile, k0, { mode: 0o600 });
  }

  // One rule for which identity (ENROL.md): SIGELO_IDENTITY naming the operator file is taken as the
  // operator's (one line), and the agents' directory is then the default's; tier and contacts reach
  // the operator file by --identity and by SIGELO_HUMAN + --operator, while SIGELO_IDENTITY names an agent.
  const w6 = derived(6, 0), h6 = await cli(OP, ['enrol', '--name', 'six', '--here'], { extra: { SIGELO_IDENTITY: human } });
  ok('enrol --here with SIGELO_IDENTITY = the operator file: not refused; one line says so; worker 6 into the default agents\' directory', h6.status === 0
    && (JSON.parse(h6.stdout || '{}') as { did?: string }).did === w6.did && existsSync(join(OP, '.config', 'moadim', 'sigelo.six.local.json'))
    && h6.stderr.includes('SIGELO_IDENTITY names your operator identity') && !h6.stderr.includes('in the agents\' directory'), h6.stderr);
  const asAgent = { SIGELO_IDENTITY: pool, SIGELO_HUMAN: human };
  const tq = await cli(OP, ['tier', 'reviewer', 'own', '--operator'], { extra: asAgent }), tqd = contactsOf(human)[w4.did]?.tier;
  const tf = await cli(OP, ['tier', 'reviewer', 'quiet', '--identity', human], { extra: { SIGELO_IDENTITY: pool } });
  const cl = await cli(OP, ['contacts', '--operator'], { extra: asAgent }), ci = await cli(OP, ['contacts', '--identity', human], { extra: { SIGELO_IDENTITY: pool } });
  const dids = (r: Run): string[] => ((JSON.parse(r.stdout || '{}') as { contacts?: { did: string }[] }).contacts ?? []).map((c) => c.did);
  ok('tier and contacts on the operator file with SIGELO_IDENTITY naming an agent: by SIGELO_HUMAN + --operator, and by --identity', tq.status === 0 && tqd === 'own'
    && tf.status === 0 && contactsOf(human)[w4.did]?.tier === 'quiet' && dids(cl).includes(w4.did) && dids(ci).join() === dids(cl).join(), tq.stderr + tf.stderr + cl.stderr);
  const pooled = join(OP, 'pool'), inPool = await cli(OP, ['enrol', '--name', 'x', '--here'], { extra: { SIGELO_IDENTITY: join(pooled, 'sigelo.local.json'), SIGELO_HUMAN: join(pooled, 'me.local.json') } });
  ok('enrol with $SIGELO_HUMAN in SIGELO_IDENTITY\'s directory (not the default\'s): still refused, exit 2', inPool.status === 2 && inPool.stderr.includes(`in the agents' directory ${pooled}`), inPool.stderr);

  // The operator identity rotates from the words, never randomly; a loss restores the rotation.
  const rr = await cli(OP, ['rotate'], { extra: { SIGELO_IDENTITY: human } });
  ok('rotate on the seed-derived operator identity: refused, exit 1, points to keeper --from-words --rotate-me', rr.status === 1 && rr.stderr.includes('keeper --from-words --rotate-me') && meDid() === opDid, rr.stderr);
  const rm1 = await cli(OP, ['keeper', '--from-words', '--rotate-me'], { input: words });
  const h1 = JSON.parse(readFileSync(human, 'utf8')) as { genesis: object; rotations: { body: { iat: number } }[]; derived: { n: number } };
  ok('keeper --from-words --rotate-me: rotation 1 of the words (identitySeed(S, 1)), the same original DID, marker n 1', rm1.status === 0 && meDid() === rootId(1).did
    && did(h1.genesis as never) === opDid && h1.rotations.length === 1 && h1.rotations[0]!.body.iat === 0 && h1.derived.n === 1 && JSON.parse(readFileSync(kfile, 'utf8')).me.n === 1, rm1.stderr);
  rmSync(human);
  const back1 = await cli(OP, ['keeper', '--from-words'], { input: words });
  ok('lost again: keeper --from-words restores rotation 1 (n from the keeper file)', back1.status === 0 && meDid() === rootId(1).did, back1.stderr);

  // Retire, reuse (ENROL.md "Retire, reuse"; design/did-reuse.md). Worker 2 (lazy, on FIFTH) pairs with a friend, is
  // retired live (it hands over by enrol --hand-over there) and placed again on NINTH with its handover: the same DID, no
  // rotation, the friend among its contacts and its message there. Worker 3 (four, here) retired key-only, reused --here:
  // rotation 1, then revoked: its next key published (rotation 2). Refusals: --reuse of a live worker, --restore of a retired
  // one, --reuse and --restore of a revoked one.
  {
    await cli(FRIEND, ['init', '--no-recovery']);
    const inv = await cli(FRIEND, ['invite', '--name', 'lazy']), code = inv.stdout.trim().split('\n')[0]!;
    await cli(FIFTH, ['accept', code, '--name', 'friend', '--wait', '2']);
    for (let k = 0; k < 4 && !Object.values(contactsOf(agentFile(FIFTH))).some((c) => c.name === 'friend' && !c.revoked && (c as { pair_key?: string }).pair_key); k++) {
      await cli(FRIEND, ['inbox', '--wait', '3']); await cli(FIFTH, ['inbox', '--wait', '3']);
    }
    const friendDid = (JSON.parse((await cli(FRIEND, ['whoami'])).stdout || '{}') as { did?: string }).did ?? '';
    ok('worker 2 paired with a friend before it retires', Boolean(contactsOf(agentFile(FIFTH))[friendDid]?.name), JSON.stringify(contactsOf(agentFile(FIFTH))));
    const notRetired = await cli(OP, ['enrol', '--reuse', '2']);
    ok('enrol --reuse of a worker not retired: refused (exit 1), names --retire', notRetired.status === 1 && notRetired.stderr.includes('enrol --retire 2'), notRetired.stderr);
    const ret = cli(OP, ['enrol', '--retire', 'lazy', '--wait', '60']);
    await new Promise((r) => setTimeout(r, 3000));
    const ho = await cli(FIFTH, ['enrol', '--hand-over', '--wait', '60']), rt = await ret;
    verbose('retire', rt); verbose('hand-over', ho);
    ok('enrol --retire lazy, live: asked; enrol --hand-over there answers, exit 0; the operator keeps it (handover ready)', rt.status === 0 && ho.status === 0
      && (JSON.parse(rt.stdout || '{}') as { handover?: string }).handover === 'ready' && rt.stderr.includes('retired and handed over') && ho.stderr.includes('handed over to its operator'), rt.stdout + rt.stderr + ho.stderr);
    const k2 = JSON.parse(readFileSync(kfile, 'utf8')) as { workers: Record<string, { retired?: number }> }, kept = human.replace(/\.json$/, '.handover.json');
    ok('the roster marks it retired; the snapshot is kept sealed beside the operator identity, 0600', typeof k2.workers['2']?.retired === 'number' && existsSync(kept) && (statSync(kept).mode & 0o777) === 0o600
      && !readFileSync(kept, 'utf8').includes(friendDid), readFileSync(kept, 'utf8').slice(0, 300));
    const again2 = await cli(OP, ['enrol', '--retire', '2', '--wait', '2']);
    ok('enrol --retire again, the handover kept: said, nothing asked again, still ready', again2.status === 0 && (JSON.parse(again2.stdout || '{}') as { handover?: string }).handover === 'ready'
      && again2.stderr.includes('its handover is kept here') && !again2.stderr.includes('asked'), again2.stderr);
    const oldCopy = await cli(FIFTH, ['contacts']), oldWatch = await cli(FIFTH, ['watch']);
    ok('the old copy refuses after the handover (handed_over), and its watch does not start (exit 20: a service parks)', oldCopy.status === 1 && oldCopy.stderr.includes('handed over') && oldWatch.status === 20 && oldWatch.stderr.includes('was handed over') && oldWatch.stderr.includes('parked'), oldCopy.stderr + oldWatch.stderr);
    const rs = await cli(OP, ['enrol', '--restore', '2', '--here']);
    ok('enrol --restore of a retired worker: refused (exit 1), names --reuse', rs.status === 1 && rs.stderr.includes('enrol --reuse 2'), rs.stderr);
    await cli(FRIEND, ['send', 'lazy', 'still there?']);
    const e9 = await enrolOn(NINTH, ['--reuse', '2', '--name', 'lazy2']);
    const r9 = JSON.parse(e9.m.stdout || '{}') as { did?: string }, c9 = existsSync(agentFile(NINTH)) ? contactsOf(agentFile(NINTH)) : {};
    ok('enrol --reuse 2 onto another machine: the same DID, no rotation, the handover came (the friend is its contact)', e9.op.status === 0 && e9.m.status === 0 && r9.did === w2.did
      && Boolean(c9[friendDid]) && e9.m.stderr.includes('handover: the retired copy\'s state came with it') && e9.op.stderr.includes('its handover comes with it'), e9.op.stderr + e9.m.stderr + JSON.stringify(Object.keys(c9)));
    const in9 = await cli(NINTH, ['inbox', '--wait', '5']);
    ok('the friend\'s message from while no copy ran reaches the new copy', in9.stdout.includes('still there?'), in9.stdout + in9.stderr);
    const k3 = JSON.parse(readFileSync(kfile, 'utf8')) as { workers: Record<string, { retired?: number; name: string; n: number; reused?: number }> };
    ok('the roster: worker 2 live again as lazy2, rotation 0, no retired mark; the kept snapshot used up', k3.workers['2']?.retired === undefined && k3.workers['2']?.name === 'lazy2' && k3.workers['2']?.n === 0
      && typeof k3.workers['2']?.reused === 'number' && !readFileSync(kept, 'utf8').includes('"2"'), JSON.stringify(k3.workers['2']));
    // Key only: worker 3 (four, here, no contact) retired without a handover; reused --here at rotation 1.
    const r3 = await cli(OP, ['enrol', '--retire', '3']);
    ok('enrol --retire of a worker with no contact here: retired, no handover, said plainly', r3.status === 0 && (JSON.parse(r3.stdout || '{}') as { handover?: string }).handover === 'none'
      && r3.stderr.includes('its contacts must pair again'), r3.stderr);
    rmSync(join(OP, '.config', 'moadim', 'sigelo.four.local.json'));
    const u3 = await cli(OP, ['enrol', '--reuse', 'four', '--here', '--name', 'four2']);
    ok('enrol --reuse four --here without a handover: rotation 1 (its next key), the same original DID, said first', u3.status === 0 && (JSON.parse(u3.stdout || '{}') as { did?: string; original?: string }).did === derived(3, 1).did
      && (JSON.parse(u3.stdout || '{}') as { original?: string }).original === derived(3, 0).did && u3.stderr.includes('no handover kept for four'), u3.stderr);
    // Revoke rotates: its next key (rotation 2) derived from K and published at its relay; the old key's login is refused
    // there from then on; the published chain verifies (SPEC §9) to rotation 2; the index is never placed again.
    const four2 = join(OP, '.config', 'moadim', 'sigelo.four2.local.json');
    const pre = await cli(OP, ['inbox', '--wait', '1'], { extra: { SIGELO_IDENTITY: four2 } });
    const rv = await cli(OP, ['enrol', '--revoke', 'four2']), ru = await cli(OP, ['enrol', '--reuse', '3']), rr = await cli(OP, ['enrol', '--restore', '3', '--here']);
    const rvo = JSON.parse(rv.stdout || '{}') as { revoked?: number; rotation?: { n: number; did: string; published: boolean; bundle?: { genesis: unknown; rotations: unknown[] } } };
    ok('enrol --revoke four2: revoked; --reuse and --restore of it refused (revoked, never placed again)', rv.status === 0 && rvo.revoked !== undefined
      && ru.status === 1 && ru.stderr.includes('never placed again') && rr.status === 1 && rr.stderr.includes('never placed again'), rv.stderr + ru.stderr + rr.stderr);
    const k4 = (JSON.parse(readFileSync(kfile, 'utf8')) as { workers: Record<string, { n: number; did: string; revoked?: number; published?: number; rotated?: number }> }).workers['3']!;
    ok('revoke rotates: the roster holds rotation 2 (n+1) and its DID, published', rvo.rotation?.n === 2 && rvo.rotation.did === derived(3, 2).did && rvo.rotation.published === true
      && k4.n === 2 && k4.did === derived(3, 2).did && typeof k4.published === 'number' && typeof k4.rotated === 'number' && rv.stderr.includes('its next key (rotation 2) is published'), rv.stdout + rv.stderr);
    let head = '';
    try { head = verify({ v: 'sigelo/0', typ: 'bundle', genesis: rvo.rotation!.bundle!.genesis, rotations: rvo.rotation!.bundle!.rotations, bindings: [], attestations: [], issuers: [] } as Parameters<typeof verify>[0], Math.floor(Date.now() / 1000)).did; } catch (e) { head = (e as Error).message; }
    ok('the published chain verifies (SPEC §9): original rotation 0, head rotation 2, voluntary', head === derived(3, 2).did, head);
    const post = await cli(OP, ['inbox', '--wait', '1'], { extra: { SIGELO_IDENTITY: four2 } });
    ok('the old key (rotation 1) logged in before; after the revoke the relay refuses it (bundle: superseded there)', pre.status === 0 && post.status !== 0 && /bundle|does not resolve to the username/.test(post.stderr), `${pre.status} ${post.status} ${post.stderr}`);
    const rv2 = await cli(OP, ['enrol', '--revoke', '3']);
    ok('enrol --revoke again, its rotation published: refused (revoked already)', rv2.status === 1 && rv2.stderr.includes('revoked already'), rv2.stderr);
  }
  // A cluster worker (CLUSTER.md "One DID on several nodes"): --cluster marked in the roster and carried into the machine's file; a
  // worker enrolled without it refuses the device verbs (cluster_off), with the hint to enrol it again.
  {
    const CL = mkdtempSync(join(tmpdir(), 'sigelo-enrol-cl-')), ecl = await enrolOn(CL, ['--name', 'cw', '--cluster']);
    const ros = (JSON.parse(readFileSync(human.replace(/\.json$/, '.keeper.json'), 'utf8')) as { workers: Record<string, { name: string; cluster?: boolean }> }).workers;
    ok('enrol --cluster: the roster entry and the machine\'s worker file carry cluster: true; others do not', ecl.m.status === 0 && Object.values(ros).some((w) => w.name === 'cw' && w.cluster === true)
      && (JSON.parse(readFileSync(agentFile(CL), 'utf8')) as { cluster?: boolean }).cluster === true && Object.values(ros).some((w) => w.name === 'vps' && w.cluster === undefined), ecl.op.stderr + ecl.m.stderr);
    const off = await cli(SRV, ['device', 'add', '--name', 'x', '--identity', agentFile(SRV), '--yes-words-checked']);
    ok('device add on a worker enrolled without --cluster: cluster_off, exit 1, "enrols it again with --cluster"', off.status === 1 && off.stderr.includes('cluster_off') && off.stderr.includes('again with --cluster'), off.stderr);
    // Retired and reused, a cluster worker stays one: the roster entry and the reused file keep cluster: true.
    const rc = await cli(OP, ['enrol', '--retire', 'cw', '--no-handover']);
    // Its handover kept: its FULL nodes still hold its key, so it comes back with its next key; --no-rotate only once its
    // node list shows every FULL node revoked (none known here: refused).
    const ci = Number(Object.entries((JSON.parse(readFileSync(human.replace(/\.json$/, '.keeper.json'), 'utf8')) as { workers: Record<string, { name: string }> }).workers).find(([, w]) => w.name === 'cw')![0]);
    const HO = await import(pathToFileURL(join(import.meta.dirname, '..', 'contact', 'handover.mjs')).href) as unknown as { seal(s: unknown, K: Uint8Array, i: number): string; makeSnapshot(o: object): unknown; kept(f: string, now: number, fn: (x: { workers: Record<string, object> }) => void): void; KEEP_S: number };
    const cw0 = derived(ci, 0), tnow = Math.floor(Date.now() / 1000), hoId = 'c'.repeat(32);
    const snap = HO.makeSnapshot({ id: hoId, worker: ci, original: cw0.did, signer: cw0.did, now: tnow, files: { store: null, state: null, log: null }, identity: { attestations: [], issuers: [], bindings: [] }, sign: (b: object) => sign(cw0.secret, b) });
    HO.kept(human.replace(/\.json$/, '.handover.json'), tnow, (x) => { x.workers[String(ci)] = { id: hoId, original: cw0.did, n: 0, asked: tnow, exp: tnow + HO.KEEP_S, sealed: HO.seal(snap, K, ci), at: tnow }; });
    const nr = await cli(OP, ['enrol', '--reuse', 'cw', '--here', '--name', 'cw2', '--no-rotate']);
    ok('enrol --reuse --no-rotate of a cluster worker whose node list is unknown: refused cluster_full (exit 1)', nr.status === 1 && nr.stderr.includes('cluster worker whose node list is not known here'), nr.stderr);
    const uc = await cli(OP, ['enrol', '--reuse', 'cw', '--here', '--name', 'cw2']);
    ok('enrol --reuse of a cluster worker with its handover kept: its next key (rotation 1), said why', uc.status === 0 && (JSON.parse(uc.stdout || '{}') as { did?: string }).did === derived(ci, 1).did
      && uc.stderr.includes('is a cluster worker: its FULL nodes keep its key'), uc.stdout + uc.stderr);
    const ros2 = (JSON.parse(readFileSync(human.replace(/\.json$/, '.keeper.json'), 'utf8')) as { workers: Record<string, { name: string; cluster?: boolean }> }).workers;
    const cw2 = join(OP, '.config', 'moadim', 'sigelo.cw2.local.json');
    ok('enrol --retire then --reuse of a cluster worker: the roster entry and its new file keep cluster: true', rc.status === 0 && uc.status === 0 && Object.values(ros2).some((w) => w.name === 'cw2' && w.cluster === true)
      && existsSync(cw2) && (JSON.parse(readFileSync(cw2, 'utf8')) as { cluster?: boolean }).cluster === true, rc.stderr + uc.stderr);
    rmSync(CL, { recursive: true, force: true });
  }

  // A non-default identity path (a container: /app/sigelo/bot.local.json, no ~/.config/moadim): init --enrol --identity keeps the
  // pending enrolment beside it, and enrol --finish --identity (SIGELO_IDENTITY too) takes it up there and writes the worker there.
  {
    const T = mkdtempSync(join(tmpdir(), 'sigelo-enrol-path-')), P = join(T, 'app', 'sigelo', 'bot.local.json'), ex = { SIGELO_IDENTITY: P };
    try {
      const fresh = await cli(T, ['enrol', '--finish', '--wait', '1']);
      ok('enrol --finish in a fresh home (no default config folder): no ENOENT on the lock; nothing pending, exit 0', fresh.status === 0 && fresh.stderr.includes('nothing pending here') && !fresh.stderr.includes('ENOENT'), fresh.stderr);
      let pc = '';
      const po = await cli(OP, ['enrol', '--name', 'pathbot', '--ttl', '1h'], { onLine: (l) => { pc = l.trim(); } });
      const pm1 = await cli(T, ['init', '--enrol', pc, '--identity', P, '--wait', '2']);
      const beside = readdirSync(dirname(P));
      ok('init --enrol --identity <path>: pending (exit 3), kept beside that path (<base>.enrol.json, <base>.enrol-<hash>.json)', po.status === 0 && pm1.status === 3
        && beside.includes('bot.local.enrol.json') && beside.some((f) => /^bot\.local\.enrol-[0-9a-f]{8}\.json$/.test(f)), pm1.stderr + beside.join());
      const st = await cli(T, ['enrol', 'status', '--identity', P]);
      ok('enrol status --identity <path>: that path\'s enrolment (step code)', st.status === 0 && (JSON.parse(st.stdout || '[]') as { step: string }[])[0]?.step === 'code', st.stdout + st.stderr);
      let replaced = false;
      for (let k = 0; k < 6 && !replaced; k++) {
        await cli(OP, ['enrol', '--finish', '--wait', '4']);
        const m = await cli(T, ['enrol', '--finish', '--identity', P, '--wait', '4'], { extra: ex });
        verbose(`finish --identity ${k}`, m);
        if (m.stderr.includes('identity replaced:')) replaced = true;
      }
      const mOne = cli(T, ['enrol', '--finish', '--identity', P, '--wait', '90'], { extra: ex });
      await new Promise((r) => setTimeout(r, 3000));
      const opF = await cli(OP, ['enrol', '--finish', '--wait', '60']), mF = await mOne;
      const pw = Number(Object.entries((JSON.parse(readFileSync(human.replace(/\.json$/, '.keeper.json'), 'utf8')) as { workers: Record<string, { name: string }> }).workers).find(([, w]) => w.name === 'pathbot')?.[0]);
      ok(`enrol --finish --identity <path> (SIGELO_IDENTITY the same): the worker written at that path, paired with the operator; nothing at the default path (op ${opF.status}, machine ${mF.status})`,
        replaced && mF.status === 0 && existsSync(P) && (JSON.parse(readFileSync(P, 'utf8')) as { secret: string }).secret === Buffer.from(derived(pw, 0).seed).toString('hex')
        && contactsOf(P)[opDid]?.tier === 'own' && !existsSync(agentFile(T)) && !readdirSync(dirname(P)).some((f) => f.includes('.enrol-')), mF.stdout + mF.stderr + opF.stderr);
      const again = await cli(T, ['enrol', '--finish', '--wait', '1'], { extra: ex });
      ok('enrol --finish with SIGELO_IDENTITY alone, the enrolment finished: done, that worker', again.status === 0 && (JSON.parse(again.stdout || '{}') as { worker?: number }).worker === pw, again.stdout + again.stderr);
    } finally { rmSync(T, { recursive: true, force: true }); }
  }

  // The relay saw no key in clear: not the workers' seeds, not K (hex, base64, base64url, raw).
  const all = Buffer.concat(seen), forms = (b: Uint8Array): Buffer[] => [Buffer.from(Buffer.from(b).toString('hex')), Buffer.from(Buffer.from(b).toString('base64')), Buffer.from(Buffer.from(b).toString('base64url')), Buffer.from(b)];
  const leaked = [w0.seed, w01.seed, w2.seed, derived(3, 1).seed, rootId(0).seed, rootId(1).seed, K, S].flatMap(forms).filter((f) => all.includes(f));
  ok(`the relay received ${all.length} bytes from clients, none of them a worker key, the operator key, K or S in clear`, all.length > 10000 && leaked.length === 0);
} catch (e) {
  // A check that throws (a file an earlier failure never wrote) ends the file with its summary line, not a crash.
  ok('test-enrol ran to its end', false, (e as Error).stack?.split('\n').slice(0, 2).join(' ') ?? String(e));
} finally {
  await relay.close();
  pm.s.close(); ph.s.close();
  for (const d of [D, OP, SRV, THIRD, FOURTH, FIFTH, SIXTH, SEVENTH, EIGHTH, NINTH, FRIEND, OTHER]) rmSync(d, { recursive: true, force: true });
}
done(import.meta.filename);
