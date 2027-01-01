#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// deploy/check.mjs — the live checks of the relay after a deploy (deploy/deploy.sh runs it), from
// the outside, the way an agent meets it.
//
//   node deploy/check.mjs                         https://sigelo.ai and relay.sigelo.ai
//   node deploy/check.mjs --origin URL --relay HOST [--mqtt HOST:PORT] [--ws HOST:PORT] [--turn HOST]
//
// Checks: the front page (200, HTML) and its headers (HSTS, nosniff, a Content-Security-Policy, a
// Referrer-Policy, no cookie); /pay-monero.html (301 to /pro.html); each page sigelo.io moved here
// (moved-from-io.json: 200, HTML); https://<relay>/stats (404: the
// relay's counts stay on the host); /park/..\stats and /park/..%5cstats (400: a backslash in the path); /_stats/ (401 without its password); /llms.txt (200, text);
// /releases/latest/SHA256SUMS (200, text/plain, sha256sum lines; SKIP while no release is mirrored); https://<relay>/relay.json (200, JSON, CORS
// open, cached an hour, its first fields);
// https://<relay>/challenge?did=… (200, a relay-login body naming this relay, a whole pow_bits);
// https://<relay>/groups when the challenge says home (200, {ok, groups});
// MQTT over TLS on <relay>:8883 answering a CONNECT without credentials with CONNACK 4 (check
// `password`), and nothing else: 0 means the login was accepted, 3 the login rate or the relay
// itself failing (`internal`); a timeout or a closed socket is a failure too; the certificate on
// 8883 naming <relay> and nothing else (the broker parses untrusted packets: a key taken from it
// must be valid for no other name, sigelo.ai's pages included, so it holds a lineage of its
// own); and the certificate on 443 and on 8883 valid 14 more days (the broker's copy comes from
// certbot's deploy hook: a renewal that never reached it shows here); MQTT over WebSocket at
// wss://<relay>/mqtt: the upgrade answers 101 with subprotocol mqtt and the same CONNECT gets
// CONNACK 4 through it, and a plain GET /mqtt is refused (not 2xx); STUN on udp <relay>:3478 answers a
// Binding request with the address it came from (coturn, turnserver.conf); TURN over TLS on
// <turn>:443 (default turn.sigelo.ai with the default relay, else only when --turn names one): the
// TLS handshake with that server name answers with a certificate for it, valid 14 more days, and a
// STUN Binding request over it gets coturn's answer (nginx's stream routed the name to coturn); and
// relay.json comes without Sigelo-Seen-Loopback (nginx sees this check's own address, not
// 127.0.0.1: the PROXY protocol header and realip work, so the limits, X-Real-IP and the logs keep
// the client's address). Prints PASS/FAIL lines, then ALL PASS and exit
// 0, or FAIL and exit 1. No dependencies, node >= 22. Certificates are verified as any client
// does; for a test against a self-signed relay, NODE_EXTRA_CA_CERTS=<its cert>.
import { randomBytes } from 'node:crypto';
import dgram from 'node:dgram';
import tls from 'node:tls';
import { readFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const opts = { '--origin': 'https://sigelo.ai', '--relay': 'relay.sigelo.ai', '--mqtt': '', '--ws': '', '--turn': null };
for (let i = 0; i < argv.length; i += 2) {
  if (!(argv[i] in opts) || argv[i + 1] === undefined) { console.error(`check.mjs: unknown argument or missing value: ${argv[i]}`); process.exit(2); }
  opts[argv[i]] = argv[i + 1];
}
const ORIGIN = opts['--origin'].replace(/\/+$/, ''), RELAY = opts['--relay'];
const [MQTT_HOST, MQTT_PORT] = opts['--mqtt'] ? opts['--mqtt'].split(':') : [RELAY, '8883'];
const [WS_HOST, WS_PORT] = opts['--ws'] ? opts['--ws'].split(':') : [RELAY, '443'];
const TURN_HOST = opts['--turn'] ?? (RELAY === 'relay.sigelo.ai' ? 'turn.sigelo.ai' : ''), TURNS_PORT = 443;
// The DID of test-vectors.json's first vector: well-formed, public, from a documented seed. Asking a
// challenge for it costs the relay nothing it keeps (the nonce is stateless).
const PROBE_DID = 'did:sigelo:zF5FYbH5zNLX5pfd7DZUjPirXeAFzLVxrdFyCrnexdpBG';
const UA = 'sigelo-selfcheck/1 (+https://sigelo.ai/privacy)';
const DAYS = 14, STUN_PORT = 3478;

let n = 0, failed = 0;
const pass = (name) => { n++; console.log(`PASS ${name}`); };
const fail = (name, why) => { n++; failed++; console.log(`FAIL ${name}: ${why}`); };
const get = async (url) => {
  try {
    const r = await fetch(url, { redirect: 'manual', headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20000) });
    return { r, body: await r.text() };
  } catch (e) { return { err: e.cause?.code ?? e.cause?.errors?.[0]?.code ?? e.message }; }
};
// name, url, test(response, body) → '' when right, else what is wrong
const check = async (name, url, test) => {
  const { r, body, err } = await get(url);
  if (err) return fail(name, err);
  if (r.status !== 200) return fail(name, `status ${r.status}`);
  let why;
  try { why = test(r, body); } catch (e) { why = e.message; }
  return why ? fail(name, why) : pass(name);
};
const type = (r) => r.headers.get('content-type') ?? '';

