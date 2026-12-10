#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// sigelo-bridge telegram setup [--config <file>] [--webhook <https url>]   a few questions, the config (0600), the identity
// sigelo-bridge telegram [--config <file>]                                 runs: the watcher, the network, the replies
// Exit 2: bad config or usage (named on stderr). SIGINT or SIGTERM: exit 0.
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';
import { BRAKE, Bridge, FILE_MAX, privacyNote, QUOTA, Sigelo, Store, runCli } from './channel.mjs';
import { Telegram } from './telegram.mjs';

export const NETS = { telegram: Telegram };
const USAGE = 'usage: sigelo-bridge telegram [setup] [--config <file>] [--webhook <https url>]';
const home = (p) => (typeof p === 'string' && p.startsWith('~/') ? homedir() + p.slice(1) : p);
export const defaultDir = () => join(homedir(), '.config', 'sigelo-bridge');

/** A secret from a file only the owner can read (as ssh does); trimmed. */
export function secretFile(path, what) {
  if (typeof path !== 'string') throw new Error(`${what}: missing`);
  const st = statSync(path);
  if (process.platform !== 'win32' && (st.mode & 0o077) !== 0) throw new Error(`${what}: ${path} is readable by others (chmod 600)`);
  const s = readFileSync(path, 'utf8').trim();
  if (s === '') throw new Error(`${what}: ${path} is empty`);
  return s;
}

/** <channel>.json → what run() needs. Throws naming the field. */
export function load(file) {
  if (process.platform !== 'win32' && (statSync(file).mode & 0o077) !== 0) throw new Error(`${file} is readable by others (chmod 600)`);
  const c = JSON.parse(readFileSync(file, 'utf8'));
  if (!Object.hasOwn(NETS, c.channel)) throw new Error(`channel: one of ${Object.keys(NETS).join(', ')}`);
  if (typeof c.identity !== 'string') throw new Error('identity: the bridge\'s own identity file (setup enrols it)');
  if (typeof c.desk !== 'string' || c.desk === '') throw new Error('desk: the agent\'s contact name or DID on this bridge');
  const allow = c.allow ?? '*';
  if (allow !== '*' && !(Array.isArray(allow) && allow.every((x) => typeof x === 'string'))) throw new Error('allow: "*" or a list of handles (tg:12345)');
  if (c.reply_approval !== undefined && typeof c.reply_approval !== 'boolean') throw new Error('reply_approval: true or false');
  for (const k of ['quota', 'brake', 'file_max']) if (c[k] !== undefined && (!Number.isSafeInteger(c[k]) || c[k] < 1)) throw new Error(`${k}: a whole number ≥ 1`);
  if (c.file_max > FILE_MAX) throw new Error(`file_max: at most ${FILE_MAX} (8 MiB, the file lane's cap)`);
  const identity = home(c.identity), base = identity.replace(/\.json$/, '');
  let webhook = null;
  if (c.webhook != null) {
    let u;
    try { u = new URL(c.webhook.url); } catch { throw new Error('webhook.url: the public https URL Telegram posts to'); }
    if (u.protocol !== 'https:') throw new Error('webhook.url: https only (Telegram posts to 443, 80, 88 or 8443)');
    const [host, port] = String(c.webhook.listen ?? '127.0.0.1:8443').split(/:(?=\d+$)/);
    webhook = { url: u.href, host, port: Number(port), path: u.pathname, secret: secretFile(home(c.webhook.secret_file), 'webhook.secret_file') };
    if (!/^[A-Za-z0-9_-]{1,256}$/.test(webhook.secret)) throw new Error('webhook.secret_file: 1 to 256 of A-Z, a-z, 0-9, _ and - (Telegram\'s rule)');
  }
  return {
    channel: c.channel, identity, desk: c.desk, allow, approve: c.reply_approval === true, quota: c.quota ?? QUOTA, brake: c.brake ?? BRAKE,
    fileMax: c.file_max ?? FILE_MAX, token: secretFile(home(c.token_file), 'token_file'), cli: c.sigelo_agent ?? 'sigelo-agent', api: c.api,
    spool: home(c.spool ?? `${base}.spool`), state: `${base}.${c.channel}.json`, tmp: `${base}.${c.channel}.tmp`, webhook,
  };
}

/** Runs until stop(): the watcher, the network (polling or the webhook), the desk's replies read every `every` ms. */
export async function run(cfg, o = {}) {
  const log = o.log ?? ((l) => process.stderr.write(`sigelo-bridge: ${l}\n`));
  const net = new NETS[cfg.channel]({ token: cfg.token, api: cfg.api, fetch: o.fetch, log });
  const say = (l) => log(net.scrub(l));
  const store = new Store(cfg.state);
  const sigelo = new Sigelo({ identity: cfg.identity, spool: cfg.spool, desk: cfg.desk, cli: cfg.cli, log: say, ...(o.sigeloRun && { run: o.sigeloRun }) });
  const desk = await sigelo.resolveDesk();
  const me = await net.getMe();
  const bridge = new Bridge({ net, sigelo, store, allow: cfg.allow, approve: cfg.approve, quota: cfg.quota, brake: cfg.brake, fileMax: cfg.fileMax, tmp: cfg.tmp, log: say });
  const stopWatch = o.watch === false ? () => {} : sigelo.watch();
  const onUpdate = async (u) => { const m = net.toMessage(u); if (m === null) return; const r = await bridge.inbound(m); if (r !== 'sent') say(`${m.handle}: ${r}`); };
  let poller = null, srv = null;
  if (cfg.webhook) {
    await net.setWebhook(cfg.webhook.url, cfg.webhook.secret);
    srv = createServer(net.handler(cfg.webhook.path, cfg.webhook.secret, onUpdate));
    await new Promise((r) => srv.listen(cfg.webhook.port, cfg.webhook.host, r));
  } else poller = net.poll(store, onUpdate, { timeout: o.pollTimeout });
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    bridge.outboundOnce().catch((e) => say(e.message)).finally(() => { busy = false; });
  }, o.every ?? 1000);
  say(`@${me.username} ↔ ${desk.name}${cfg.webhook ? ` (webhook ${cfg.webhook.url}, listening on ${cfg.webhook.host}:${cfg.webhook.port})` : ' (long polling)'}${cfg.approve ? '; each reply waits for the operator\'s Allow' : ''}`);
  return {
    bridge, net, store,
    async stop() { clearInterval(timer); stopWatch(); poller?.stop(); srv?.close(); },
  };
}

