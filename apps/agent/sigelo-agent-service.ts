// SPDX-License-Identifier: AGPL-3.0-only
/**
 * `sigelo-agent service install | status | remove` (WATCH.md "Always on"): the listener as a service of this
 * machine, so an enrolled agent always gets its owner's messages, whether or not anything else of it runs
 * (0.1.17: "An agent MUST always get the owner messages. This must be app level"). The service runs
 * `sigelo-agent watch --spool <dir> --quiet` for one identity file: it holds the relay session, every own
 * message lands in <dir>/<id>.json, and `inbox` and the MCP `sigelo_inbox` beside it take them from there
 * (sigelo-agent-contact.ts readSpool: given once, never deleted) instead of logging in, which would evict it.
 *
 * One unit per identity: its name carries TAG, 8 hex of the sha256 of the identity file's path,
 * so several identities on one machine each get their own: sigelo-watch-<tag>.service, io.sigelo.watch.<tag>,
 * task sigelo-watch-<tag>. Never two units on one identity (the second crash-loops on its lock): install and remove
 * retire an install of the fixed legacy name (sigelo-watch.service with its sigelo-watch.timer, io.sigelo.watch, task
 * sigelo-watch) when it runs this identity (legacyFor), and leave it, said, when it runs another; status lists every
 * sigelo unit here with its identity and any two that claim one.
 *
 *   Linux    a systemd user unit, ~/.config/systemd/user/sigelo-watch-<tag>.service (Restart=always, RestartSec=15,
 *            an ExecStartPre waiting HOME_WAIT_S for its files, WantedBy=default.target), enabled and started with
 *            `systemctl --user enable --now`; `loginctl enable-linger` keeps it running after you log out. --system: a
 *            system unit instead (systemUnitOf: User=, RequiresMountsFor=, after network-online.target), printed; --apply: sudo
 *   macOS    a LaunchAgent, ~/Library/LaunchAgents/io.sigelo.watch.<tag>.plist (RunAtLoad, KeepAlive), loaded
 *            with `launchctl bootstrap gui/<uid>`
 *   Windows  not automated: the schtasks command to run once (ONLOGON), printed
 * At boot (HOSTING.md "Survives a reboot"; the default with --host, --boot for watch, --no-boot: at login only): the key must be
 * readable with nobody at the keyboard (keyAtBoot: a plain file, a sealed one with SIGELO_IDENTITY_PASSPHRASE_FILE, the key agent;
 * the OS keychain refused at install, the way out said); Linux: lingering on (loginctl enable-linger, else the root command
 * said; an app qube: the /rw/config/rc.local line), the unit's restart backoff RESTART_S growing to RESTART_MAX_S, never given up;
 * macOS: the LaunchAgent runs at login, --print-daemon prints a LaunchDaemon (at boot, sudo, no login keychain); Windows: the task
 * ONSTART as the user with its password (/RU, /RP). `service doctor` checks it all, one line each with its fix.
 * Parked (ENROL.md "Retire, reuse"): a worker handed over to its operator makes watch and host exit HANDED_OVER_EXIT (20)
 * with one line; the unit stays stopped. systemd: RestartPreventExitStatus and SuccessExitStatus 20 (inactive, not failed);
 * launchd cannot except an exit code, so KeepAlive is PathState: alive while <identity>.handed-over is absent (watch writes
 * it with that exit, removes it when it runs again); Windows' task runs once a logon, never restarted. A unit installed by
 * an earlier release restarts it every RestartSec: service install again, or service remove.
 *
 * `service install --host claude [--cwd DIR]`: the unit runs `sigelo-agent host claude` instead (sigelo-agent-host.ts: the
 * operator's messages go into a Claude session it holds), in DIR (default: where install ran), PATH kept so
 * the SDK finds `claude`; --folders, --dangerously-skip-permissions, --quiet-progress and --others data written into it (host claude's
 * flags). Before it is written, `claude auth status` is asked: not logged in is said, the unit installed all the same.
 * `service install --host acp [same flags] -- <agent command…>`: the unit runs `sigelo-agent host acp … -- <command…>`, the
 * command found on PATH at install and written as its absolute path (its directory put first in the unit's PATH); not
 * found: said, written as given (host acp tells the operator until it is there). No SDK and no login asked: the agent's own.
 * --start-timeout (host acp's only) and --approve-timeout (either host's) written into it as given, checked as a duration first.
 *
 * `service install | status | remove --ui` (design/platforms.md D0): the operator's page, `sigelo-agent ui --no-open` for the
 * operator's file, started at login and kept served at its local address; `sigelo-agent ui` then opens the running page in
 * the browser (the page's address in <file>.ui.url, 0600, sigelo-agent-ui.ts). One per operator file, named by the same tag:
 *   Linux    ~/.config/systemd/user/sigelo-ui-<tag>.service (Restart=always), systemctl --user enable --now
 *   macOS    ~/Library/LaunchAgents/io.sigelo.ui.<tag>.plist (RunAtLoad, KeepAlive), launchctl bootstrap gui/<uid>
 *   Windows  sigelo-ui-<tag>.cmd in the user's Startup folder (no admin, no scheduled task): at each login it starts the page
 *            in a minimised window (closing it stops the page; no restart), started once now; remove deletes it and stops
 *            the page this machine's lock names.
 *
 * SIGELO_SERVICE_DIR: where the unit, plist or Startup file is written (tests); SIGELO_SERVICE_DRY=1: nothing is run
 * (no systemctl, launchctl): what would run is printed; SIGELO_SERVICE_OS: linux, darwin or win32 instead of
 * this machine's (tests); SIGELO_SERVICE_SYSTEM_DIR: where --system units go (tests). Only --system --apply needs root (sudo).
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { contactLib, duration, lockHolder } from './sigelo-agent-contact.ts';
import { notFound, spawnArgs, which } from './sigelo-agent-exec.ts';
import { identityPath } from './sigelo-agent.ts';
import { HANDED_OVER_EXIT, handedOverOf, parkedPath } from './sigelo-agent-handover.ts';
import { bootTime, holderText, lockText, staleWhy } from './sigelo-agent-monero.ts';

/** The legacy fixed names (one identity per machine, in earlier releases; TIMER: an early install restarted the
 *  service with it); RESTART_S. */
export const UNIT = 'sigelo-watch.service', TIMER = 'sigelo-watch.timer', LABEL = 'io.sigelo.watch', TASK = 'sigelo-watch', RESTART_S = 15;
/** An identity's tag: 8 hex of the sha256 of its resolved path (no file needed: remove works after it is gone). */
export const tagOf = (identity: string): string => createHash('sha256').update(resolve(identity)).digest('hex').slice(0, 8);
/** An identity's own unit, LaunchAgent label and scheduled task names. */
export const namesOf = (identity: string): { unit: string; label: string; task: string } => {
  const t = tagOf(identity);
  return { unit: `sigelo-watch-${t}.service`, label: `${LABEL}.${t}`, task: `${TASK}-${t}` };
};
const note = (s: string): void => { process.stderr.write(`sigelo-agent: ${s}\n`); };
const say = (s: string): void => { process.stdout.write(`${s}\n`); };

/** What the service runs: node, this CLI, watch for `identity` spooling to `spool`; the environment it keeps. */
/** boot: started at boot, before anyone logs in (the default for --host; --boot for watch, --no-boot for a host): see bootOf.
 *  keyAgent: the key rests with the key agent (KEYS.md): a systemd unit wants and follows sigelo-key-agent.service. */
export interface Plan { node: string; cli: string; identity: string; spool: string; env: Record<string, string>; host?: 'claude' | 'acp'; acp?: string[]; cwd?: string; folders?: string; skipPermissions?: boolean; quietProgress?: boolean; others?: 'data'; installSdk?: boolean; startTimeout?: string; approveTimeout?: string; boot?: boolean; keyAgent?: boolean }
// The variables a watcher needs as this shell has them (the relay, the key's provider); never a secret.
// SIGELO_IDENTITY_PASSPHRASE_FILE and SIGELO_SDK_DIR are paths (a sealed key's passphrase file, the SDK's directory), never the
// secret itself: SIGELO_IDENTITY_PASSPHRASE is never written into a unit.
const KEPT = ['SIGELO_RELAY', 'SIGELO_RELAY_ENDPOINTS', 'SIGELO_RELAY_TRANSPORT', 'SIGELO_SHORT_RELAY', 'SIGELO_KEY_PROVIDER', 'SIGELO_KEY_AGENT', 'SIGELO_IDENTITY_PASSPHRASE_FILE', 'SIGELO_SDK_DIR', 'SIGELO_NAME', 'HTTPS_PROXY', 'NO_PROXY'];
export function planFor(identity: string, spool?: string, env: NodeJS.ProcessEnv = process.env, cli = process.argv[1] ?? '', o: { host?: 'claude' | 'acp'; acp?: string[]; cwd?: string; folders?: string; skipPermissions?: boolean; quietProgress?: boolean; others?: 'data'; installSdk?: boolean; startTimeout?: string; approveTimeout?: string } = {}): Plan {
  const id = resolve(identity);
  const kept = Object.fromEntries([...KEPT, ...(o.host ? ['PATH'] : [])].filter((k) => typeof env[k] === 'string' && env[k] !== '').map((k) => [k, env[k]!]));
  // host acp: the agent's command on PATH → its absolute path, its directory first in the unit's PATH (a service's PATH is short).
  let acp = o.host === 'acp' ? [...(o.acp ?? [])] : undefined;
  if (acp && acp.length > 0) {
    const f = which(acp[0]!, env);
    if (f !== null) {
      acp[0] = resolve(f);
      const d = dirname(acp[0]), path = (kept['PATH'] ?? '').split(delimiter).filter(Boolean);
      if (!path.includes(d)) kept['PATH'] = [d, ...path].join(delimiter);
    }
  }
  return { node: process.execPath, cli: resolve(cli), identity: id, spool: resolve(spool ?? `${id.replace(/\.json$/, '')}.spool`), env: { SIGELO_IDENTITY: id, ...kept },
    ...(o.host && { host: o.host, ...(acp && { acp }), cwd: resolve(o.cwd ?? process.cwd()), ...(o.folders !== undefined && { folders: resolve(o.folders) }), ...(o.skipPermissions && { skipPermissions: true }), ...(o.quietProgress && { quietProgress: true }), ...(o.others && { others: o.others }), ...(o.host === 'claude' && { installSdk: o.installSdk !== false }), ...(o.host === 'acp' && o.startTimeout !== undefined && { startTimeout: o.startTimeout }), ...(o.approveTimeout !== undefined && { approveTimeout: o.approveTimeout }) }) };
}
export const argsOf = (p: Plan): string[] => [p.node, p.cli, ...(p.host ? ['host', p.host] : ['watch']), '--identity', p.identity, '--spool', p.spool, ...(p.host && p.cwd ? ['--cwd', p.cwd] : []), ...(p.host && p.folders ? ['--folders', p.folders] : []), ...(p.host && p.skipPermissions ? ['--dangerously-skip-permissions'] : []), ...(p.host && p.quietProgress ? ['--quiet-progress'] : []), ...(p.host === 'claude' && p.installSdk ? ['--install-sdk'] : []), ...(p.host && p.others ? ['--others', p.others] : []), ...(p.host === 'acp' && p.startTimeout ? ['--start-timeout', p.startTimeout] : []), ...(p.host && p.approveTimeout ? ['--approve-timeout', p.approveTimeout] : []), '--quiet',
  ...(p.host === 'acp' && p.acp ? ['--', ...p.acp] : [])];