await check('front page', `${ORIGIN}/`, (r, b) => (!type(r).startsWith('text/html') ? `content-type ${type(r)}` : !b.includes('<h1') ? 'no <h1>' : ''));
await check('front page headers', `${ORIGIN}/`, (r) => {
  const h = (k) => r.headers.get(k);
  const missing = [];
  if (!/max-age=[1-9]/.test(h('strict-transport-security') ?? '')) missing.push('Strict-Transport-Security');
  if (h('x-content-type-options') !== 'nosniff') missing.push('X-Content-Type-Options: nosniff');
  if (!h('content-security-policy')) missing.push('Content-Security-Policy');
  if (!h('referrer-policy')) missing.push('Referrer-Policy');
  if (h('set-cookie')) missing.push('no Set-Cookie');
  return missing.length ? `missing ${missing.join(', ')}` : '';
});
// The former pay page answers 301 to /pro.html, so a link to it still lands (nginx.conf).
{
  const { r, err } = await get(`${ORIGIN}/pay-monero.html`), name = '/pay-monero.html 301 to /pro.html';
  if (err) fail(name, err);
  else if (r.status !== 301 || !/\/pro\.html$/.test(r.headers.get('location') ?? '')) fail(name, `status ${r.status}, location ${r.headers.get('location')}`);
  else pass(name);
}
// The pages sigelo.io moved here (moved-from-io.json, the list sigelo.io's 301s follow): each answers here.
{
  const moved = JSON.parse(readFileSync(new URL('./moved-from-io.json', import.meta.url), 'utf8'));
  for (const s of moved.slugs) await check(`/${s}.html, moved from sigelo.io`, `${ORIGIN}/${s}.html`, (r, b) => (!type(r).startsWith('text/html') ? `content-type ${type(r)}` : !b.includes('<h1') ? 'no <h1>' : ''));
}
await check('llms.txt', `${ORIGIN}/llms.txt`, (r, b) => (!type(r).startsWith('text/') ? `content-type ${type(r)}` : !b.startsWith('# ') ? 'does not start with "# "' : ''));
// The apps' releases (deploy/mirror-apps.sh): the latest one's SHA256SUMS, as text, once one is mirrored; a 404 before the first is no failure.
{
  const name = '/releases/latest/SHA256SUMS', { r, body, err } = await get(`${ORIGIN}/releases/latest/SHA256SUMS`);
  if (err) fail(name, err);
  else if (r.status === 404) console.log(`SKIP ${name}: no release mirrored yet (deploy/mirror-apps.sh)`);
  else if (r.status !== 200 || !type(r).startsWith('text/plain') || !/^[0-9a-f]{64} [ *][A-Za-z0-9][A-Za-z0-9._-]*$/m.test(body)) fail(name, `status ${r.status}, content-type ${type(r)}`);
  else pass(name);
}
await check('relay.json', `https://${RELAY}/relay.json`, (r, b) => {
  if (!type(r).startsWith('application/json')) return `content-type ${type(r)}`;
  if (r.headers.get('access-control-allow-origin') !== '*') return 'Access-Control-Allow-Origin is not *';
  if (!/max-age=3600\b/.test(r.headers.get('cache-control') ?? '')) return 'Cache-Control lacks max-age=3600';
  const j = JSON.parse(b);
  const missing = ['name', 'software', 'version', 'source', 'limits'].filter((k) => j[k] === undefined);
  if (missing.length) return `missing ${missing.join(', ')}`;
  return j.endpoints?.mqtt_ws === `wss://${RELAY}/mqtt` ? '' : `endpoints.mqtt_ws ${JSON.stringify(j.endpoints?.mqtt_ws)}, want "wss://${RELAY}/mqtt"`;
});
// Port 443 goes through nginx's stream (nginx-stream.conf) with a PROXY protocol header; nginx.conf's
// realip makes the client's address $remote_addr. Were it not applied, every client would be 127.0.0.1
// (one bucket for every limit, X-Real-IP 127.0.0.1 to the relay), and relay.sigelo.ai says so.
await check(`https://${RELAY} sees this check's address, not 127.0.0.1`, `https://${RELAY}/relay.json`, (r) => (r.headers.get('sigelo-seen-loopback')
  ? 'Sigelo-Seen-Loopback: nginx sees 127.0.0.1 (the stream\'s PROXY protocol header or the realip lines are missing)' : ''));
