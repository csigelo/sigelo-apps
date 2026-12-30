// SPDX-License-Identifier: AGPL-3.0-only
/**
 * A worker's handover, its side (ENROL.md "Retire, reuse"; apps/contact/handover.mjs): what every runner of an identity
 * (watch, host, enrol --hand-over, the MCP server) reads and does alike.
 *   handedOverOf   the mark: the carrier state's handed_over { at, to, id }, or null
 *   answerHandover its operator's ask answered (handover.mjs answer), refusals said; handed: the parked mark written
 *   HANDED_OVER_EXIT  watch and host exit with it when the identity is (or was just) handed over; a service unit treats it
 *                  as done, never restarts it (sigelo-agent-service.ts: systemd RestartPreventExitStatus; launchd keeps the
 *                  job alive only while the parked mark is absent)
 *   parkedPath     <identity>.handed-over: that mark, a file (launchd's PathState reads a path, not a field)
 *   localFiles     what goes in the snapshot beside the carrier's files: the spool's messages nobody took and the host's
 *                  own files (design/did-reuse.md "What the snapshot carries")
 *   transcriptDir  where the Claude Agent SDK keeps a work folder's conversations (the new copy restores one there)
 * Files only here: the carrier and the handover library are the caller's (the plugin's MCP build has neither).
 */
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Store } from './sigelo-agent.ts';

/** watch / host: the identity was handed over; a service stays stopped (not 0-4, nor Node's own 5-14, nor systemd's 200+). */
export const HANDED_OVER_EXIT = 20;
export interface HandedOver { at: number; to: string; id: string }
const base = (path: string): string => path.replace(/\.json$/, '');
/** The handover mark of identity file `path` (its carrier state's handed_over: { at, to, id }), or null. */
export function handedOverOf(path: string): HandedOver | null {
  try { return (JSON.parse(readFileSync(`${base(path)}.carrier.json`, 'utf8')) as { handed_over?: HandedOver }).handed_over ?? null; } catch { return null; }
}
/** The parked mark beside identity file `path`: there while it is handed over (a LaunchAgent's KeepAlive PathState). */
export const parkedPath = (path: string): string => `${base(path)}.handed-over`;
/** The parked mark written (handed over) or removed (running again: reused on this machine). Never fatal. */
export function park(path: string, on = true): void {
  try { if (on) writeFileSync(parkedPath(path), `${new Date().toISOString()}\n`, { mode: 0o600 }); else rmSync(parkedPath(path), { force: true }); } catch {}
}
const day = (h: HandedOver): string => (Number.isSafeInteger(h.at) ? ` on ${new Date(h.at * 1000).toISOString().slice(0, 10)}` : '');
/** The one line watch and host say when they refuse a handed-over identity (exit HANDED_OVER_EXIT). */
export const handedOverLine = (who: string, path: string, h: HandedOver): string =>
  `${who}: ${path} was handed over to its operator${day(h)}: another copy runs it now, so this one stays stopped (a service here is parked, never restarted). Remove it: sigelo-agent service remove; to run this DID here again, the operator reuses it (sigelo-agent enrol --reuse, ENROL.md "Retire, reuse")`;
/** What a model is told by every MCP tool on a handed-over identity (check handed_over). */
export const HANDED_OVER_TOOL = 'this identity was handed over to its operator; another copy runs it now. Nothing here acts as it any more: tell your operator if you need it';

/** The worker index of an enrolled identity (its enrolled mark), or null. */
export const workerIndexOf = (s: Store): number | null => { const w = (s as { enrolled?: { worker?: number | null } }).enrolled?.worker; return Number.isSafeInteger(w) ? w! : null; };
/** A cluster worker's node DIDs: its device list's entries (<identity>.devices.json), left out of its snapshot. */
export function nodesOf(path: string): string[] {
  try {
    const l = JSON.parse(readFileSync(`${base(path)}.devices.json`, 'utf8')) as { devices?: { did?: unknown }[] };
    return (l.devices ?? []).map((e) => e?.did).filter((d): d is string => typeof d === 'string');
  } catch { return []; }
}
/** The handover library's answer (apps/contact/handover.mjs). */
export interface HandoverAnswer {
  answer(o: object): Promise<{ handed: { to: string; id: string } | null; refused: { check: string; detail: string }[]; sizes?: object | null }>;
  sizesLine?(z: object): string;
}

/** The spool a running watch or host of identity file `path` writes to (its lock: "<pid> watch <spool>"), else the host's
 *  default <identity>.spool when it is there; null: none. */
