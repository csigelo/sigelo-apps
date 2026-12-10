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
 * Files only here: the carrier and the handover library are the caller's (the plugin's MCP build has neither).
 */
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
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
export interface HandoverAnswer { answer(o: object): Promise<{ handed: { to: string; id: string } | null; refused: { check: string; detail: string }[] }> }
/**
 * Each handover ask the carrier holds (carrier.takeHandovers) answered for identity file `path` (its store `identity`):
 * refusals said one line each; handed over: the parked mark written. → { to, id } when this copy handed over, else null.
 */
export async function answerHandover(HL: HandoverAnswer, o: { carrier: unknown; identity: Store; path: string; say: (line: string) => void }): Promise<{ to: string; id: string } | null> {
  const r = await HL.answer({ carrier: o.carrier, identity: o.identity, worker: workerIndexOf(o.identity), nodes: nodesOf(o.path) });
  for (const x of r.refused) o.say(`handover refused (${x.check}): ${x.detail}`);
  if (r.handed) park(o.path);
  return r.handed;
}