// The relay's counts are usage metrics, the operator's only (deploy/stats.sh reads them on the host).
{
  const { r, body, err } = await get(`https://${RELAY}/stats`), name = '/stats 404 from outside (counts on the host only)';
  if (err) fail(name, err);
  else if (r.status !== 404 || body.includes('sigelo-relay-stats')) fail(name, `status ${r.status}${body.includes('sigelo-relay-stats') ? ', the counts' : ''}`);
  else pass(name);
}
// A backslash in the path (nginx.conf's server-level guard, auth.mjs badPath): fetch() would turn it
// into a slash, so the request goes out by hand, the path as written. 400, never the counts.
const rawStatus = (path) => new Promise((resolve) => {
  let got = '';
  const s = tls.connect({ host: RELAY, port: 443, servername: RELAY, timeout: 20000 }, () => {
    s.end(`GET ${path} HTTP/1.1\r\nHost: ${RELAY}\r\nUser-Agent: ${UA}\r\nConnection: close\r\n\r\n`);
  });
  s.setEncoding('latin1').on('data', (d) => { got += d; });
  const done = (err) => { s.destroy(); resolve(err ? { err } : { status: Number(/^HTTP\/1\.[01] (\d{3})/.exec(got)?.[1] ?? 0), body: got }); };
  s.on('end', () => done()).on('timeout', () => done('timeout')).on('error', (e) => done(e.code ?? e.message));
});
for (const path of ['/park/..\\stats', '/park/..%5cstats']) {
  const { status, body, err } = await rawStatus(path), name = `${path} 400 (a backslash in the path never reaches /stats)`;
  if (err) fail(name, err);
  else if (status !== 400 || body.includes('sigelo-relay-stats') || body.includes('identities')) fail(name, `status ${status}`);
  else pass(name);
}
// The visit statistics are behind basic auth: 401 without credentials, and nothing of them shown.
{
  const { r, body, err } = await get(`${ORIGIN}/_stats/`), name = '/_stats/ 401 without a password (basic auth)';
  if (err) fail(name, err);
  else if (r.status !== 401 || !/^Basic /i.test(r.headers.get('www-authenticate') ?? '') || /goaccess|sigelo relay: counts/i.test(body)) fail(name, `status ${r.status}, WWW-Authenticate ${r.headers.get('www-authenticate')}`);
  else pass(name);
}
let homes = false;
await check('/challenge', `https://${RELAY}/challenge?did=${PROBE_DID}`, (r, b) => {
  const j = JSON.parse(b), c = j.challenge ?? {};
  if (c.typ !== 'relay-login') return `challenge.typ ${JSON.stringify(c.typ)}, want "relay-login"`;
  if (c.relay !== RELAY) return `challenge.relay ${JSON.stringify(c.relay)}, want "${RELAY}" (RELAY_HOST)`;
  if (c.did !== PROBE_DID) return 'challenge.did is not the DID asked for';
  homes = j.home === 'sigelo-home/0';
  return Number.isInteger(j.pow_bits) ? '' : 'pow_bits is not a whole number';
});
// Home groups (GET /challenge says home): the listed supergroups through nginx, JSON from the relay.
if (homes) {
  await check('/groups', `https://${RELAY}/groups`, (r, b) => {
    const j = JSON.parse(b);
    return j.ok === true && Array.isArray(j.groups) ? '' : 'not the relay\'s {ok, groups} (nginx proxies /groups and /group/)';
  });
}