export function spoolOf(path: string): string | null {
  try {
    const m = / watch (.+)$/.exec(readFileSync(`${base(resolve(path))}.ui.pid`, 'utf8').trim().split('\n')[0]!.trim());
    if (m) return resolve(m[1]!);
  } catch {}
  const d = `${base(resolve(path))}.spool`;
  try { return statSync(d).isDirectory() ? d : null; } catch { return null; }
}
/** A host's own file beside its spool, as sigelo-agent-host.ts names it: <name>.<k>.json for <name>.spool, else <spool>.<k>.json. */
export const besideSpool = (spool: string, k: string): string => (/\.spool$/.test(spool) ? spool.replace(/\.spool$/, `.${k}.json`) : `${spool}.${k}.json`);
/** Where the Claude Agent SDK keeps the conversations of work folder `cwd`: $CLAUDE_CONFIG_DIR (else ~/.claude)/projects/
 *  and the folder with every character not a letter or digit as "-". */
export const transcriptDir = (cwd: string): string | null =>
  (typeof cwd === 'string' && cwd !== '' ? join(process.env['CLAUDE_CONFIG_DIR'] || join(homedir(), '.claude'), 'projects', cwd.replace(/[^A-Za-z0-9]/g, '-')) : null);
/** What a snapshot carries of the spool and the host, at most: a spooled message, all of them, the conversation's transcript. */
export const SPOOL_ITEM_MAX = 1024 * 1024, SPOOL_MAX = 16 * 1024 * 1024, TRANSCRIPT_MAX = 8 * 1024 * 1024;
const SPOOL_NAME = /^[0-9A-Za-z][0-9A-Za-z._-]{0,127}\.json$/;
const small = (f: string, max: number): string | null => { try { return statSync(f).isFile() && statSync(f).size <= max ? readFileSync(f, 'utf8') : null; } catch { return null; } };
/**
 * What goes in the snapshot beside the carrier's files (handover.mjs makeSnapshot extra), read at the handover:
 * spool: the messages its watch or host spooled and nobody took yet (<id>.json, each at most SPOOL_ITEM_MAX, all at most
 * SPOOL_MAX; a temporary file being written is left); host: its own files beside the spool (session: the conversation's
 * id and the model, effort and permissions it ran with; settings: the name and progress set in the app; folder: the work
 * folder chosen there; linked: the link notices told) and the conversation's transcript, when its session file names one
 * of at most TRANSCRIPT_MAX in the SDK's folder for its work folder. Not the SDK's whole folder (other conversations,
 * caches: machine-bound), nor the work folder's files. → { spool, host }.
 */
export function localFiles(path: string): { spool: Record<string, string>; host: Record<string, string> } {
  const spool: Record<string, string> = {}, host: Record<string, string> = {}, dir = spoolOf(path);
  if (dir === null) return { spool, host };
  let all = 0;
  let names: string[] = [];
  try { names = readdirSync(dir).filter((n) => SPOOL_NAME.test(n)).sort(); } catch {}
  for (const n of names) {
    const t = small(join(dir, n), SPOOL_ITEM_MAX);
    if (t === null || all + t.length > SPOOL_MAX) continue;
    spool[n] = t; all += t.length;
  }
  for (const k of ['session', 'settings', 'folder', 'linked']) { const t = small(besideSpool(dir, k), 256 * 1024); if (t !== null) host[k] = t; }
  try {
    const s = JSON.parse(host['session'] ?? 'null') as { id?: unknown; cwd?: unknown } | null;
    const at = typeof s?.cwd === 'string' ? transcriptDir(s.cwd) : null;
    if (at !== null && typeof s?.id === 'string' && /^[A-Za-z0-9-]{1,100}$/.test(s.id)) { const t = small(join(at, `${s.id}.jsonl`), TRANSCRIPT_MAX); if (t !== null) host['transcript'] = t; }
  } catch {}
  return { spool, host };
}
/**
 * Each handover ask the carrier holds (carrier.takeHandovers) answered for identity file `path` (its store `identity`):
 * refusals said one line each; handed over: the parked mark written, and what went said. → { to, id } when this copy
 * handed over, else null.
 */
export async function answerHandover(HL: HandoverAnswer, o: { carrier: unknown; identity: Store; path: string; say: (line: string) => void }): Promise<{ to: string; id: string } | null> {
  const r = await HL.answer({ carrier: o.carrier, identity: o.identity, worker: workerIndexOf(o.identity), nodes: nodesOf(o.path), extra: () => localFiles(o.path) });
  for (const x of r.refused) o.say(`handover refused (${x.check}): ${x.detail}`);
  if (r.handed) {
    park(o.path);
    if (r.sizes && HL.sizesLine) o.say(`handover: ${HL.sizesLine(r.sizes)}`);
  }
  return r.handed;
}