const what = (p: Plan): string => (p.host ? `sigelo-agent host ${p.host}` : 'sigelo-agent watch');

// systemd: a word with a space, a quote or a backslash in double quotes, escaped; % doubled (a specifier otherwise). A line
// break or another control character is refused (it would end the line and start a directive of its own); in ExecStart,
// $ doubled (a variable otherwise).
const sdWord = (w: string, exec = false): string => {
  if (/[\u0000-\u001f\u007f]/.test(w)) throw Object.assign(new Error(`service: ${JSON.stringify(w)} holds a line break or another control character: a unit cannot carry it; use a path or value without one`), { check: 'service_value' });
  const t = w.replace(/%/g, '%%').replace(/\$/g, exec ? '$$$$' : '$');
  return /[\s"\\]/.test(t) ? `"${t.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : t;
};
const sdExec = (w: string): string => sdWord(w, true);
/** The restart backoff of a unit: RESTART_S, growing in RESTART_STEPS to RESTART_MAX_S (systemd 254 and later; an older one
 *  ignores the two keys with a warning and keeps RESTART_S). */
export const RESTART_STEPS = 5, RESTART_MAX_S = 300;
/** How long a unit waits at its start for its program and the identity file (a home on its own volume, mounted late), s. */
export const HOME_WAIT_S = 300;
/** ExecStartPre: wait up to HOME_WAIT_S for the CLI and the identity file, one line when it waits and one when they came
 *  (or did not: exit 1, restarted with the backoff). A POSIX shell, so a CLI on that same late volume is waited for too. */
export function waitOf(p: Plan): string {
  const sh = `i=0; while [ ! -e "$1" ] || [ ! -e "$2" ]; do if [ $i -ge ${HOME_WAIT_S} ]; then echo "sigelo: $1 or $2 still missing after ${HOME_WAIT_S} s: is its volume mounted? retried with the restart backoff" >&2; exit 1; fi; [ $i -eq 0 ] && echo "sigelo: waiting up to ${HOME_WAIT_S} s for $1 and $2 (a home volume not mounted yet?)" >&2; i=$((i+1)); sleep 1; done; [ $i -gt 0 ] && echo "sigelo: $2 there after $i s" >&2; exit 0`;
  return `ExecStartPre=${['/bin/sh', '-c', sh, 'sigelo-wait', p.cli, p.identity].map(sdExec).join(' ')}`;
}
/** The [Service] lines both units share: the environment, the wait, the program, the restart backoff, the parked exit. */
const serviceLines = (p: Plan): string[] => [...Object.entries(p.env).map(([k, v]) => `Environment=${sdWord(`${k}=${v}`)}`), waitOf(p), `ExecStart=${argsOf(p).map(sdExec).join(' ')}`,
  `TimeoutStartSec=${HOME_WAIT_S + 60}`, 'Restart=always', `RestartSec=${RESTART_S}`, `RestartSteps=${RESTART_STEPS}`, `RestartMaxDelaySec=${RESTART_MAX_S}`, `RestartPreventExitStatus=${HANDED_OVER_EXIT}`, `SuccessExitStatus=${HANDED_OVER_EXIT}`];
/** The systemd user unit. No network-online.target: a user manager has none to order against, so the program waits for the
 *  network itself (the carrier retries with its backoff, WATCH_BACKOFF) and for its files (waitOf). StartLimitIntervalSec=0:
 *  never given up on, the backoff growing to RESTART_MAX_S. With the key agent: it wants and follows sigelo-key-agent.service (KEYS.md). */
export function unitOf(p: Plan): string {
  const ka = p.keyAgent ? ['Wants=sigelo-key-agent.service', 'After=sigelo-key-agent.service'] : [];
  return ['[Unit]', `Description=sigelo: receive your owner's messages (${what(p)})`, ...ka, 'StartLimitIntervalSec=0', '',
    '[Service]', ...serviceLines(p), '', '[Install]', 'WantedBy=default.target', ''].join('\n');
}
/** The system key agent's unit name for a user (sigelo-key-agent install-unit --system). */
export const systemKeyAgentOf = (user: string): string => `sigelo-key-agent-${user}.service`;
/** Where system units go (SIGELO_SERVICE_SYSTEM_DIR: tests). */
export const systemDir = (): string => process.env['SIGELO_SERVICE_SYSTEM_DIR'] || '/etc/systemd/system';
/**
 * `service install --system`: the same program as a SYSTEM unit, for a machine whose user manager may start before the home
 * volume (the user unit then is never seen at boot): run as `user`, after the volumes holding the identity, the CLI and the
 * work folder (RequiresMountsFor), after network-online.target (a system manager has it), at multi-user.target. With the key
 * agent: it wants its system unit (systemKeyAgentOf) and the user's runtime directory, where the socket is.
 */
export function systemUnitOf(p: Plan, u: { user: string; uid: number; home: string }): string {
  const mounts = [...new Set([dirname(p.identity), dirname(p.cli), ...(p.cwd ? [p.cwd] : [])])];
  const ka = p.keyAgent ? [`Wants=${systemKeyAgentOf(u.user)}`, `After=${systemKeyAgentOf(u.user)}`, `Requires=user-runtime-dir@${u.uid}.service`, `After=user-runtime-dir@${u.uid}.service`] : [];
  const env = { HOME: u.home, USER: u.user, ...(p.keyAgent && { XDG_RUNTIME_DIR: `/run/user/${u.uid}` }) };
  return ['[Unit]', `Description=sigelo: receive your owner's messages (${what(p)}, as ${u.user})`, 'Wants=network-online.target', 'After=network-online.target',
    `RequiresMountsFor=${mounts.map((m) => sdWord(m)).join(' ')}`, ...ka, 'StartLimitIntervalSec=0', '',
    '[Service]', `User=${sdWord(u.user)}`, ...Object.entries(env).map(([k, v]) => `Environment=${sdWord(`${k}=${v}`)}`), ...serviceLines(p), '', '[Install]', 'WantedBy=multi-user.target', ''].join('\n');
}
/** A unit read back: its ExecStart words and its Environment, as systemd splits them (the subset unitOf writes). */
export function parseUnit(text: string): { exec: string[]; env: Record<string, string>; restart: string | null; wanted: string | null; prevent: string | null } {
  const words = (s: string, exec = false): string[] => {
    const out: string[] = [];
    for (const m of s.matchAll(/"((?:[^"\\]|\\.)*)"|(\S+)/g)) { const w = (m[1] !== undefined ? m[1].replace(/\\(.)/g, '$1') : m[2]!).replace(/%%/g, '%'); out.push(exec ? w.replace(/\$\$/g, '$') : w); }
    return out;
  };
  const env: Record<string, string> = {};
  let exec: string[] = [], restart: string | null = null, wanted: string | null = null, prevent: string | null = null;
  for (const l of text.split('\n')) {
    const m = /^(\w+)=(.*)$/.exec(l);
    if (!m) continue;
    if (m[1] === 'Environment') for (const w of words(m[2]!)) { const i = w.indexOf('='); if (i > 0) env[w.slice(0, i)] = w.slice(i + 1); }
    if (m[1] === 'ExecStart') exec = words(m[2]!, true);
    if (m[1] === 'Restart') restart = m[2]!;
    if (m[1] === 'WantedBy') wanted = m[2]!;
    if (m[1] === 'RestartPreventExitStatus') prevent = m[2]!;
  }
  return { exec, env, restart, wanted, prevent };
}
const xml = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
/** The macOS LaunchAgent (at login); daemon: the LaunchDaemon variant (at boot, no login: /Library/LaunchDaemons, run as that
 *  user, HOME set; installed by a human with sudo, daemonSteps). */
export function plistOf(p: Plan, label = namesOf(p.identity).label, daemon?: { user: string; home: string }): string {
  const str = (s: string): string => `<string>${xml(s)}</string>`;
  const env = daemon ? { HOME: daemon.home, ...p.env } : p.env;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key>${str(label)}
${daemon ? `  <key>UserName</key>${str(daemon.user)}\n` : ''}  <key>ProgramArguments</key><array>${argsOf(p).map(str).join('')}</array>
  <key>EnvironmentVariables</key><dict>${Object.entries(env).map(([k, v]) => `<key>${xml(k)}</key>${str(v)}`).join('')}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>PathState</key><dict><key>${xml(parkedPath(p.identity))}</key><false/></dict></dict>
  <key>ThrottleInterval</key><integer>${RESTART_S}</integer>
  <key>StandardErrorPath</key>${str(`${p.spool}.log`)}
</dict></plist>
`;
}
/** The LaunchDaemon's file and the commands that put it in place (sudo: the human's), after the LaunchAgent is gone. */
export const daemonSteps = (label: string, uid: number): string[] => [`launchctl bootout gui/${uid}/${label}; rm -f ~/Library/LaunchAgents/${label}.plist`,
  `sudo cp ${label}.plist /Library/LaunchDaemons/ && sudo chown root:wheel /Library/LaunchDaemons/${label}.plist && sudo chmod 644 /Library/LaunchDaemons/${label}.plist`,
  `sudo launchctl bootstrap system /Library/LaunchDaemons/${label}.plist`];
/** Windows: the command to run once (not run here: a scheduled task's quoting and rights are the human's to check). boot: at
 *  startup as this user, whether logged on or not (/RU, /RP: schtasks asks the password once, so the task may run without a
 *  logon); else at logon. */
export const schtasksOf = (p: Plan, task = namesOf(p.identity).task, user?: string): string => `schtasks /Create ${p.boot ? `/SC ONSTART /RU ${/\s/.test(user ?? '') ? `"${user}"` : user ?? '%USERNAME%'} /RP` : '/SC ONLOGON'} /RL LIMITED /TN ${task} /TR "${argsOf(p).map((a) => (/\s/.test(a) ? `\\"${a}\\"` : a)).join(' ')}"`;

const platformOf = (): 'linux' | 'darwin' | 'win32' | 'other' => { const p = process.env['SIGELO_SERVICE_OS'] || process.platform; return ['linux', 'darwin', 'win32'].includes(p) ? p as 'linux' | 'darwin' | 'win32' : 'other'; };
const unxml = (s: string): string => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
/** The program arguments and environment of a written unit or LaunchAgent (null: unreadable). */
function readOf(file: string): { exec: string[]; env: Record<string, string> } | null {
  let t: string;
  try { t = readFileSync(file, 'utf8'); } catch { return null; }
  if (!file.endsWith('.plist')) { const u = parseUnit(t); return { exec: u.exec, env: u.env }; }
  const a = /<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(t)?.[1] ?? '', e = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(t)?.[1] ?? '';
  return { exec: [...a.matchAll(/<string>([\s\S]*?)<\/string>/g)].map((m) => unxml(m[1]!)),
    env: Object.fromEntries([...e.matchAll(/<key>([\s\S]*?)<\/key>\s*<string>([\s\S]*?)<\/string>/g)].map((m) => [unxml(m[1]!), unxml(m[2]!)])) };
}
/** The identity file a unit runs: its --identity, else its SIGELO_IDENTITY, else the default one (as sigelo-agent picks it
 *  for this user; an early install ran watch without --identity). null: no program arguments to read. */
export function identityOfRun(exec: string[], env: Record<string, string>): string | null {
  if (exec.length === 0) return null;
  const i = exec.indexOf('--identity');
  if (i >= 0 && exec[i + 1]) return resolve(exec[i + 1]!);
  return resolve(identityPath({ HOME: process.env['HOME'], XDG_CONFIG_HOME: process.env['XDG_CONFIG_HOME'], ...env }));
}
/** One identity file however its path is spelled (a symlink, a relative path): its real path when it exists. */
const keyOf = (p: string): string => { try { return realpathSync(p); } catch { return resolve(p); } };
const same = (a: string | null, b: string): boolean => a !== null && keyOf(a) === keyOf(b);
const runsOf = (x: string[]): string => (x[2] === 'host' ? `host ${x[3] ?? ''}`.trim() : x[2] ?? '');

export interface Unit { name: string; file: string; identity: string | null; runs: string; legacy: boolean; timer?: string }
/** Every sigelo unit (or LaunchAgent) in dir: its name, file, identity, what it runs, legacy or per identity; the legacy
 *  systemd service with its timer (sigelo-watch.timer, which an early install used to restart it) when that is there. */
export function unitsIn(dir: string, os: string): Unit[] {
  const re = os === 'darwin' ? /^io\.sigelo\.watch(\.[0-9a-f]{8})?\.plist$/ : /^sigelo-watch(-[0-9a-f]{8})?\.service$/;
  let names: string[] = [];
  try { names = readdirSync(dir).filter((f) => re.test(f)).sort(); } catch { return []; }
  return names.map((f) => {
    const r = readOf(join(dir, f)), legacy = !re.exec(f)![1];
    return { name: os === 'darwin' ? f.replace(/\.plist$/, '') : f, file: join(dir, f), identity: r ? identityOfRun(r.exec, r.env) : null, runs: runsOf(r?.exec ?? []), legacy,
      ...(legacy && os === 'linux' && existsSync(join(dir, TIMER)) && { timer: TIMER }) };
  });
}
/** This identity's own unit (always its per-identity name; a legacy install is retired, not reused). */
export function unitFor(dir: string, os: string, identity: string): { name: string; file: string } {
  const n = namesOf(identity);
  return os === 'darwin' ? { name: n.label, file: join(dir, `${n.label}.plist`) } : { name: n.unit, file: join(dir, n.unit) };
}
/** The units of `units` that claim one identity file between them (more than one: a conflict, the later ones crash-loop on its lock). */
export function conflictsOf(units: { name: string; identity: string | null }[]): { identity: string; units: string[] }[] {
  const by = new Map<string, { identity: string; units: string[] }>();
  for (const u of units) if (u.identity !== null) { const k = keyOf(u.identity), g = by.get(k) ?? { identity: u.identity, units: [] }; g.units.push(u.name); by.set(k, g); }
  return [...by.values()].filter((g) => g.units.length > 1);
}
const dirFor = (os: string): string => process.env['SIGELO_SERVICE_DIR'] || (os === 'darwin' ? join(homedir(), 'Library', 'LaunchAgents') : join(process.env['XDG_CONFIG_HOME'] || join(homedir(), '.config'), 'systemd', 'user'));
const dry = (): boolean => process.env['SIGELO_SERVICE_DRY'] === '1';
function run(cmd: string, args: string[]): { ok: boolean; out: string } {
  if (dry()) { note(`(dry run) ${[cmd, ...args].join(' ')}`); return { ok: true, out: '' }; }
  const f = which(cmd);
  if (f === null) return { ok: false, out: `${cmd} is not on this machine's PATH` };
  const a = spawnArgs(f, args), r = spawnSync(a.cmd, a.args, { encoding: 'utf8', shell: a.shell });
  if (notFound(r.status, r.error as { code?: string } | undefined)) return { ok: false, out: `${cmd} is not on this machine's PATH` };
  return { ok: r.status === 0, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() || (r.error?.message ?? '') };
}
/** A read-only question to systemctl, launchctl or schtasks: its output, '' when it fails or in a dry run (nothing run). */
const ask = (cmd: string, args: string[]): string => { if (dry()) return ''; const r = run(cmd, args); return r.ok ? r.out : ''; };
/** The same, its output whatever its exit (systemctl is-enabled says "disabled" with exit 1). */
const askAny = (cmd: string, args: string[]): string => (dry() ? '' : run(cmd, args).out);

// ---- at boot (HOSTING.md "Survives a reboot"): the key readable with nobody at the keyboard, linger, the checks of `service doctor`.
/**
 * Whether the identity's key can be read with nobody at the keyboard, by the unit's environment (env): a plain key file, yes;
 * a sealed file, only with SIGELO_IDENTITY_PASSPHRASE_FILE (a path the unit keeps; the passphrase itself is never written);
 * the OS keychain, no (it stays locked, or asks, until someone logs in); the key agent, when its socket answers is for the
 * doctor to see (agent: true). fix: the exact way out.
 */
export function keyAtBoot(identity: string, env: Record<string, string | undefined>): { ok: boolean; line: string; fix?: string; agent?: boolean } {
  let st: { secret?: unknown; provider?: unknown };
  try { st = JSON.parse(readFileSync(identity, 'utf8')) as typeof st; } catch (e) { return { ok: false, line: `${identity} cannot be read (${(e as Error).message})`, fix: 'check the path and its owner' }; }
  const sec = st.secret, prov = typeof sec === 'string' ? 'file' : (sec as { provider?: unknown } | null)?.provider;
  if (prov === 'file' && typeof sec === 'string') return { ok: true, line: 'a plain key file: read at boot' };
  if (prov === 'file' && (sec as { v?: unknown }).v === 'sigelo-seal/1') {
    const f = env['SIGELO_IDENTITY_PASSPHRASE_FILE'];
    if (f && existsSync(f)) return { ok: true, line: `sealed, its passphrase read from ${f} at boot` };
    return { ok: false, line: f ? `sealed, and its passphrase file ${f} is not there` : 'sealed under a passphrase the unit cannot give (SIGELO_IDENTITY_PASSPHRASE is never written into a unit)',
      fix: 'put the passphrase in a file only you can read (chmod 600), then install again with SIGELO_IDENTITY_PASSPHRASE_FILE=<that file> set' };
  }
  // Windows' DPAPI opens for a task that keeps the user's password (schtasks /RP): the profile loads with it, nobody typing.
  if (prov === 'keychain' && (sec as { store?: unknown }).store === 'dpapi') return { ok: true, line: 'sealed by Windows (DPAPI): read at boot by a task that keeps your password (/RP)' };
  if (prov === 'keychain') return { ok: false, line: 'in the OS keychain, which stays locked (or asks) until someone logs in',
    fix: 'move it to the key agent (sigelo-key-agent install-unit --store-plain, then sigelo-agent keys to-agent) or to a plain 0600 file (sigelo-agent keys unwrap --plain), then install again; or --no-boot: at login only' };
  if (prov === 'agent') return { ok: true, agent: true, line: 'held by the key agent: it must start at boot too' };
  return { ok: false, line: `an unknown key provider (${JSON.stringify(prov)})`, fix: 'sigelo-agent keys status' };
}
const userOf = (): string => { try { return process.env['USER'] || process.env['USERNAME'] || userInfo().username; } catch { return process.env['USER'] ?? 'me'; } };
/** Linux: the user's lingering (its user manager runs from boot, before and without a login): 'yes', 'no', or '' unknown. */
export function lingerOf(user = userOf()): string {
  const v = ask('loginctl', ['show-user', user, '-p', 'Linger', '--value']).split('\n')[0]!.trim();
  if (v === 'yes' || v === 'no') return v;
  return existsSync(join('/var/lib/systemd/linger', user)) ? 'yes' : '';
}
/** Qubes OS: an app qube (its root, /var/lib/systemd/linger with it, comes back from the template at each start). */
export const appQube = (): boolean => process.env['SIGELO_SERVICE_QUBE'] === '1' || (process.env['SIGELO_SERVICE_QUBE'] !== '0' && existsSync('/run/qubes/this-is-appvm'));
/** The line for /rw/config/rc.local (run as root at each start of an app qube) that turns lingering on again. */
export const rcLocalLine = (user = userOf()): string => `loginctl enable-linger ${user}`;
const RC_LOCAL = (): string => process.env['SIGELO_SERVICE_RC_LOCAL'] || '/rw/config/rc.local';

/** The legacy install (fixed names, before one unit per identity) and whether it runs `identity`. mine: its unit, plist or
 *  task names this identity file (by --identity, SIGELO_IDENTITY or the default path), or, its file not found, systemd
 *  says its main process is the one holding this identity's lock. null: no legacy install here. */
export interface Legacy { names: string[]; files: string[]; identity: string | null; mine: boolean }
export function legacyFor(dir: string, os: string, identity: string): Legacy | null {
  if (os === 'linux') {
    const where = (n: string): string | null => { if (existsSync(join(dir, n))) return join(dir, n); const f = ask('systemctl', ['--user', 'show', '-p', 'FragmentPath', '--value', n]).split('\n')[0]!.trim(); return f && existsSync(f) ? f : null; };
    const svc = where(UNIT), tmr = where(TIMER);
    if (svc === null && tmr === null) return null;
    const r = svc ? readOf(svc) : null, id = r ? identityOfRun(r.exec, r.env) : null;
    let mine = same(id, identity);
    if (id === null) { const h = lockHolder(identity), pid = ask('systemctl', ['--user', 'show', '-p', 'MainPID', '--value', UNIT]).trim(); mine = h !== null && pid === String(h.pid); }
    return { names: [...(tmr ? [TIMER] : []), UNIT], files: [tmr, svc].filter((f): f is string => f !== null), identity: id, mine };
  }
  if (os === 'darwin') {
    const f = join(dir, `${LABEL}.plist`);
    if (!existsSync(f)) return null;
    const r = readOf(f), id = r ? identityOfRun(r.exec, r.env) : null;
    return { names: [LABEL], files: [f], identity: id, mine: same(id, identity) };
  }
  if (os !== 'win32') return null;
  const x = ask('schtasks', ['/Query', '/TN', TASK, '/XML']);
  if (!x.includes('<Exec>')) return null;
  const words = (s: string): string[] => [...s.matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]!);
  const exec = [...words(unxml(/<Command>([\s\S]*?)<\/Command>/.exec(x)?.[1] ?? '')), ...words(unxml(/<Arguments>([\s\S]*?)<\/Arguments>/.exec(x)?.[1] ?? ''))];
  const id = identityOfRun(exec, {});
  return { names: [TASK], files: [], identity: id, mine: same(id, identity) };
}