// An MQTT 3.1.1 CONNECT with no username or password: client id "sigelo-check", clean session,
// keepalive 60 s. The relay must refuse it with CONNACK 4 (check `password`: no username). Any
// other answer fails: the one check that sees from outside whether login still holds.
const CONNECT = Buffer.from([0x10, 24, 0, 4, 0x4d, 0x51, 0x54, 0x54, 4, 0x02, 0, 60, 0, 12, ...Buffer.from('sigelo-check')]);
const tlsProbe = (host, port, mqtt) => new Promise((resolve) => {
  let got = Buffer.alloc(0), days, san;
  const done = (v) => { s.destroy(); resolve({ days, san, ...v }); };
  const s = tls.connect({ host, port: Number(port), servername: host, timeout: 20000 }, () => {
    const c = s.getPeerCertificate();
    days = (Date.parse(c.valid_to) - Date.now()) / 86400e3;
    san = c.subjectaltname ?? '';
    if (!mqtt) return done({});
    s.write(CONNECT);
  });
  s.on('data', (d) => {
    got = Buffer.concat([got, d]);
    if (got.length < 4) return;
    done(got[0] === 0x20 && got[1] === 2 ? { connack: got[3] } : { err: `not a CONNACK: ${got.subarray(0, 4).toString('hex')}` });
  });
  s.on('timeout', () => done({ err: 'timeout' }));
  s.on('error', (e) => done({ err: e.code ?? e.message }));
  s.on('close', () => done({ err: 'closed before a CONNACK' }));
});

