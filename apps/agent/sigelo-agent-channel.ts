// SPDX-License-Identifier: AGPL-3.0-only
/**
 * Channel contacts at the desk (design/bridges.md B0; apps/integrations/bridge): a customer on another network (Telegram, …)
 * reaches the hosted agent through a bridge, a worker of the operator's filed own here under `bridge:<channel>`. Its message
 * is one CHANNEL_LABEL envelope {channel, handle, id, display?, text, files, approve?}, its files sent first over the file
 * lane (matched by sha256). The host gives it to the session as a turn of its own, framed by asChannel (sigelo-agent-host.ts):
 * marked data, the handle as the network gave it; a channel contact has no key, no tier, no rights, and is never a contact here.
 * The turn's final text is the reply: an envelope {channel, handle, re: <its id>, text, files} back to the bridge. A line
 * `attach: /absolute/path` in it sends that file too, only after the operator's Allow (an approval card, as a tool's);
 * approve: true (the bridge's reply_approval) puts the whole reply behind one. Denied or timed out: dropped, the operator told.
 * An attached file follows the host's queue's rule (sigelo-agent-hostqueue.ts takeFile): inside a session's work folder, copied
 * once before its card (one descriptor, no link followed, hashed as read); the copy is what goes, so nothing swapped after the
 * card is sent.
 */
import { spawn } from 'node:child_process';
import { rmSync } from 'node:fs';
import { basename, isAbsolute, join } from 'node:path';
import { takeFile } from './sigelo-agent-hostqueue.ts';
import type { Routed, WatchContact } from './sigelo-agent-watch.ts';
import { isBridge } from './sigelo-agent-guard.ts';

export const CHANNEL_LABEL = 'sigelo-channel/0';
export const CHANNEL_FILE_MAX = 8 * 1024 * 1024, CHANNEL_TEXT_MAX = 16384;
const FILES_KEPT_MS = 3600_000;
/** The note the operator reads once per channel (design/bridges.md §3 "Privacy note"). */
export const privacyNote = (channel: string): string => `Messages on this channel are as private as ${channel === 'telegram' ? 'Telegram' : channel}: the bridge and that network read them in plaintext, not end to end to you.`;

export type ChannelFile = { name: string; size: number; sha256: string; mime?: string };
export type Envelope = { channel: string; handle: string; id?: string; display?: string; text: string; files: ChannelFile[]; approve?: boolean };
/** What asChannel renders: the envelope, the bridge's name here, each file's path once it came. */
export type ChannelView = { channel: string; handle: string; display?: string; via: string; text: string; files: (ChannelFile & { path?: string })[] };
/** The session's answer to a channel turn → the operator's line; approve: an approval card (true: Allow; false or null: not). */
export type ChannelReply = (body: string, approve: (tool: string, what: string) => Promise<boolean | null>) => Promise<string>;

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
/** A CHANNEL_LABEL content (an object, or its JSON text as a CLI send gives it), checked → the envelope, or null. */
export function parseChannel(content: unknown): Envelope | null {
  let c = content as Record<string, unknown> | null;
  if (typeof content === 'string') try { c = JSON.parse(content) as Record<string, unknown>; } catch { return null; }
  if (c === null || typeof c !== 'object' || Array.isArray(c)) return null;
  if (!str(c['channel'], 32) || !/^[a-z][a-z0-9-]*$/.test(c['channel']) || !str(c['handle'], 200) || c['handle'] === '') return null;
  if (c['text'] !== undefined && !str(c['text'], CHANNEL_TEXT_MAX)) return null;
  if (c['id'] !== undefined && (!str(c['id'], 120) || c['id'] === '')) return null;
  if (c['display'] !== undefined && !str(c['display'], 80)) return null;
  if (c['approve'] !== undefined && typeof c['approve'] !== 'boolean') return null;
  const files = (c['files'] ?? []) as ChannelFile[];
  if (!Array.isArray(files) || files.length > 10) return null;
  for (const f of files) if (f === null || typeof f !== 'object' || !str(f.name, 255) || !Number.isSafeInteger(f.size) || !/^[0-9a-f]{64}$/.test(String(f.sha256)) || (f.mime !== undefined && !str(f.mime, 100))) return null;
  return { ...(c as unknown as Envelope), text: (c['text'] as string | undefined) ?? '', files };
}

/** The reply's text without its `attach: /path` lines, and those paths. */
export function attachments(body: string): { text: string; paths: string[] } {
  const paths: string[] = [], keep: string[] = [];
  for (const l of body.split('\n')) { const m = /^\s*attach:\s*(\S.*?)\s*$/.exec(l); if (m && isAbsolute(m[1]!)) paths.push(m[1]!); else keep.push(l); }
  return { text: keep.join('\n').trim(), paths };
}

/** `sigelo-agent send-file <did> <path>` beside the host (its watcher sends it), this identity's. */
export function cliSendFile(identity: string, did: string, path: string): Promise<{ ok: boolean; detail: string }> {
  const cli = join(import.meta.dirname, import.meta.filename.endsWith('.ts') ? 'cli.ts' : 'cli.js');
  return new Promise((done) => {
    const env = { ...process.env }; delete env['SIGELO_HOST_QUEUE'];   // the host as itself, never a hosted session
    const p = spawn(process.execPath, [cli, 'send-file', did, path, '--identity', identity], { stdio: ['ignore', 'ignore', 'pipe'], env });
    let err = '';
    p.stderr.on('data', (d: Buffer) => { err += String(d); });
    p.on('error', (e) => done({ ok: false, detail: e.message }));
    p.on('close', (code) => done({ ok: code === 0, detail: err.trim().split('\n').pop() ?? `exit ${code}` }));
  });
}