// ---- --ui: the operator's page as a login service (design/platforms.md D0).
/** The page's unit, LaunchAgent label and Startup file for an operator file. */
export const uiNamesOf = (identity: string): { unit: string; label: string; startup: string } => {
  const t = tagOf(identity);
  return { unit: `sigelo-ui-${t}.service`, label: `io.sigelo.ui.${t}`, startup: `sigelo-ui-${t}.cmd` };
};
/** What the page service runs: node, this CLI, ui --no-open for `identity`; the environment it keeps (PATH: the keychain's tools). */
export interface UiPlan { node: string; cli: string; identity: string; env: Record<string, string> }
export function uiPlanFor(identity: string, env: NodeJS.ProcessEnv = process.env, cli = process.argv[1] ?? ''): UiPlan {
  const id = resolve(identity);
  // SIGELO_IDENTITY (the agents' directory the page lists) kept only when it names another file than the operator's.
  const keep = [...KEPT, 'PATH', 'XDG_CONFIG_HOME', ...(env['SIGELO_IDENTITY'] && resolve(env['SIGELO_IDENTITY']) !== id ? ['SIGELO_IDENTITY'] : [])];
  return { node: process.execPath, cli: resolve(cli), identity: id, env: Object.fromEntries(keep.filter((k) => typeof env[k] === 'string' && env[k] !== '').map((k) => [k, env[k]!])) };
}
export const uiArgsOf = (p: UiPlan): string[] => [p.node, p.cli, 'ui', '--no-open', '--identity', p.identity];
/** The page's systemd user unit. */
export const uiUnitOf = (p: UiPlan): string => ['[Unit]', 'Description=sigelo: your page at login (sigelo-agent ui)', '',
  '[Service]', ...Object.entries(p.env).map(([k, v]) => `Environment=${sdWord(`${k}=${v}`)}`), `ExecStart=${uiArgsOf(p).map(sdExec).join(' ')}`,
  // stdout carries the page's link with its key: never into the journal.
  'StandardOutput=null', 'Restart=always', `RestartSec=${RESTART_S}`, '', '[Install]', 'WantedBy=default.target', ''].join('\n');