const m = await tlsProbe(MQTT_HOST, MQTT_PORT, true), mqttName = `MQTT CONNECT on ${MQTT_HOST}:${MQTT_PORT}`;
if (m.err) fail(mqttName, m.err);
else if (m.connack === 4) pass(`${mqttName} (CONNACK 4: a login without credentials refused, check password)`);
else if (m.connack === 0) fail(mqttName, 'CONNACK 0: the broker accepted a login without credentials');
else if (m.connack === 3) fail(mqttName, 'CONNACK 3: the login rate (check rate) or the relay itself failing (check internal); want 4');
else fail(mqttName, `CONNACK ${m.connack}, want 4 (a login without credentials refused, check password)`);
const brokerName = `certificate ${MQTT_HOST}:${MQTT_PORT} names ${RELAY} alone`;
if (m.san === undefined) fail(brokerName, m.err ?? 'no certificate');
else if (m.san !== `DNS:${RELAY}`) fail(brokerName, `it names ${JSON.stringify(m.san)}: the broker must hold a lineage of its own, for ${RELAY} alone (as root on the host: sh deploy/cert-lineage.sh --check, then without --check)`);
else pass(brokerName);
// MQTT over WebSocket on 443 (nginx location = /mqtt → the relay's HTTP port): the upgrade, then
// the CONNECT above in one masked binary frame; the answer, CONNACK, in unmasked frames.
const wsProbe = (host, port) => new Promise((resolve) => {
  let got = Buffer.alloc(0), head = null;
  const done = (v) => { s.destroy(); resolve(v); };
  const s = tls.connect({ host, port: Number(port), servername: host, timeout: 20000 }, () => {
    s.write(`GET /mqtt HTTP/1.1\r\nHost: ${host}\r\nUser-Agent: ${UA}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n`
      + `Sec-WebSocket-Key: c2lnZWxvLWNoZWNrLXdzMQ==\r\nSec-WebSocket-Protocol: mqtt\r\n\r\n`);
  });
  s.on('data', (d) => {
    got = Buffer.concat([got, d]);
    if (head === null) {
      const at = got.indexOf('\r\n\r\n');
      if (at < 0) return;
      head = got.subarray(0, at).toString('latin1'); got = got.subarray(at + 4);
      const status = Number(head.split(' ')[1]), proto = /\r\nsec-websocket-protocol: *([^\r]*)/i.exec(head)?.[1];
      if (status !== 101 || proto !== 'mqtt') return done({ err: `status ${status}, subprotocol ${JSON.stringify(proto ?? null)}; want 101, mqtt` });
      const mask = Buffer.from([0x5a, 0x17, 0xc3, 0x2e]), body = Buffer.from(CONNECT.map((b, i) => b ^ mask[i % 4]));
      s.write(Buffer.concat([Buffer.from([0x82, 0x80 | CONNECT.length]), mask, body]));
    }
    // The broker may write a packet in more than one frame: the payloads of small binary frames, joined.
    const mq = [];
    for (let i = 0; i + 2 <= got.length && (got[i + 1] & 0x7f) < 126 && i + 2 + got[i + 1] <= got.length; i += 2 + got[i + 1]) {
      if ((got[i] & 0x0f) !== 2 && (got[i] & 0x0f) !== 0) return done({ err: `a frame of opcode ${got[i] & 0x0f}, not binary` });
      mq.push(...got.subarray(i + 2, i + 2 + got[i + 1]));
    }
    if (mq.length < 4) return;
    done(mq[0] === 0x20 && mq[1] === 2 ? { connack: mq[3] } : { err: `not a CONNACK: ${Buffer.from(mq.slice(0, 4)).toString('hex')}` });
  });
  s.on('timeout', () => done({ err: 'timeout' }));
  s.on('error', (e) => done({ err: e.code ?? e.message }));
  s.on('close', () => done({ err: 'closed before a CONNACK' }));
});
const w = await wsProbe(WS_HOST, WS_PORT), wsName = `MQTT over WebSocket wss://${WS_HOST}:${WS_PORT}/mqtt`;
if (w.err) fail(wsName, w.err);
else if (w.connack === 4) pass(`${wsName} (101, subprotocol mqtt; CONNACK 4: a login without credentials refused)`);
else fail(wsName, `CONNACK ${w.connack}, want 4`);
{
  const { r, err } = await get(`https://${RELAY}/mqtt`), name = `a plain GET https://${RELAY}/mqtt refused`;
  if (err) fail(name, err);
  else if (r.status >= 200 && r.status < 300) fail(name, `status ${r.status}`);
  else pass(`${name} (${r.status})`);
}
const o = new URL(ORIGIN), webPort = o.port || 443;
const web = await tlsProbe(o.hostname, webPort, false);
for (const [name, p] of [[`certificate ${o.hostname}:${webPort}`, web], [`certificate ${MQTT_HOST}:${MQTT_PORT}`, m]]) {
  if (p.days === undefined) fail(name, p.err ?? 'no certificate');
  else if (p.days < DAYS) fail(name, `expires in ${p.days.toFixed(1)} days (renewal or its deploy hook failing)`);
  else pass(`${name} (${Math.floor(p.days)} days left)`);
}

