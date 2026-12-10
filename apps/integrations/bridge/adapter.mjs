// SPDX-License-Identifier: AGPL-3.0-only
// sigelo-bridge: the setup, config and run every channel with its own adapter shares (email.mjs, matrix.mjs).
// cli.mjs hands such a channel its arguments (`sigelo-bridge email …`); this file never imports cli.mjs (it is evaluating then).
// The adapter gives: { channel, label, note, questions(ask, say, o) → {fields, secrets}, load(c, cfg) → cfg, open(cfg, o) → net }
// and the net: the Bridge's { name, send, reply } plus start(store, onMessage) → { stop }, scrub(line), who (for the log line).
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { BRAKE, Bridge, FILE_MAX, QUOTA, Sigelo, Store, runCli } from './channel.mjs';

export const home = (p) => (typeof p === 'string' && p.startsWith('~/') ? homedir() + p.slice(1) : p);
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
const write600 = (f, s) => { writeFileSync(f, s, { mode: 0o600 }); chmodSync(f, 0o600); };

/** <channel>.json → what run() needs: the fields all channels share, then the adapter's own (A.load). Throws naming the field. */
export function load(A, file) {
  if (process.platform !== 'win32' && (statSync(file).mode & 0o077) !== 0) throw new Error(`${file} is readable by others (chmod 600)`);
  const c = JSON.parse(readFileSync(file, 'utf8'));
  if (c.channel !== A.channel) throw new Error(`channel: ${A.channel} (this file says ${JSON.stringify(c.channel)})`);
  if (typeof c.identity !== 'string') throw new Error('identity: the bridge\'s own identity file (setup enrols it)');
  if (typeof c.desk !== 'string' || c.desk === '') throw new Error('desk: the agent\'s contact name or DID on this bridge');
  const allow = c.allow ?? '*';
  if (allow !== '*' && !(Array.isArray(allow) && allow.every((x) => typeof x === 'string'))) throw new Error(`allow: "*" or a list of handles (${A.example})`);
  if (c.reply_approval !== undefined && typeof c.reply_approval !== 'boolean') throw new Error('reply_approval: true or false');
  for (const k of ['quota', 'brake', 'file_max']) if (c[k] !== undefined && (!Number.isSafeInteger(c[k]) || c[k] < 1)) throw new Error(`${k}: a whole number ≥ 1`);
  if (c.file_max > FILE_MAX) throw new Error(`file_max: at most ${FILE_MAX} (8 MiB, the file lane's cap)`);
  const identity = home(c.identity), base = identity.replace(/\.json$/, '');
  return A.load(c, {
    channel: c.channel, identity, desk: c.desk, allow, approve: c.reply_approval === true, quota: c.quota ?? QUOTA, brake: c.brake ?? BRAKE,
    fileMax: c.file_max ?? FILE_MAX, cli: c.sigelo_agent ?? 'sigelo-agent',
    spool: home(c.spool ?? `${base}.spool`), state: `${base}.${c.channel}.json`, tmp: `${base}.${c.channel}.tmp`,
  });
}

/** Runs until stop(): the watcher, the network, the desk's replies read every `every` ms. */
export async function run(A, cfg, o = {}) {
  const log = o.log ?? ((l) => process.stderr.write(`sigelo-bridge: ${l}\n`));
  const net = await A.open(cfg, { ...o, log });
  const say = (l) => log(net.scrub(l));
  const store = new Store(cfg.state);
  const sigelo = new Sigelo({ identity: cfg.identity, spool: cfg.spool, desk: cfg.desk, cli: cfg.cli, log: say, ...(o.sigeloRun && { run: o.sigeloRun }) });
  const desk = await sigelo.resolveDesk();
  const bridge = new Bridge({ net, sigelo, store, allow: cfg.allow, approve: cfg.approve, quota: cfg.quota, brake: cfg.brake, fileMax: cfg.fileMax, tmp: cfg.tmp, log: say });
  net.bridge = bridge;
  const stopWatch = o.watch === false ? () => {} : sigelo.watch();
  const onMessage = async (m) => { const r = await bridge.inbound(m); if (r !== 'sent') say(`${m.handle}: ${r}`); return r; };
  const conn = await net.start(store, onMessage);
  let busy = false;
  const timer = setInterval(() => {
    if (busy) return;
    busy = true;
    bridge.outboundOnce().catch((e) => say(e.message)).finally(() => { busy = false; });
  }, o.every ?? 1000);
  say(`${net.who} ↔ ${desk.name}${cfg.approve ? '; each reply waits for the operator\'s Allow' : ''}`);
  return { bridge, net, store, async stop() { clearInterval(timer); stopWatch(); await conn.stop(); } };
}