/** The page's macOS LaunchAgent. */
export function uiPlistOf(p: UiPlan, label = uiNamesOf(p.identity).label): string {
  const str = (s: string): string => `<string>${xml(s)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key>${str(label)}
  <key>ProgramArguments</key><array>${uiArgsOf(p).map(str).join('')}</array>
  <key>EnvironmentVariables</key><dict>${Object.entries(p.env).map(([k, v]) => `<key>${xml(k)}</key>${str(v)}`).join('')}</dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>${RESTART_S}</integer>
  <key>StandardErrorPath</key>${str(`${p.identity.replace(/\.json$/, '')}.ui.log`)}
</dict></plist>
`;
}
/** Windows: the Startup folder's .cmd (CRLF; % doubled; a value with a quote or a line break left out, said by uiMain). */
export function uiStartupOf(p: UiPlan): string {
  const pc = (s: string): string => s.replace(/%/g, '%%'), q = (s: string): string => `"${pc(s)}"`;
  const env = Object.entries(p.env).filter(([k, v]) => k !== 'PATH' && !/["\r\n]/.test(v));
  const [node, cli, ...rest] = uiArgsOf(p);
  return ['@echo off', 'rem sigelo: your page at login (sigelo-agent service install --ui); stop it for good: sigelo-agent service remove --ui',
    ...env.map(([k, v]) => `set "${k}=${pc(v)}"`), `start "sigelo page" /min ${q(node!)} ${q(cli!)} ${rest.map((a) => (/[\s&^|<>()]/.test(a) ? q(a) : pc(a))).join(' ')}`, ''].join('\r\n');
}
const startupDir = (): string => process.env['SIGELO_SERVICE_DIR'] || join(process.env['APPDATA'] || join(homedir(), 'AppData', 'Roaming'), 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup');
/** The page now (a Windows Startup file run once, detached: its own minimised window); dry: said. */
function launch(file: string): void {
  if (dry()) { note(`(dry run) cmd /c ${file}`); return; }
  try { const c = spawn('cmd', ['/c', file], { detached: true, stdio: 'ignore', windowsHide: true }); c.on('error', () => {}); c.unref(); } catch {}
}

/** `service install | status | remove --ui` for the operator file `path`; → the exit code. */
function uiMain(sub: string, path: string, os: 'linux' | 'darwin' | 'win32' | 'other'): number {
  const p = uiPlanFor(path), n = uiNamesOf(p.identity), uid = process.getuid?.() ?? 0, h = lockHolder(p.identity), held = h?.kind === 'ui' ? h.pid : null;
  if (os === 'other') { say(`No login service on this system: run sigelo-agent ui --identity ${p.identity} yourself.`); return sub === 'status' ? 3 : 0; }
  const dir = os === 'win32' ? startupDir() : dirFor(os), file = join(dir, os === 'linux' ? n.unit : os === 'darwin' ? `${n.label}.plist` : n.startup);
  const name = os === 'linux' ? n.unit : os === 'darwin' ? n.label : n.startup;
  if (sub === 'install') {
    if (!existsSync(p.identity)) { note(`service: no operator identity at ${p.identity}: make it once from your 25 words: sigelo-agent keeper --from-words`); return 2; }
    mkdirSync(dir, { recursive: true });
    const again = existsSync(file);
    if (os === 'win32') {
      writeFileSync(file, uiStartupOf(p));
      const left = Object.entries(p.env).filter(([k, v]) => k !== 'PATH' && /["\r\n]/.test(v)).map(([k]) => k);
      if (left.length) note(`service: ${left.join(', ')} left out of ${file} (a quote or a line break in the value)`);
      say(`wrote ${file}: sigelo-agent ui for ${p.identity}, started at each login in a minimised window (closing it stops the page).`);
      if (held !== null) say(`A page runs already (pid ${held}): it stays; from the next login this one starts it.`);
      else { launch(file); say('started now.'); }
    } else if (os === 'linux') {
      writeFileSync(file, uiUnitOf(p), { mode: 0o644 });
      say(`wrote ${file}: sigelo-agent ui for ${p.identity}, restarted always`);
      const a = run('systemctl', ['--user', 'daemon-reload']), b = a.ok ? run('systemctl', ['--user', 'enable', '--now', n.unit]) : a;
      if (!b.ok) { note(`service: systemctl --user did not take it (${b.out}): the unit is written; start it with systemctl --user enable --now ${n.unit}`); return 1; }
      if (again) run('systemctl', ['--user', 'restart', n.unit]);
      say(`enabled and started (systemctl --user enable --now ${n.unit}). Its log: journalctl --user -u ${n.unit.replace(/\.service$/, '')}`);
    } else {
      writeFileSync(file, uiPlistOf(p, n.label), { mode: 0o644 });
      say(`wrote ${file}: sigelo-agent ui for ${p.identity}, kept alive`);
      if (again) run('launchctl', ['bootout', `gui/${uid}/${n.label}`]);
      const r = run('launchctl', ['bootstrap', `gui/${uid}`, file]);
      if (!r.ok) { note(`service: launchctl did not load it (${r.out}): load it with launchctl bootstrap gui/${uid} ${file}`); return 1; }
      say(`loaded (launchctl bootstrap gui/${uid}). Check: launchctl print gui/${uid}/${n.label}`);
    }
    if (held !== null && os !== 'win32') say(`A page runs already (pid ${held}, not this service): the service takes over once it stops.`);
    say('Open it: sigelo-agent ui (opens the running page in your browser). Calls work in the browser tab.');
    return 0;
  }
  if (sub === 'status') {
    const active = os === 'linux' ? (run('systemctl', ['--user', 'is-active', n.unit]).out.split('\n')[0] || 'inactive') : os === 'darwin' ? run('launchctl', ['print', `gui/${uid}/${n.label}`]).ok : null;
    say(JSON.stringify({ installed: existsSync(file), unit: name, file, active, running: held !== null, pid: held }, null, 2));
    if (held === null) note(`service: no page holds ${p.identity} now${existsSync(file) ? (os === 'win32' ? ': sign out and in, or run sigelo-agent ui' : '') : ': sigelo-agent service install --ui'}`);
    return held !== null ? 0 : 3;
  }
  const had = existsSync(file);
  if (os === 'linux') { run('systemctl', ['--user', 'disable', '--now', n.unit]); rmSync(file, { force: true }); run('systemctl', ['--user', 'daemon-reload']); }
  else if (os === 'darwin') { run('launchctl', ['bootout', `gui/${uid}/${n.label}`]); rmSync(file, { force: true }); }
  else {
    rmSync(file, { force: true });
    if (held !== null) { if (dry()) note(`(dry run) stop pid ${held}`); else try { process.kill(held); } catch {} }
  }
  say(had ? `removed ${file}; the page stopped.` : `no page service for ${p.identity} here (${file}); nothing removed.`);
  return 0;
}

/** A unit as systemd tells it: enabled?, its state, when it last started (s after boot), restarts, the result; null: not told. */
export interface UnitState { enabled: string; active: string; sub: string; startedS: number | null; restarts: number; result: string }
export function unitState(name: string, system = false): UnitState | null {
  const sc = system ? [] : ['--user'];
  const out = askAny('systemctl', [...sc, 'show', '-p', 'UnitFileState,ActiveState,SubState,ActiveEnterTimestampMonotonic,NRestarts,Result', name]);
  const v: Record<string, string> = {};
  for (const l of out.split('\n')) { const i = l.indexOf('='); if (i > 0) v[l.slice(0, i)] = l.slice(i + 1).trim(); }
  if (v['ActiveState'] === undefined) return null;
  const mono = Number(v['ActiveEnterTimestampMonotonic'] ?? 0);
  return { enabled: v['UnitFileState'] ?? '', active: v['ActiveState'], sub: v['SubState'] ?? '', startedS: mono > 0 ? Math.round(mono / 1e6) : null, restarts: Number(v['NRestarts'] ?? 0) || 0, result: v['Result'] ?? '' };
}
/** A started unit counts as started at boot within this many seconds of it. */
export const BOOT_START_S = 60;
/** The unit's last failure, as its log says it: the last sigelo line before systemd's last "exited" or "Failed" line. */
export function lastFailure(log: string): string | null {
  const ls = log.split('\n').map((l) => l.trim()).filter(Boolean);
  let end = ls.length;
  for (let i = ls.length - 1; i >= 0; i--) if (/Main process exited|Failed with result|Control process exited/.test(ls[i]!)) { end = i; break; }
  for (let i = end - 1; i >= 0; i--) if (/^sigelo(-agent|-key-agent)?:/.test(ls[i]!)) return ls[i]!;
  return null;
}
/** One unit's doctor lines: running since boot (or why not), its restarts and last failure. file: its unit file (written
 *  after this boot: just installed, a late start is no fault). */
function stateLines(line: (state: 'ok' | 'FIX' | '--', what: string, s: string) => void, what: string, name: string, system: boolean, file: string | null, fixHint: string): void {
  const st = unitState(name, system);
  if (st === null) { line('--', what, `${name}: systemctl did not say whether it runs`); return; }
  let fresh = false;
  try { fresh = file !== null && statSync(file).mtimeMs > bootTime(); } catch {}
  const at = st.startedS === null ? '' : st.startedS < 120 ? `${st.startedS} s after boot` : `${Math.round(st.startedS / 60)} min after boot`;
  if (st.active === 'active') {
    if (st.startedS === null || st.startedS <= BOOT_START_S) line('ok', what, `${name} active, started ${at || 'at boot'}`);
    else if (fresh) line('ok', what, `${name} active, started ${at} (installed after this boot: reboot, then service doctor again)`);
    else line('FIX', what, `${name} active, but started ${at}: it did not start at boot (${fixHint})`);
  } else if (st.enabled === 'enabled') line('FIX', what, `${name} enabled but not running since boot (${st.active}${st.sub ? `/${st.sub}` : ''}${st.result && st.result !== 'success' ? `, ${st.result}` : ''}): ${system ? 'journalctl' : 'journalctl --user'} -u ${name}`);
  else line('--', what, `${name} ${st.active}`);
  if (st.restarts > 0) {
    const f = lastFailure(askAny('journalctl', [...(system ? [] : ['--user']), '-u', name, '-n', '200', '-o', 'cat', '--no-pager']));
    line('--', what, `${name} restarted ${st.restarts} time${st.restarts === 1 ? '' : 's'} since it was started${f ? `; last failure: ${f}` : ''}`);
  }
}
/** The lock files beside an identity (<base>.*.lock, <base>.ui.pid), each with its holder: stale (broken at the next start, one
 *  line), held by a running process (normal for the .ui.pid of a running watcher or host; a .lock held a minute: a hang). */
export function locksOf(identity: string): { file: string; state: 'stale' | 'held' | 'elsewhere'; text: string; hung: boolean }[] {
  const d = dirname(identity), base = identity.replace(/\.json$/, '').slice(d.length + 1), out: { file: string; state: 'stale' | 'held' | 'elsewhere'; text: string; hung: boolean }[] = [];
  let names: string[] = [];
  try { names = readdirSync(d).filter((f) => f.startsWith(`${base}.`) && (f.endsWith('.lock') || f === `${base}.ui.pid`)).sort(); } catch { return out; }
  for (const n of names) {
    const f = join(d, n);
    let raw = '', mt = Date.now();
    try { raw = readFileSync(f, 'utf8'); mt = statSync(f).mtimeMs; } catch { continue; }
    const l = lockText(raw), pid = /^\d+/.exec(l.first)?.[0], why = staleWhy(raw, mt);
    if (l.host !== null) out.push({ file: f, state: 'elsewhere', text: `held on ${l.host} (pid ${pid ?? '?'})`, hung: false });
    else if (why !== null) out.push({ file: f, state: 'stale', text: `${pid ? `pid ${pid}` : 'no pid in it'}, stale (${why}): broken at the next start, one line`, hung: false });
    else out.push({ file: f, state: 'held', text: pid ? `held by ${holderText(raw)} (alive)` : 'held, no pid in it (an older release\'s)', hung: n.endsWith('.lock') && Date.now() - mt > 60_000 });
  }
  return out;
}

/**
 * `service doctor`: what a reboot needs, one line a check, "ok", "FIX" (with the fix) or "--" (said, not wrong): this identity's
 * unit installed and enabled; lingering (Linux; an app qube: the rc.local line too); the key readable at boot (by the unit's own
 * environment); host claude: the SDK loads, Claude's login; the relay reached. → 0 when nothing needs a fix, else 1.
 */
async function doctor(p0: Plan, os: string, u: { name: string; file: string }, n: { unit: string; label: string; task: string }, uid: number): Promise<number> {
  const out: string[] = [];
  let bad = 0;
  const line = (state: 'ok' | 'FIX' | '--', what: string, s: string): void => { if (state === 'FIX') bad++; out.push(`${state === 'ok' ? 'ok  ' : state === 'FIX' ? 'FIX ' : '--  '} ${what}: ${s}`); };
  // The unit as written: what it runs and its environment (the key is read with that, not this shell's).
  let runs = '', env: Record<string, string | undefined> = { ...process.env };
  if (os === 'linux' || os === 'darwin') {
    const r = readOf(u.file), sf = join(systemDir(), u.name), sys = os === 'linux' ? readOf(sf) : null;
    // The system unit (service install --system): checked as the user unit is; both on one identity: one crash-loops on its lock.
    if (sys !== null) {
      runs = runsOf(sys.exec); env = { ...process.env, ...sys.env };
      const en = askAny('systemctl', ['is-enabled', u.name]).split('\n')[0]!.trim();
      if (en === 'enabled') { line('ok', 'system', `${sf} enabled (${runs})`); stateLines(line, 'system', u.name, true, sf, 'journalctl -b -u ' + u.name); }
      else line('FIX', 'system', `${sf} is ${en || 'not enabled'}: sudo systemctl enable --now ${u.name}`);
      if (r !== null) line('FIX', 'unit', `${u.file} too: two units on one identity, one crash-loops on its lock: sigelo-agent service remove (the user unit)`);
    } else if (r === null) line('FIX', 'unit', `none for ${p0.identity} (${u.file}): sigelo-agent service install --host claude --cwd <dir>`);
    else {
      runs = runsOf(r.exec); env = { ...process.env, ...r.env };
      if (os === 'linux') {
        const en = askAny('systemctl', ['--user', 'is-enabled', u.name]).split('\n')[0]!.trim();
        if (en === 'enabled') line('ok', 'unit', `${u.name} enabled (${runs})`);
        else line('FIX', 'unit', `${u.name} is ${en || 'not enabled'}: systemctl --user enable --now ${u.name}`);
        if (en === 'enabled') stateLines(line, 'unit', u.name, false, u.file, 'the user manager may have started before your home was there: sigelo-agent service install --system');
      } else {
        const ld = run('launchctl', ['print', `gui/${uid}/${u.name}`]).ok;
        line(ld ? 'ok' : 'FIX', 'unit', ld ? `${u.name} loaded (${runs}); a LaunchAgent starts at login (at boot: --print-daemon)` : `${u.name} not loaded: launchctl bootstrap gui/${uid} ${u.file}`);
      }
    }
  } else if (os === 'win32') {
    const x = ask('schtasks', ['/Query', '/TN', n.task, '/XML']);
    if (!x.includes('<Exec>')) line('FIX', 'unit', `no task ${n.task}: sigelo-agent service install --host claude prints the command`);
    else {
      const boot = x.includes('<BootTrigger>');
      const a = unxml(/<Arguments>([\s\S]*?)<\/Arguments>/.exec(x)?.[1] ?? '');
      runs = /\bhost (claude|acp)\b/.exec(a)?.[0] ?? 'watch';
      line(boot ? 'ok' : 'FIX', 'unit', boot ? `task ${n.task} at startup (${runs})` : `task ${n.task} starts at logon only: install again (it prints the startup task)`);
    }
  } else line('--', 'unit', 'no service manager known here: start sigelo-agent yourself');
  const sysOnly = os === 'linux' && existsSync(join(systemDir(), u.name)) && !existsSync(u.file);
  if (os === 'linux' && !sysOnly) {
    const me = userOf(), lg = lingerOf(me);
    if (lg === 'yes') line('ok', 'linger', `on for ${me}: the unit starts at boot, before anyone logs in`);
    else line('FIX', 'linger', `${lg === 'no' ? 'off' : 'not known'} for ${me}: sudo loginctl enable-linger ${me}`);
    if (appQube()) {
      let rc = '';
      try { rc = readFileSync(RC_LOCAL(), 'utf8'); } catch {}
      const has = rc.split('\n').some((l) => l.trim() === rcLocalLine(me) || l.trim().startsWith(`${rcLocalLine(me)} `));
      line(has ? 'ok' : 'FIX', 'qubes', has ? `${RC_LOCAL()} turns lingering on at each start` : `an app qube resets lingering at each start: add "${rcLocalLine(me)}" to ${RC_LOCAL()} (as root)`);
    }
  }
  const k = keyAtBoot(p0.identity, env);
  if (!k.ok) line('FIX', 'key', `${k.line}: ${k.fix}`);
  else if (k.agent) {
    const sock = env['SIGELO_KEY_AGENT'];
    const en = os === 'linux' ? askAny('systemctl', ['--user', 'is-enabled', 'sigelo-key-agent.service']).split('\n')[0]!.trim() : '';
    if (!sock) line('FIX', 'key', `${k.line}, and the unit has no SIGELO_KEY_AGENT: install again with it set`);
    else if (os === 'linux' && en !== 'enabled' && !existsSync(join(systemDir(), systemKeyAgentOf(userOf())))) line('FIX', 'key', `${k.line}: sigelo-key-agent install-unit --store-plain && systemctl --user enable --now sigelo-key-agent`);
    else {
      line('ok', 'key', `${k.line} (${sock})`);
      if (os === 'linux') { const ks = existsSync(join(systemDir(), systemKeyAgentOf(userOf()))), kn = ks ? systemKeyAgentOf(userOf()) : 'sigelo-key-agent.service'; stateLines(line, 'key agent', kn, ks, null, ks ? `journalctl -b -u ${kn}` : 'sigelo-key-agent install-unit --system'); }
    }
  } else line('ok', 'key', k.line);
  if (runs === 'host claude') {
    const H = await import('./sigelo-agent-host.ts');
    const at = await H.sdkWhere(H.SDK_MODULE, H.sdkDir({ ...process.env, ...env } as NodeJS.ProcessEnv));
    line(at !== null ? 'ok' : 'FIX', 'sdk', at !== null ? `the Claude Agent SDK loads (${at})` : 'the Claude Agent SDK does not load: sigelo-agent sdk install (the unit\'s --install-sdk tries it at each start too)');
    const st = await H.claudeAuthStatus();
    line('--', 'login', st.state === 'signed_in' ? `Claude is signed in${st.account ? ` (${st.account})` : ''}` : st.state === 'signed_out'
      ? 'Claude is not signed in here: after the start your app gets one message and its Sign in' : 'claude auth status did not answer (claude not on this PATH?)');
  }
  // The relay: its HTTPS address answers (any status: the network and the relay are there).
  const { lib } = await contactLib();
  let relay = env['SIGELO_RELAY'] || lib.DEFAULT_RELAY, url = '';
  try { url = lib.endpointOf(relay, env['SIGELO_RELAY_ENDPOINTS'] ? JSON.parse(env['SIGELO_RELAY_ENDPOINTS']) as object : {}).http; } catch (e) { relay = `${relay} (${(e as Error).message})`; }
  let why = '';
  if (url !== '') try { await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(DOCTOR_NET_MS) }); } catch (e) { why = String((e as { cause?: { code?: string } }).cause?.code ?? (e as Error).message); }
  else why = 'no address';
  line(why === '' ? 'ok' : 'FIX', 'network', why === '' ? `the relay ${relay} answers (${url})` : `the relay ${relay} does not answer (${why}): check the network here; the host waits for it and retries by itself`);
  // The locks beside the identity, each with its holder (a stale one is broken at the next start; a .lock held a minute: a hang).
  for (const k of locksOf(p0.identity)) line(k.hung ? 'FIX' : '--', 'lock', `${k.file}: ${k.text}${k.hung ? ', for over a minute: that process hangs' : ''}`);
  for (const l of out) say(l);
  if (bad > 0) note(`service doctor: ${bad} to fix before a reboot`);
  else if (os === 'linux') note(`service doctor: after a reboot, every unit above should say active, started within ${BOOT_START_S} s of boot`);
  return bad === 0 ? 0 : 1;
}
/** How long `service doctor` waits for the relay's answer (ms). */
export const DOCTOR_NET_MS = 5000;

export const USAGE = `service install [--spool <dir>] [--boot | --no-boot] [--host claude|acp [--cwd <dir>] [--folders <dir>] [--dangerously-skip-permissions] [--quiet-progress] [--others data] [--approve-timeout <s|10m>] [--start-timeout <s|5m>] [--print-daemon]] [--system [--apply]] [-- <agent command…>] | service status | service doctor | service remove [--system [--apply]]
      the listener as a service of this machine, one per identity (systemd user unit sigelo-watch-<tag>; macOS LaunchAgent;
      Windows: the step printed): sigelo-agent watch --spool <dir> --quiet for this identity, restarted always; inbox and
      the MCP read its spool; --host claude: it runs host claude instead (a Claude session in <dir>, default here, fed the
      operator's messages; --folders: the folders the operator's app may pick from, default the home folder); --host acp
      -- <agent command…>: host acp with that agent, its command found on PATH now and written as its full path (--start-timeout passed on; --approve-timeout to either host); an earlier sigelo-watch (and its timer) running this identity is retired; status lists every
      sigelo unit here and any two that claim one identity. --boot (the default with --host; --no-boot: at login only): it starts
      at boot with nobody logged in (Linux: loginctl enable-linger; Windows: a task at startup; macOS: a LaunchAgent at login,
      --print-daemon prints the LaunchDaemon for boot); a key only a login can open (the OS keychain) is refused, the way out said.
      --system (Linux): a system unit instead (run as you, after the home volume and the network), printed for review; --apply
      installs it with sudo and retires the user unit. doctor: one line per check (each unit enabled, running since boot, its
      restarts and last failure; linger, key readable at boot, SDK, Claude's login, the relay reached, stale locks), each with its fix
service install --ui | service status --ui | service remove --ui
      your page (sigelo-agent ui) at login, kept served on this machine: systemd user unit, macOS LaunchAgent, Windows
      Startup folder; then sigelo-agent ui opens it in the browser`;

/** sigelo-agent service …; → the exit code. */
export async function main(path: string, rest: string[]): Promise<number> {
  const [sub, ...args] = rest, os = platformOf();
  // --ui: the operator's page (cli.ts passes the operator file); nothing else goes with it.
  if (args.includes('--ui')) {
    if (args.length !== 1 || !['install', 'status', 'remove'].includes(sub ?? '')) { note(`usage: ${USAGE}`); return 2; }
    return uiMain(sub!, path, os);
  }
  // --host acp: the agent's command is everything after the first --.
  const dd = args.indexOf('--'), more = dd >= 0 ? args.slice(0, dd) : args, agent = dd >= 0 ? args.slice(dd + 1) : undefined;
  const f: Record<string, string> = {};
  let skip = false, quietProgress = false, bootFlag: boolean | null = null, printDaemon = false, system = false, apply = false;
  for (let i = 0; i < more.length; i += 2) {
    const k = more[i]!, v = more[i + 1];
    if (k === '--dangerously-skip-permissions' && sub === 'install' && !skip) { skip = true; i--; continue; }
    if (k === '--quiet-progress' && sub === 'install' && !quietProgress) { quietProgress = true; i--; continue; }
    if ((k === '--boot' || k === '--no-boot') && sub === 'install' && bootFlag === null) { bootFlag = k === '--boot'; i--; continue; }
    if (k === '--print-daemon' && sub === 'install' && !printDaemon) { printDaemon = true; i--; continue; }
    if (k === '--system' && (sub === 'install' || sub === 'remove') && !system) { system = true; i--; continue; }
    if (k === '--apply' && (sub === 'install' || sub === 'remove') && !apply) { apply = true; i--; continue; }
    if (!['--spool', '--host', '--cwd', '--folders', '--others', '--start-timeout', '--approve-timeout'].includes(k) || v === undefined || f[k] !== undefined || sub !== 'install') { note(`usage: ${USAGE}`); return 2; }
    f[k] = v;
  }
  if (f['--host'] === 'acp' && sub === 'install' && (agent === undefined || agent.length === 0 || agent[0] === '')) { note(`service install --host acp: the agent's command after --: service install --host acp -- <command> [args…]\n${USAGE}`); return 2; }
  if (!['install', 'status', 'remove', 'doctor'].includes(sub ?? '') || (sub === 'doctor' && more.length > 0) || (printDaemon && bootFlag === false) || (f['--host'] !== undefined && f['--host'] !== 'claude' && f['--host'] !== 'acp') || (agent !== undefined && f['--host'] !== 'acp') || (f['--others'] !== undefined && !['spool', 'data'].includes(f['--others']))
    || ((f['--cwd'] !== undefined || f['--folders'] !== undefined || f['--others'] !== undefined || f['--approve-timeout'] !== undefined || skip || quietProgress) && f['--host'] === undefined)
    || (f['--start-timeout'] !== undefined && f['--host'] !== 'acp')) { note(`usage: ${USAGE}`); return 2; }
  if ((apply && !system) || (system && (printDaemon || bootFlag === false))) { note(`service: --apply goes with --system; --system is at boot always (no --no-boot, no --print-daemon)\n${USAGE}`); return 2; }
  if (system && os !== 'linux') { note(`service --system: a systemd system unit, Linux only${os === 'darwin' ? ' (macOS at boot: --print-daemon)' : ''}`); return 2; }
  if (f['--start-timeout'] !== undefined) try { duration(f['--start-timeout'], '--start-timeout'); } catch (e) { note(`service: ${(e as Error).message}`); return 2; }
  if (f['--approve-timeout'] !== undefined) try { duration(f['--approve-timeout'], '--approve-timeout'); } catch (e) { note(`service: ${(e as Error).message}`); return 2; }
  const p = planFor(path, f['--spool'], process.env, process.argv[1] ?? '', f['--host'] ? { host: f['--host'] as 'claude' | 'acp', ...(agent && { acp: agent }), cwd: f['--cwd'], folders: f['--folders'], skipPermissions: skip, quietProgress, ...(f['--others'] === 'data' && { others: 'data' as const }), ...(f['--start-timeout'] !== undefined && { startTimeout: f['--start-timeout'] }), ...(f['--approve-timeout'] !== undefined && { approveTimeout: f['--approve-timeout'] }) } : {}), dir = dirFor(os);
  // At boot: the default for a host (the operator logs in from the app after a restart), --boot for a watcher; --print-daemon is one.
  p.boot = bootFlag ?? (p.host !== undefined || printDaemon);
  if (printDaemon || system) p.boot = true;
  const key = existsSync(p.identity) ? keyAtBoot(p.identity, p.env) : null;
  if (key?.agent) p.keyAgent = true;
  const u = unitFor(dir, os, p.identity), n = namesOf(p.identity), uid = process.getuid?.() ?? 0;
  const short = u.name.replace(/\.service$/, '');
  // Never two units on one identity: the legacy install when it runs this identity, and any other per-identity unit
  // naming this same file (another spelling of its path), are stopped, disabled and removed; one line says so.
  const stop = (name: string): void => { if (os === 'linux') run('systemctl', ['--user', 'disable', '--now', name]); else if (os === 'darwin') run('launchctl', ['bootout', `gui/${uid}/${name}`]); };
  const drop = (file: string): void => { try { rmSync(file, { force: true }); } catch (e) { note(`service: ${file} could not be removed (${(e as Error).message}); it is stopped and disabled`); } };
  const retireOthers = (): string[] => {
    const out: string[] = [], L = legacyFor(dir, os, p.identity);
    if (L) {
      if (L.mine) { for (const x of L.names) stop(x); for (const x of L.files) drop(x); say(`retired the earlier ${L.names.join(' and ')} (${L.identity ?? 'its main process holds this identity'}): stopped, disabled, removed`); out.push(...L.names); }
      else say(`left the earlier ${L.names.join(' and ')}: ${L.identity ? `it runs another identity (${L.identity})` : `which identity it runs is not known here; if it is this one, stop it: ${os === 'linux' ? `systemctl --user disable --now ${L.names.join(' ')}` : `launchctl bootout gui/${uid}/${LABEL}`}`}`);
    }
    if (os === 'linux' || os === 'darwin') for (const x of unitsIn(dir, os)) if (!x.legacy && x.file !== u.file && same(x.identity, p.identity)) { stop(x.name); drop(x.file); say(`retired ${x.name}: it ran this identity under another spelling of its path (${x.identity})`); out.push(x.name); }
    return out;
  };
  // Linux at boot: lingering on (asked of loginctl: polkit lets a user set its own on most systems), else the root command said;
  // the key agent's unit when the key is there; an app qube: the rc.local line (its root comes back from the template).
  const bootLinux = (): void => {
    const me = userOf();
    if (lingerOf(me) === 'yes') say(`linger on for ${me}: it starts at boot, before anyone logs in.`);
    else {
      const r = run('loginctl', ['enable-linger', me]);
      if (r.ok && lingerOf(me) !== 'no') say(`linger turned on (loginctl enable-linger ${me}): it starts at boot, before anyone logs in.`);
      else say(`To start it at boot, before anyone logs in, run once as root: sudo loginctl enable-linger ${me}`);
    }
    if (p.keyAgent && ask('systemctl', ['--user', 'is-enabled', 'sigelo-key-agent.service']).split('\n')[0]!.trim() !== 'enabled')
      say('The key agent must start at boot too: sigelo-key-agent install-unit --store-plain && systemctl --user enable --now sigelo-key-agent');
    if (appQube()) say(`Qubes app qube: its root is reset at each start, lingering with it. Add this line to ${RC_LOCAL()} (as root): ${rcLocalLine(me)}`);
  };
  // --system (Linux): a system unit, run as this user, after the volumes it needs (RequiresMountsFor) and the network; printed for
  // review, installed with sudo only with --apply (the user unit of this identity retired first: never two on one identity).
  const asRoot = (x: string[]): { ok: boolean; out: string } => (uid === 0 ? run(x[0]!, x.slice(1)) : run('sudo', x));
  const installSystem = (): number => {
    const me = userOf(), text = systemUnitOf(p, { user: me, uid, home: homedir() }), sf = join(systemDir(), u.name), userUnit = existsSync(u.file), again = existsSync(sf);
    const ka = p.keyAgent && !existsSync(join(systemDir(), systemKeyAgentOf(me))) ? `The key agent must start at boot as a system unit too: sigelo-key-agent install-unit --system --store-plain --apply` : '';
    const after = `After a reboot: sigelo-agent service doctor; every unit should say active, started within ${BOOT_START_S} s of boot.`;
    if (!apply) {
      process.stdout.write(text);
      note(`service --system: the system unit on stdout; review it. To install it: the same command with --apply (it asks sudo), or save it as ${u.name} and run:\n  sudo install -m 0644 ${u.name} ${sf}\n  sudo systemctl daemon-reload && sudo systemctl enable --now ${u.name}${userUnit ? `\nthen retire the user unit: systemctl --user disable --now ${u.name}; rm ${u.file}` : ''}${ka ? `\n${ka}` : ''}\n${after}`);
      return 0;
    }
    mkdirSync(p.spool, { recursive: true, mode: 0o700 });
    const td = mkdtempSync(join(tmpdir(), 'sigelo-unit-')), tf = join(td, u.name);
    try {
      writeFileSync(tf, text, { mode: 0o644 });
      const w = asRoot(['install', '-m', '0644', tf, sf]);
      if (!w.ok) { note(`service: ${sf} not written (${w.out}): nothing changed`); return 1; }
    } finally { rmSync(td, { recursive: true, force: true }); }
    say(`wrote ${sf}: ${what(p)} for ${p.identity} as ${me}, after the volumes of ${dirname(p.identity)} and the network`);
    if (userUnit) { run('systemctl', ['--user', 'disable', '--now', u.name]); rmSync(u.file, { force: true }); run('systemctl', ['--user', 'daemon-reload']); say(`retired the user unit ${u.file}: the system unit runs this identity now`); }
    const a = asRoot(['systemctl', 'daemon-reload']), b = a.ok ? asRoot(['systemctl', 'enable', '--now', u.name]) : a;
    if (!b.ok) { note(`service: systemctl did not take it (${b.out}): the unit is written; start it with sudo systemctl enable --now ${u.name}`); return 1; }
    if (again) asRoot(['systemctl', 'restart', u.name]);
    say(`enabled and started (sudo systemctl enable --now ${u.name}). Check: systemctl status ${short}; its log: journalctl -u ${short}`);
    if (ka) say(ka);
    say(after);
    return 0;
  };
  if (sub === 'doctor') return doctor(p, os, u, n, uid);
  if (sub === 'install') {
    if (!existsSync(p.identity)) { note(`service: no identity at ${p.identity}: enrol or init first`); return 2; }
    // Handed over (ENROL.md "Retire, reuse"): its unit would only park; not written.
    if (handedOverOf(p.identity)) { note(`service: ${p.identity} was handed over to its operator: another copy runs it now, so nothing is installed (its unit would only stay stopped). To run this DID here again, the operator reuses it (sigelo-agent enrol --reuse, ENROL.md "Retire, reuse")`); return 1; }
    // At boot nobody is at the keyboard: a key that needs a login or a typed passphrase is refused here, not found out at the next boot.
    if (p.boot && key !== null && !key.ok) { note(`service: at boot nobody can unlock this identity's key: it is ${key.line}. Fix: ${key.fix}`); return 2; }
    // The LaunchDaemon (macOS, at boot with nobody logged in): printed, never written here (its place needs sudo).
    if (printDaemon) {
      const home = homedir();
      process.stdout.write(plistOf(p, n.label, { user: userOf(), home }));
      note(`service: the LaunchDaemon on stdout: save it as ${n.label}.plist, then, the LaunchAgent removed first:\n  ${daemonSteps(n.label, uid).join('\n  ')}\nIt runs at boot as ${userOf()} with nobody logged in: no login keychain (the key: a plain file, a sealed one with SIGELO_IDENTITY_PASSPHRASE_FILE, or the key agent), no GUI session.`);
      return 0;
    }
    if (system) return installSystem();
    // --host claude: without the SDK the unit still runs (host keeps the listener, the operator told why); said here.
    if (p.host === 'claude') try { await (await import('./sigelo-agent-host.ts')).loadSdk(); } catch (e) { note(`service: ${(e as Error).message}; the unit runs all the same: until the SDK is there, host claude keeps the listener and tells the operator why`); }
    // The login, as the host reads it (claudeAuthStatus): not signed in is said, never refused.
    if (p.host === 'claude') {
      const st = await (await import('./sigelo-agent-host.ts')).claudeAuthStatus();
      if (st.state === 'signed_out') note('service: claude auth status must say logged in on this machine before the service can answer; it is installed anyway');
      else if (st.state === 'unknown') note('service: claude auth status did not answer here (claude not on PATH?); it must say logged in before the service can answer; it is installed anyway');
    }
    // host acp: its command not found here is said; written as given all the same (host acp tells the operator until it is there).
    if (p.host === 'acp' && which(p.acp![0]!, p.env) === null) note(`service: ${p.acp![0]} is not on this machine's PATH; the unit runs it as given, and host acp tells the operator it is missing until it is there (give its full path after --, or install it, then install again)`);
    // The last line when --folders was not given (host claude's --folders, the Session card's folder picker).
    const done = (): number => { if (p.host && !p.folders) say(`hint: --folders <dir> limits the folders the operator's app may pick as the session's work folder (default: ${homedir()})`); return 0; };
    mkdirSync(p.spool, { recursive: true, mode: 0o700 });
    if (os === 'win32' || os === 'other') {
      const L = legacyFor(dir, os, p.identity);
      if (L?.mine) say(`First retire the earlier task ${TASK}, it runs this identity: schtasks /End /TN ${TASK}, then schtasks /Delete /TN ${TASK} /F`);
      else if (L) say(`The earlier task ${TASK} is left: ${L.identity ? `it runs another identity (${L.identity})` : 'which identity it runs is not known here'}`);
      if (p.boot) say(`Run this once in an administrator Command Prompt (it starts at boot as ${userOf()}, whether you are logged on or not; it asks your Windows password once):\n  ${schtasksOf(p, n.task, process.env['USERDOMAIN'] ? `${process.env['USERDOMAIN']}\\${userOf()}` : userOf())}\nNo restart after a crash until the next boot (schtasks cannot set one): check with sigelo-agent service doctor.`);
      else say(`Run this once in a terminal (it starts the listener at each logon), then sign out and in:\n  ${schtasksOf(p, n.task)}`);
      say(`Set SIGELO_IDENTITY=${p.identity} for that task if your setup needs it. Check: schtasks /Query /TN ${n.task}`);
      return done();
    }
    mkdirSync(dir, { recursive: true });
    retireOthers();
    const what_ = `${what(p)}${p.skipPermissions ? ' --dangerously-skip-permissions' : ''}${p.quietProgress ? ' --quiet-progress' : ''}${p.others ? ` --others ${p.others}` : ''}${p.startTimeout ? ` --start-timeout ${p.startTimeout}` : ''}${p.approveTimeout ? ` --approve-timeout ${p.approveTimeout}` : ''}${p.acp ? ` -- ${p.acp.join(' ')}` : ''}`;
    const again = existsSync(u.file);
    if (os === 'linux') {
      writeFileSync(u.file, unitOf(p), { mode: 0o644 });
      say(`wrote ${u.file}: ${what_} for ${p.identity}, own messages ${p.host ? `from the operator into the session, the others to` : 'to'} ${p.spool}`);
      const a = run('systemctl', ['--user', 'daemon-reload']), b = a.ok ? run('systemctl', ['--user', 'enable', '--now', u.name]) : a;
      if (!b.ok) { note(`service: systemctl --user did not take it (${b.out}): the unit is written; start it with systemctl --user enable --now ${u.name}`); return 1; }
      // Installed again (a running unit keeps its old ExecStart): restarted, the new one from now on.
      if (again) run('systemctl', ['--user', 'restart', u.name]);
      say(`enabled and started (systemctl --user enable --now ${u.name}).`);
      say(`Check: systemctl --user status ${short}; its log: journalctl --user -u ${short}`);
      say(`After a reboot: sigelo-agent service doctor; every unit should say active, started within ${BOOT_START_S} s of boot (not: see service install --system).`);
      if (!p.boot) { say(`To keep it running after you log out (a server): loginctl enable-linger ${process.env['USER'] ?? '$USER'}`); return done(); }
      bootLinux();
      return done();
    }
    writeFileSync(u.file, plistOf(p, u.name), { mode: 0o644 });
    say(`wrote ${u.file}: ${what_} for ${p.identity}, own messages ${p.host ? `from the operator into the session, the others to` : 'to'} ${p.spool}`);
    if (again) run('launchctl', ['bootout', `gui/${uid}/${u.name}`]);
    const r = run('launchctl', ['bootstrap', `gui/${uid}`, u.file]);
    if (!r.ok) { note(`service: launchctl did not load it (${r.out}): load it with launchctl bootstrap gui/${uid} ${u.file}`); return 1; }
    say(`loaded (launchctl bootstrap gui/${uid}). Check: launchctl print gui/${uid}/${u.name}`);
    if (p.boot) say(`It starts when ${userOf()} logs in (a LaunchAgent). At boot with nobody logged in: the same install with --print-daemon (a LaunchDaemon, sudo; HOSTING.md "Survives a reboot").`);
    return done();
  }
  if (sub === 'status') {
    const h = lockHolder(p.identity);
    const activeOf = (name: string): string | boolean => {
      const st = os === 'linux' ? run('systemctl', ['--user', 'is-active', name]) : os === 'darwin' ? run('launchctl', ['print', `gui/${uid}/${name}`]) : { ok: false, out: '' };
      return os === 'linux' ? st.out.split('\n')[0] || (st.ok ? 'active' : 'inactive') : st.ok;
    };
    let units: (Unit & { active?: string | boolean; mine: boolean })[] = [];
    if (os === 'linux' || os === 'darwin') {
      units = unitsIn(dir, os).map((x) => ({ ...x, active: activeOf(x.name), mine: same(x.identity, p.identity) }));
      // The legacy service's file elsewhere, or a timer alone: listed too (legacyFor finds them through systemd).
      const L = units.some((x) => x.legacy) ? null : legacyFor(dir, os, p.identity);
      if (L) units.push({ name: os === 'linux' ? UNIT : LABEL, file: L.files.find((x) => !x.endsWith('.timer')) ?? '', identity: L.identity, runs: '', legacy: true, ...(L.names.includes(TIMER) && { timer: TIMER }), active: activeOf(os === 'linux' ? UNIT : LABEL), mine: L.mine });
    } else for (const t of [TASK, n.task]) {
      const x = ask('schtasks', ['/Query', '/TN', t, '/XML']);
      if (!x.includes('<Exec>')) continue;
      const L = t === TASK ? legacyFor(dir, os, p.identity) : null, args = unxml(/<Arguments>([\s\S]*?)<\/Arguments>/.exec(x)?.[1] ?? '');
      const id = L ? L.identity : (/--identity\s+(?:"([^"]*)"|(\S+))/.exec(args)?.slice(1).find(Boolean) ?? null);
      units.push({ name: t, file: '', identity: id, runs: /\bhost (claude|acp)\b/.exec(args)?.[0] ?? 'watch', legacy: t === TASK, mine: same(id, p.identity) });
    }
    const conflicts = conflictsOf(units);
    const listening = h?.kind === 'watch';
    const mine = units.find((x) => x.name === u.name || x.name === n.task);
    say(JSON.stringify({ installed: os === 'win32' || os === 'other' ? !!mine : existsSync(u.file), unit: os === 'win32' || os === 'other' ? n.task : u.name, file: u.file, active: mine ? mine.active ?? null : os === 'linux' || os === 'darwin' ? activeOf(u.name) : null,
      listening, pid: listening ? h.pid : null, spool: h?.spool ?? null, units, conflicts }, null, 2));
    for (const c of conflicts) note(`service: conflict: ${c.units.join(' and ')} all run ${c.identity}; one holds it, the others crash-loop on its lock. sigelo-agent service install for it keeps one (its own unit) and retires the rest`);
    if (!listening) note(`service: no watcher holds ${p.identity} now: your owner's messages wait at the relay until one runs (sigelo-agent service install)`);
    return listening ? 0 : 3;
  }
  if (system) {
    const sf = join(systemDir(), u.name), steps = [['systemctl', 'disable', '--now', u.name], ['rm', '-f', sf], ['systemctl', 'daemon-reload']];
    if (!apply) { say(`To remove the system unit ${sf}, as root:\n  ${steps.map((x) => `sudo ${x.join(' ')}`).join('\n  ')}\nor the same command with --apply (it asks sudo).`); return 0; }
    const had = existsSync(sf);
    for (const x of steps) { const r = asRoot(x); if (!r.ok) { note(`service: ${x.join(' ')} failed (${r.out})`); return 1; } }
    say(had ? `removed ${sf}; the listener stopped.` : `no system unit for ${p.identity} here (${sf}); nothing removed.`);
    return 0;
  }
  // remove: this identity's unit, the legacy one (and its timer) when it runs this identity, any other unit naming it.
  if (os === 'linux' || os === 'darwin') {
    stop(u.name);
    const had = existsSync(u.file);
    rmSync(u.file, { force: true });
    const others = retireOthers();
    if (os === 'linux') run('systemctl', ['--user', 'daemon-reload']);
    say(had ? `removed ${u.file}; the listener stopped.` : others.length ? `no ${os === 'linux' ? 'unit' : 'LaunchAgent'} of its own name for ${p.identity} (${u.file}).` : `no ${os === 'linux' ? 'unit' : 'LaunchAgent'} for ${p.identity} here (${u.file}); nothing removed.`);
  } else {
    const L = legacyFor(dir, os, p.identity);
    say(`Run once: schtasks /Delete /TN ${n.task} /F${L?.mine ? `; the earlier task runs this identity too: schtasks /End /TN ${TASK}, then schtasks /Delete /TN ${TASK} /F` : L ? ` (the earlier task ${TASK} is left: ${L.identity ? `it runs another identity (${L.identity})` : 'which identity it runs is not known here'})` : ''}`);
  }
  return 0;
}
