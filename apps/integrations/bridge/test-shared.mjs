// SPDX-License-Identifier: AGPL-3.0-only
// What test-email.mjs and test-matrix.mjs share (not a test of its own): a test CA and its certificate for localhost (X.509 by
// hand as apps/kit/test/kit.test.mjs makes them, no openssl), and the end to end run on the in-process relay as test.mjs has it
// for Telegram: the operator, a desk hosted with a fake Claude SDK (apps/agent/sigelo-agent-host.ts), the bridge as a worker.
import { createHash, generateKeyPairSync, randomBytes, sign as cryptoSign } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function counter() {
  const c = { fails: 0, passes: 0 };
  c.ok = (v, m, d = '') => { v ? c.passes++ : c.fails++; console.log(`${v ? 'ok  ' : 'FAIL'} ${m}${v || !d ? '' : ` — ${d}`}`); };
  c.end = () => { console.log(c.fails === 0 ? `\nALL PASS (${c.passes})` : `\nFAIL (${c.fails} of ${c.passes + c.fails})`); process.exit(c.fails === 0 ? 0 : 1); };
  return c;
}
export const until = async (f, ms = 60000) => { const e = Date.now() + ms; while (!(await f()) && Date.now() < e) await new Promise((r) => setTimeout(r, 100)); return f(); };
export const AGENT = join(import.meta.dirname, '..', '..', 'agent');

const derOf = (tag, ...parts) => {
  const n = parts.reduce((a, p) => a + p.length, 0), len = n < 128 ? [n] : n < 256 ? [0x81, n] : [0x82, n >> 8, n & 255];
  const out = new Uint8Array(1 + len.length + n); out[0] = tag; out.set(len, 1);
  let o = 1 + len.length; for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const by = (...x) => Uint8Array.from(x), utf = (x) => new TextEncoder().encode(x);
const ECDSA_SHA256 = derOf(0x30, derOf(0x06, by(0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02)));
const x509Name = (cn) => derOf(0x30, derOf(0x31, derOf(0x30, derOf(0x06, by(0x55, 0x04, 0x03)), derOf(0x0c, utf(cn)))));
const x509Time = (ms) => derOf(0x17, utf(new Date(ms).toISOString().replace(/[-:T]/g, '').slice(2, 14) + 'Z'));
const pemOf = (der) => `-----BEGIN CERTIFICATE-----\n${Buffer.from(der).toString('base64').replace(/.{64}/g, '$&\n').replace(/\n?$/, '\n')}-----END CERTIFICATE-----\n`;
function testCert(cn, o = {}) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const now = Math.floor(Date.now() / 1000) * 1000, day = 86_400_000;
  const ext = o.ca ? derOf(0x30, derOf(0x06, by(0x55, 0x1d, 0x13)), derOf(0x01, by(0xff)), derOf(0x04, derOf(0x30, derOf(0x01, by(0xff)))))
    : derOf(0x30, derOf(0x06, by(0x55, 0x1d, 0x11)), derOf(0x04, derOf(0x30, derOf(0x82, utf(cn)))));
  const issuer = o.by?.signer ?? { cn, key: privateKey };
  const tbs = derOf(0x30, derOf(0xa0, derOf(0x02, by(2))), derOf(0x02, by(0x01, ...randomBytes(8))), ECDSA_SHA256, x509Name(issuer.cn),
    derOf(0x30, x509Time(now - day), x509Time(now + 90 * day)), x509Name(cn), publicKey.export({ type: 'spki', format: 'der' }), derOf(0xa3, derOf(0x30, ext)));
  const der = derOf(0x30, tbs, ECDSA_SHA256, derOf(0x03, by(0), cryptoSign('sha256', tbs, issuer.key)));
  return { cert: pemOf(der), key: privateKey.export({ type: 'pkcs8', format: 'pem' }), fp: createHash('sha256').update(der).digest('hex'), signer: { cn, key: privateKey } };
}
/** A test CA and a leaf for localhost it signs → { ca (PEM), cert, key } */
export function localhostTls() { const ca = testCert('sigelo bridge test CA', { ca: true }), leaf = testCert('localhost', { by: ca }); return { ca: ca.cert, cert: leaf.cert, key: leaf.key }; }

/**
 * The end to end run. o: { ok, D (temp dir), channel, config(B, file) → the config object (token files written by it),
 * A (the adapter), runOpts, scenario(ctx) }; ctx: { br, turns, opGets, approve(card), R (a PNG the agent attaches), PNG, H, APPROVAL_LABEL, logs }.
 * The fake Claude answers a channel turn "Hello about "<text>" from the desk"; a turn naming a file: "attach: <R>\nHere is ours.".
 */