/**
 * The questions (ask(q) → the answer), then the token and config files (0600) and, when none is there, the bridge's identity
 * enrolled under the operator (`sigelo-agent init --enrol`). → the config path. o: { channel, config?, webhook?, ask, say, fetch?, cli?, dir? }
 */
export async function setup(o) {
  const dir = o.dir ?? defaultDir(), channel = o.channel, say = o.say;
  const config = o.config ?? join(dir, `${channel}.json`);
  mkdirSync(dirname(config), { recursive: true, mode: 0o700 });
  const tokenFile = join(dirname(config), `${channel}.token`), identity = join(dirname(config), `${channel}.local.json`);
  say(privacyNote(NETS[channel] === Telegram ? 'Telegram' : channel));
  let token, me;
  for (;;) {
    token = (await o.ask('Bot token from @BotFather (/newbot): ')).trim();
    try { me = await new Telegram({ token, api: o.api, fetch: o.fetch }).getMe(); break; } catch (e) { say(`not a working token: ${String(e.message).split(token).join('<token>')}`); if (o.once) throw new Error('setup: no working token'); }
  }
  say(`bot @${me.username} (id ${me.id})`);
  writeFileSync(tokenFile, `${token}\n`, { mode: 0o600 }); chmodSync(tokenFile, 0o600);
  const a = (await o.ask('Who may write? * for anyone, or handles like tg:12345, comma-separated [*]: ')).trim();
  const allow = a === '' || a === '*' ? '*' : a.split(',').map((x) => x.trim()).filter(Boolean);
  const approve = /^y/i.test((await o.ask('Approve each reply on your phone before it goes? [y/N]: ')).trim());
  if (!existsSync(identity)) {
    const code = (await o.ask(`Enrol code from your app (or on your machine: sigelo-agent enrol --name bridge:${channel}): `)).trim();
    const r = await (o.run ?? runCli)(o.cli ?? 'sigelo-agent', ['init', '--enrol', code, '--wait', '60', '--identity', identity]);
    if (r.code !== 0) throw new Error(`setup: init --enrol: ${String(r.err).trim().split('\n').pop()}`);
    say(`enrolled: ${identity}`);
  } else say(`identity: ${identity} (kept)`);
  const desk = (await o.ask('The desk: your agent\'s name here, or its DID [desk]: ')).trim() || 'desk';
  let webhook = null;
  if (o.webhook) {
    const secretFileP = join(dirname(config), `${channel}.secret`);
    writeFileSync(secretFileP, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600 });
    webhook = { url: o.webhook, listen: '127.0.0.1:8443', secret_file: secretFileP };
  }
  const c = { channel, identity, desk, token_file: tokenFile, allow, reply_approval: approve, quota: QUOTA, brake: BRAKE, file_max: FILE_MAX, ...(webhook && { webhook }) };
  writeFileSync(config, JSON.stringify(c, null, 2) + '\n', { mode: 0o600 }); chmodSync(config, 0o600);
  say(`config: ${config}`);
  say(`Pair it with the desk, on the machine that runs the desk: sigelo-agent link bridge:${channel} ${desk} --purpose "${channel} customers" --name-a bridge:${channel} --operator`);
  say(`Then run: sigelo-bridge ${channel}${o.config ? ` --config ${config}` : ''}`);
  return config;
}

const main = (() => { try { return realpathSync(process.argv[1]) === fileURLToPath(import.meta.url); } catch { return false; } })();
if (main && process.argv[2] === 'whatsapp') await (await import('./whatsapp.mjs')).main(process.argv.slice(3)); else if (main) {
  const args = process.argv.slice(2), channel = args.shift();
  if (channel === 'email') await (await import('./email.mjs')).main(args);    // B3: its own setup and run (adapter.mjs); never returns
  if (channel === 'matrix') await (await import('./matrix.mjs')).main(args);  // B4: its own setup and run (adapter.mjs); never returns
  const flag = (k) => { const i = args.indexOf(k); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };
  const config = flag('--config'), webhook = flag('--webhook'), verb = args.shift();
  const err = (m) => { console.error(`sigelo-bridge: ${m}`); process.exit(2); };
  if (!Object.hasOwn(NETS, channel ?? '') || (verb !== undefined && verb !== 'setup') || args.length > 0) err(`${channel && !Object.hasOwn(NETS, channel) ? `${channel}: not built yet (telegram is)\n` : ''}${USAGE}`);
  if (verb === 'setup') {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try { await setup({ channel, config, webhook, ask: (q) => rl.question(q), say: (l) => console.log(l) }); } catch (e) { err(e.message); } finally { rl.close(); }
    process.exit(0);
  }
  let cfg, b;
  try { cfg = load(config ?? join(defaultDir(), `${channel}.json`)); b = await run(cfg); } catch (e) { err(e.message); }
  const bye = async () => { await b.stop(); process.exit(0); };
  process.on('SIGINT', bye).on('SIGTERM', bye);
}