/**
 * The questions: the adapter's first (its credential checked live), then who may write, approvals, the enrol code, the desk.
 * Writes the secrets and the config (0600) and, when none is there, enrols the bridge's identity. → the config path.
 * o: { config?, dir?, ask, say, run?, cli?, ...the adapter's own (tests: fetch, ca) }
 */
export async function setup(A, o) {
  const dir = o.dir ?? defaultDir(), channel = A.channel, say = o.say;
  const config = o.config ?? join(dir, `${channel}.json`);
  mkdirSync(dirname(config), { recursive: true, mode: 0o700 });
  const identity = join(dirname(config), `${channel}.local.json`);
  say(A.note);
  const { fields, secrets } = await A.questions(o.ask, say, o);
  for (const [k, v] of Object.entries(secrets)) { const f = join(dirname(config), `${channel}.${k}`); write600(f, `${v}\n`); fields[`${k}_file`] = f; }
  const a = (await o.ask(`Who may write? * for anyone, or handles like ${A.example}, comma-separated [*]: `)).trim();
  const allow = a === '' || a === '*' ? '*' : a.split(',').map((x) => x.trim()).filter(Boolean);
  const approve = /^y/i.test((await o.ask('Approve each reply on your phone before it goes? [y/N]: ')).trim());
  if (!existsSync(identity)) {
    const code = (await o.ask(`Enrol code from your app (or on your machine: sigelo-agent enrol --name bridge:${channel}): `)).trim();
    const r = await (o.run ?? runCli)(o.cli ?? 'sigelo-agent', ['init', '--enrol', code, '--wait', '60', '--identity', identity]);
    if (r.code !== 0) throw new Error(`setup: init --enrol: ${String(r.err).trim().split('\n').pop()}`);
    say(`enrolled: ${identity}`);
  } else say(`identity: ${identity} (kept)`);
  const desk = (await o.ask('The desk: your agent\'s name here, or its DID [desk]: ')).trim() || 'desk';
  const c = { channel, identity, desk, ...fields, allow, reply_approval: approve, quota: QUOTA, brake: BRAKE, file_max: FILE_MAX };
  write600(config, JSON.stringify(c, null, 2) + '\n');
  say(`config: ${config}`);
  say(`Pair it with the desk, on the machine that runs the desk: sigelo-agent link bridge:${channel} ${desk} --purpose "${channel} customers" --name-a bridge:${channel} --operator`);
  say(`Then run: sigelo-bridge ${channel}${o.config ? ` --config ${config}` : ''}`);
  return config;
}

/** `sigelo-bridge <channel> [setup] [--config <file>]` for an adapter: setup exits; a run never returns (SIGINT, SIGTERM: exit 0). */
export async function main(A, args) {
  const err = (m) => { console.error(`sigelo-bridge: ${m}`); process.exit(2); };
  const i = args.indexOf('--config'), config = i < 0 ? undefined : args.splice(i, 2)[1];
  const verb = args.shift();
  if ((verb !== undefined && verb !== 'setup') || args.length > 0 || (i >= 0 && !config)) err(`usage: sigelo-bridge ${A.channel} [setup] [--config <file>]`);
  if (verb === 'setup') {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try { await setup(A, { config, ask: (q) => rl.question(q), say: (l) => console.log(l) }); } catch (e) { err(e.message); } finally { rl.close(); }
    process.exit(0);
  }
  let b;
  try { b = await run(A, load(A, config ?? join(defaultDir(), `${A.channel}.json`))); } catch (e) { err(e.message); }
  const bye = async () => { await b.stop(); process.exit(0); };
  process.on('SIGINT', bye).on('SIGTERM', bye);
  await new Promise(() => {});
}