// STUN on UDP 3478 (coturn, turnserver.conf): a Binding request answered with a success response
// naming the same transaction and an XOR-MAPPED-ADDRESS (the address this check came from).
const stunProbe = (host, port) => new Promise((resolve) => {
  const s = dgram.createSocket(host.includes(':') ? 'udp6' : 'udp4'), tx = randomBytes(12);
  const req = Buffer.concat([Buffer.from([0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42]), tx]);
  const t = setTimeout(() => { s.close(); resolve('no answer within 5 s'); }, 5000);
  s.on('message', (m) => {
    if (m.length < 20 || m.readUInt16BE(0) !== 0x0101 || !m.subarray(8, 20).equals(tx)) return;
    let ok = false;
    for (let o = 20; o + 4 <= m.length; o += 4 + Math.ceil(m.readUInt16BE(o + 2) / 4) * 4) if (m.readUInt16BE(o) === 0x0020) ok = true;
    clearTimeout(t); s.close(); resolve(ok ? '' : 'a success response without XOR-MAPPED-ADDRESS');
  });
  s.on('error', (e) => { clearTimeout(t); s.close(); resolve(e.code ?? e.message); });
  s.send(req, port, host);
});
{
  const why = await stunProbe(RELAY, STUN_PORT), name = `STUN on udp ${RELAY}:${STUN_PORT}`;
  if (why) fail(name, why); else pass(name);
}

// TURN over TLS on 443 (turns:, relay/turn.mjs): TLS with SNI <turn> → nginx's stream → coturn's TLS
// listener. The certificate is checked as any client does (the name, the chain), then one STUN Binding
// request over the TLS stream (RFC 8489 framing over TCP: the message as is), answered by coturn.
const stunTls = (host, port) => new Promise((resolve) => {
  const tx = randomBytes(12), req = Buffer.concat([Buffer.from([0, 1, 0, 0, 0x21, 0x12, 0xa4, 0x42]), tx]);
  let got = Buffer.alloc(0), days;
  const done = (v) => { s.destroy(); resolve({ days, ...v }); };
  const s = tls.connect({ host, port, servername: host, timeout: 20000 }, () => {
    days = (Date.parse(s.getPeerCertificate().valid_to) - Date.now()) / 86400e3;
    s.write(req);
  });
  s.on('data', (d) => {
    got = Buffer.concat([got, d]);
    if (got.length < 20 || got.length < 20 + got.readUInt16BE(2)) return;
    if (got.readUInt16BE(0) !== 0x0101 || !got.subarray(8, 20).equals(tx)) return done({ err: `not a Binding success for this request: ${got.subarray(0, 4).toString('hex')}` });
    let ok = false;
    for (let o = 20; o + 4 <= got.length; o += 4 + Math.ceil(got.readUInt16BE(o + 2) / 4) * 4) if (got.readUInt16BE(o) === 0x0020) ok = true;
    done(ok ? {} : { err: 'a success response without XOR-MAPPED-ADDRESS' });
  });
  s.on('timeout', () => done({ err: 'timeout' }));
  s.on('error', (e) => done({ err: e.code ?? e.message }));
  s.on('close', () => done({ err: 'closed before an answer (the name routed elsewhere, or coturn has no TLS listener)' }));
});
if (TURN_HOST) {
  const t = await stunTls(TURN_HOST, TURNS_PORT), name = `TURN over TLS: STUN on tls ${TURN_HOST}:${TURNS_PORT}`;
  if (t.err) fail(name, t.err); else pass(name);
  const cname = `certificate ${TURN_HOST}:${TURNS_PORT}`;
  if (t.days === undefined) fail(cname, t.err ?? 'no certificate');
  else if (t.days < DAYS) fail(cname, `expires in ${t.days.toFixed(1)} days (renewal or certbot-turn-hook.sh failing)`);
  else pass(`${cname} (${Math.floor(t.days)} days left)`);
}

console.log(failed ? `FAIL (${failed} of ${n})` : `ALL PASS (${n})`);
process.exit(failed ? 1 : 0);