export interface DeskOptions {
  /** The session's turn: core.data with the rendered block and the reply ('spooled' while the agent is unavailable). */
  turn(m: { from: string; name: string; text: string }, ch: { block: string; reply: ChannelReply }): 'turn' | 'spooled';
  render(v: ChannelView): string;
  send(to: string, content: Record<string, unknown>): Promise<{ status: string; detail?: string }>;
  sendFile(to: string, path: string): Promise<{ ok: boolean; detail: string }>;
  /** The work folders of the sessions running now: an attached file must be inside one. */
  folders(): string[];
  /** Where the host keeps its copies of attached files (a directory of its own). */
  files: string;
  /** A line to the operator (the privacy note, once per channel). */
  tell(line: string): void;
  log(line: string): void;
}
/** The desk's side of channel contacts. route: null (not a bridge's), true (taken), false (left to the spool). */
export function channelDesk(o: DeskOptions): { route(m: Routed, c: WatchContact | null): boolean | null } {
  const files = new Map<string, { path: string; at: number }>(), told = new Set<string>();
  // A bridge: filed own AND named bridge:<channel> by this side (isBridge; any other own contact's envelope is ordinary data).
  const bridge = (c: WatchContact | null): c is WatchContact => isBridge(c);
  return {
    route(m, c) {
      if (!bridge(c)) return null;
      // A bridge's file comes before the envelope naming it: kept by its hash, never a turn of its own.
      if (m.type === 'file' && c.name.startsWith('bridge:')) {
        const at = Date.now();
        for (const [k, v] of files) if (at - v.at > FILES_KEPT_MS) files.delete(k);
        { const sha = (m as unknown as { sha256?: unknown }).sha256; if (typeof sha === 'string' && typeof m.path === 'string') files.set(sha, { path: m.path, at }); }
        return true;
      }
      if (m.label !== CHANNEL_LABEL) return null;
      const e = parseChannel(m.content);
      if (e === null) { o.log(`host: a ${CHANNEL_LABEL} item from ${c.name} that is no envelope: left in the spool`); return false; }
      const view: ChannelView = { channel: e.channel, handle: e.handle, ...(e.display !== undefined && { display: e.display }), via: c.name, text: e.text,
        files: e.files.map((f) => ({ ...f, ...(files.has(f.sha256) && { path: files.get(f.sha256)!.path }) })) };
      // The operator's line names the handle: one line, control and bidi characters dropped (the model's block escapes them, asChannel).
      const where = `${e.handle.replace(/\s+/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 120)} on ${e.channel}`;
      const reply: ChannelReply = async (body, approve) => {
        const { text, paths } = attachments(body), sent: ChannelFile[] = [], notes: string[] = [];
        const no = (yes: boolean | null): string => (yes === false ? 'the operator said no' : 'no answer in time');
        // Each file copied once now, before any card (the work-folder rule, no link followed): what the card names is what goes.
        const files = paths.flatMap((p) => {
          const t = takeFile(p, o.folders(), o.files, CHANNEL_FILE_MAX);
          if ('bad' in t) { notes.push(`${basename(p)} not sent: ${t.bad.slice(p.length + 2)}`); return []; }
          return [{ p, ...t }];
        });
        try {
          if (text === '' && files.length === 0) return `on ${where}'s message: nothing sent${notes.length ? ` (${notes.join('; ')})` : ''}`;
          // reply_approval: one card for the whole reply, its files named; else each file its own card (never sent unasked).
          const whole = e.approve === true ? await approve(`reply to ${where}`, `${text}${files.length ? ` [+ ${files.map((f) => `${f.at} (${f.size} bytes)`).join(', ')}]` : ''}`) : true;
          if (whole !== true) return `on ${where}'s message: dropped (${no(whole)}): ${text}`;
          for (const f of files) {
            const yes = e.approve === true ? true : await approve(`send a file to ${where}`, `${f.at} (${f.size} bytes)`);
            if (yes !== true) { notes.push(`${basename(f.p)} not sent: ${no(yes)}`); continue; }
            const r = await o.sendFile(c.did, f.copy);
            if (!r.ok) { notes.push(`${basename(f.p)} not sent: ${r.detail}`); continue; }
            sent.push({ name: basename(f.copy), size: f.size, sha256: f.sha256 });
          }
        } finally { for (const f of files) rmSync(f.dir, { recursive: true, force: true }); }
        const tail = notes.length > 0 ? `\n(${notes.join('; ')})` : '';
        if (text === '' && sent.length === 0) return `on ${where}'s message: nothing sent${tail}`;
        const r = await o.send(c.did, { channel: e.channel, handle: e.handle, ...(e.id !== undefined && { re: e.id }), text, files: sent });
        return `to ${where}${r.status === 'sent' || r.status === 'queued' ? '' : ` (not sent: ${r.status}${r.detail ? `, ${r.detail}` : ''})`}: ${text}${sent.length ? `\n[${sent.map((f) => f.name).join(', ')}]` : ''}${tail}`;
      };
      const r = o.turn({ from: m.from, name: where, text: e.text }, { block: o.render(view), reply });
      if (r === 'turn' && !told.has(e.channel)) { told.add(e.channel); o.tell(privacyNote(e.channel)); }
      return r === 'turn';
    },
  };
}