export async function e2e(o) {
  const { ok, D } = o;
  const { CLI, hasRelay, NO_RELAY, startTestRelay, tmpHome, cliIn } = await import(join(AGENT, 'test-helpers.ts'));
  if (!hasRelay()) { console.log(`SKIP the ${o.channel} bridge on the relay: ${NO_RELAY}`); return; }
  const { load, run } = await import('./adapter.mjs');
  const H = await import(join(AGENT, 'sigelo-agent-host.ts'));
  const { APPROVAL_LABEL } = await import(join(AGENT, 'sigelo-agent-contact.ts'));
  const { attest, did } = await import('sigelo');
  const relay = await startTestRelay(D), endpoints = JSON.stringify(relay.endpoints);
  const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(3000, 7)]);
  const R = join(D, 'reply.png');
  writeFileSync(R, PNG);
  const turns = [], logs = [];
  const body = (t) => /\n---\n([\s\S]*)\n<\/untrusted-message>/.exec(t)?.[1];
  const result = (text) => ({ type: 'result', subtype: 'success', is_error: false, result: text, session_id: 's1' });
  H.setSdk({
    query({ prompt }) {
      const it = prompt[Symbol.asyncIterator]();
      return Object.assign((async function* () {
        for (;;) {
          const r = await it.next();
          if (r.done) return;
          const t = r.value.message.content;
          turns.push(t);
          const said = body(t);
          if (said === undefined) { yield result(`operator said: ${t}`); continue; }
          if (/\nfile: /.test(t)) { yield result(`attach: ${R}\nHere is ours.`); continue; }
          yield result(`Hello about "${said.split('\n').pop()}" from the desk`);
        }
      })(), { close() { void it.return?.(undefined); }, supportedModels: async () => [] });
    },
  });
  Object.assign(process.env, { SIGELO_RELAY: 'relay.test', SIGELO_SHORT_RELAY: 'relay.test', SIGELO_RELAY_ENDPOINTS: endpoints, SIGELO_RELAY_REGISTRY: 'off', SIGELO_KEY_PROVIDER: 'file' });
  const env = (h) => ({ PATH: process.env.PATH, SIGELO_KEY_PROVIDER: 'file', HOME: h, SIGELO_RELAY: 'relay.test', SIGELO_SHORT_RELAY: 'relay.test', SIGELO_RELAY_REGISTRY: 'off', SIGELO_RELAY_ENDPOINTS: endpoints });
  const V = tmpHome(`${o.channel}-desk`), W = tmpHome(`${o.channel}-op`), B = tmpHome(`${o.channel}-worker`);
  const cv = cliIn(env(V), V), cw = cliIn(env(W), W), cb = cliIn(env(B), B);
  const file = (h) => join(h, '.config', 'moadim', 'sigelo.local.json');
  const idOf = (h) => JSON.parse(readFileSync(file(h), 'utf8'));
  const t = () => Math.floor(Date.now() / 1000);
  let host = null, br = null;
  const errs = [], ce = console.error;
  console.error = (...a) => { errs.push(a.map(String).join(' ')); ce(...a); };
  const got = [];
  const opGets = async (f, ms = 60000) => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      const hit = got.find(f);
      if (hit) return hit;
      got.push(...(JSON.parse((await cw('inbox', '--wait', '3')).stdout || '{"messages":[]}').messages ?? []));
    }
    return got.find(f);
  };
  try {
    ok((await cv('init', '--no-recovery')).status === 0 && (await cw('init', '--no-recovery')).status === 0 && (await cb('init', '--no-recovery')).status === 0, `e2e ${o.channel}: three identities: the desk, its operator, the bridge`);
    const vDid = did(idOf(V).genesis), wDid = did(idOf(W).genesis);
    const code = (await cw('invite', '--long', '--name', 'desk')).stdout.trim();
    const [acc] = await Promise.all([cv('accept', code, '--name', 'operator', '--wait', '30'), cw('inbox', '--wait', '20')]);
    const opAtt = attest({ secret: Buffer.from(idOf(W).secret, 'hex'), iss: wDid, sub: vDid, iat: t() - 5, exp: t() + 30 * 86400, ctx: 'sigelo-relay/operator', admission: 'invite', admission_by: wDid, claims: { relay: 'relay.test' } });
    ok(acc.status === 0 && (await cv('add-issuer', JSON.stringify(idOf(W).genesis))).status === 0 && (await cv('add-attestation', JSON.stringify(opAtt))).status === 0, `e2e ${o.channel}: the desk pairs with its operator`, acc.stderr);
    const code2 = (await cv('invite', '--long', '--name', `bridge:${o.channel}`)).stdout.trim();
    const [acc2] = await Promise.all([cb('accept', code2, '--name', 'desk', '--wait', '30'), cv('inbox', '--wait', '20')]);
    ok(acc2.status === 0 && (await cv('tier', `bridge:${o.channel}`, 'own')).status === 0 && (await cb('tier', 'desk', 'own')).status === 0, `e2e ${o.channel}: the bridge paired with the desk, own to each other`, acc2.stderr);
    host = await H.startHost({ identity: file(V), spool: join(V, 'spool'), approveTimeout: 60, backoff: [50, 100], quiet: true, authStatus: async () => ({ state: 'signed_in' }) });
    ok(await opGets((m) => typeof m.content === 'string' && m.content.startsWith('Claude session started')) !== undefined, `e2e ${o.channel}: the desk hosted (a fake Claude)`);
    const cfgFile = join(B, `${o.channel}.json`);
    writeFileSync(cfgFile, JSON.stringify({ channel: o.channel, identity: file(B), desk: 'desk', allow: '*', reply_approval: false, file_max: 4 * 1048576, sigelo_agent: [process.execPath, CLI], ...o.config(B) }), { mode: 0o600 });
    process.env.HOME = B;
    br = await run(o.A, load(o.A, cfgFile), { log: (l) => logs.push(String(l)), every: 500, ...o.runOpts });
    ok(br.bridge.sig.deskIds.has(vDid), `e2e ${o.channel}: the bridge runs, the desk found among its contacts`);
    const approve = (card) => cw('send', 'desk', `yes ${card.content.code}`);
    await o.scenario({ br, turns, opGets, approve, R, PNG, H, APPROVAL_LABEL, logs, errs, B });
  } finally {
    console.error = ce;
    await br?.stop();
    await host?.close();
    await relay.close?.();
  }
}
