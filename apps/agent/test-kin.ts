// SPDX-License-Identifier: AGPL-3.0-only
// `sigelo-agent kin` (ENROL.md "Your agents recognise each other", apps/contact/kin.mjs), offline, in a
// scratch HOME: two workers of one seed recognise each other by bundle file (plain line, --json, exit 0);
// a bundle with the commitment copied, an expired sibling, another operator's agent and itself are not
// (exit 1, the reason); by name or DID, from the contact's proven mark; on the operator, worker i by the roster.
//   node test-kin.ts   → ALL PASS test-kin.ts (n ok)
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { did, keygen } from 'sigelo';
import { keeperRoot, recoveryCommitment } from 'sigelo/dist/keys.js';
import { CLI, done, ok, tmpHome } from './test-helpers.ts';
import { contactDir } from './sigelo-agent-contact.ts';

type Enrol = { operatorIdentity(S: Uint8Array, n: number): Record<string, unknown> & { genesis: object; secret: string };
  workerIdentity(o: object): Record<string, unknown> & { genesis: object; secret: string };
  operatorAttestation(o: object): { body: { exp: number } } };
const E = await import(pathToFileURL(join(contactDir(), 'enrol.mjs')).href) as Enrol;
const seed = (l: string) => new Uint8Array(createHash('sha256').update(`sigelo-agent kin test ${l}`).digest());
const t = Math.floor(Date.now() / 1000), DAY = 86400;
const H = tmpHome('kin');
mkdirSync(join(H, 'id'), { recursive: true, mode: 0o700 });

function operatorOf(label: string) {
  const S = seed(label), op = E.operatorIdentity(S, 0), K = keeperRoot(S, 1), recovery = recoveryCommitment(S), opDid = did(op.genesis as never);
  const worker = (i: number, iat = t - 60) => {
    const w = E.workerIdentity({ K, i, n: 0, recovery }), sub = did(w.genesis as never);
    const a = E.operatorAttestation({ secret: Buffer.from(op.secret, 'hex'), iss: opDid, sub, relay: 'relay.test', now: iat });
    return { ...w, attestations: [a], issuers: [op.genesis], enrolled: { worker: i, operator: opDid }, did: sub };
  };
  return { op, opDid, recovery, worker };
}
const A = operatorOf('alice'), B = operatorOf('bob');
const w0 = A.worker(0), w1 = A.worker(1), old = A.worker(2, t - 91 * DAY), b0 = B.worker(0);
const file = (name: string, x: object) => { const f = join(H, 'id', name); writeFileSync(f, JSON.stringify(x), { mode: 0o600 }); return f; };
const pub = (x: Record<string, unknown>) => { const { secret: _s, enrolled: _e, did: _d, ...rest } = x; return { ...rest, v: 'sigelo/0', typ: 'bundle', bindings: [] }; };
const { did: _d0, ...w0file } = w0;
const me = file('w0.json', w0file), opFile = file('op.json', A.op);
const env = { ...process.env, HOME: H, SIGELO_KEY_PROVIDER: 'file' } as Record<string, string | undefined>;
delete env['SIGELO_IDENTITY']; delete env['SIGELO_HUMAN'];
const run = (...args: string[]) => spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });

let r = run('kin', file('w1.bundle.json', pub(w1)), '--identity', me);
ok('kin <bundle of a sibling>: exit 0, one line naming it and the operator', r.status === 0 && r.stdout.trim().split('\n').length === 1 && r.stdout.includes(`your agent: ${w1.did}`) && r.stdout.includes(A.opDid), r.stdout + r.stderr);
r = run('kin', join(H, 'id', 'w1.bundle.json'), '--identity', me, '--json');
const j = JSON.parse(r.stdout) as { kin: boolean; operator: string; did: string; via: string };
ok('--json: {kin: true, operator, did, via: bundle}', r.status === 0 && j.kin === true && j.operator === A.opDid && j.did === w1.did && j.via === 'bundle', r.stdout);

// Forged: a fresh key with the operator's commitment, w1's attestation and the operator genesis copied.
const f = keygen({ seed: seed('forger'), recovery: A.recovery, created: '2026-11-01T00:00:00Z', nonce: seed('forger nonce').slice(0, 16) });
const forged = { v: 'sigelo/0', typ: 'bundle', genesis: f.genesis, rotations: [], bindings: [], attestations: w1.attestations, issuers: [A.op.genesis] };
const no = (what: string, target: string, reason: string) => {
  const x = run('kin', target, '--identity', me, '--json'), o = JSON.parse(x.stdout || '{}') as { kin?: boolean; reason?: string };
  ok(`${what}: exit 1, ${reason}`, x.status === 1 && o.kin === false && o.reason === reason, x.stdout + x.stderr);
};
no('a forged bundle copying the commitment and an attestation', file('forged.json', forged), 'no_attestation');
no('an expired sibling', file('old.json', pub(old)), 'expired');
no('another operator\'s agent', file('b0.json', pub(b0)), 'other_operator');
no('itself', file('self.json', pub(w0)), 'self');
r = run('kin', join(H, 'id', 'b0.json'), '--identity', me);
ok('not kin, plain: one line "not your agent: …: other_operator: …"', r.status === 1 && /^not your agent: .*: other_operator: /.test(r.stdout.trim()), r.stdout);

// By name or DID: the contact's mark, written when its operator proof came (carrier.mjs).
writeFileSync(join(H, 'id', 'w0.contacts.json'), JSON.stringify({ v: 'sigelo-invite/0', self: w0.did, invites: {}, accepts: {}, contacts: {
  [w1.did]: { name: 'reviewer', did: w1.did, current_did: w1.did, chain: [w1.did], revoked: false, kin: { operator: A.opDid, exp: t + 30 * DAY } },
  [b0.did]: { name: 'bob-agent', did: b0.did, current_did: b0.did, chain: [b0.did], revoked: false } } }), { mode: 0o600 });
r = run('kin', 'reviewer', '--identity', me, '--json');
ok('by name: the proven mark, via proof', r.status === 0 && (JSON.parse(r.stdout) as { via: string; operator: string }).via === 'proof', r.stdout + r.stderr);
no('by DID, a contact with no proof', b0.did, 'no_proof');
no('a DID nobody here knows', w1.did.replace(/.$/, 'x'), 'not_contact');

// On the operator: worker i from the roster.
writeFileSync(join(H, 'id', 'op.keeper.json'), JSON.stringify({ v: 'x', keeper: 1, recovery: A.recovery, workers: { 0: { name: 'w0', n: 0, did: w0.did, original: w0.did, placed: 'here', at: t }, 1: { name: 'w1', n: 0, did: w1.did, original: w1.did, placed: 'here', at: t } } }), { mode: 0o600 });
r = run('kin', w1.did, '--identity', opFile, '--json');
const o = JSON.parse(r.stdout) as { kin: boolean; worker: number; via: string; operator: string };
ok('the operator: worker 1 by the roster', r.status === 0 && o.kin && o.worker === 1 && o.via === 'roster' && o.operator === A.opDid, r.stdout + r.stderr);
r = run('kin', join(H, 'id', 'w1.bundle.json'), '--identity', opFile);
ok('the operator, a bundle file: "your agent 1: …"', r.status === 0 && r.stdout.startsWith(`your agent 1: ${w1.did}`), r.stdout + r.stderr);
r = run('kin', '--identity', me);
ok('kin with nothing named: usage, exit 2', r.status === 2, r.stderr);
done(import.meta.filename);
