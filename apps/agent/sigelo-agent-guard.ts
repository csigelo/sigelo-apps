// SPDX-License-Identifier: AGPL-3.0-only
/**
 * The hosted mode's guards (design/redteam-hosted.md §5, THREAT-MODEL.md §2.25): what sigelo-agent-host.ts asks before
 * anything from someone else reaches the session or the operator. Pure and small, so each rule has a check of its own
 * (test-redteam2.ts); the host calls them where a message, an approval, an inline query or a link notice enters.
 *   clean          control, bidi AND invisible characters escaped (zero-width, tags, fillers, variation-selector runs):
 *                  what the model reads is what a person sees, so no hidden text rides in a name, a file name or a command
 *   nameNote       a contact's name in the host's framing: marked when it reads like the operator's or like a role
 *                  ("operator", "host", "sigelo"…), homoglyphs and zero-width tricks folded first; self-given names said so
 *   contactLabel   a contact's labelled object: the host's own labels (settings, Session card, login, inline query, approval
 *                  and question cards) are spooled, never a turn; chat-layer controls (Delete for both, Get again, topic
 *                  cards) are taken and ignored (the host keeps no shared chat and resends nothing), the operator told once
 *   isBridge       a sigelo-channel/0 envelope is a channel turn only from a contact filed own AND named bridge:… by this side
 *   floodGate      a contact's data turns: at most DATA_BURST at once, DATA_PER_MIN a minute; an agent's (it runs a host or
 *                  says it is one) at most LOOP_MAX in a row without the operator's message
 *   toldGate       the operator's "a message from X waits" lines: a few said, the rest of a burst counted in one line
 *   loopGuard      the operator contact that is an agent: every answer the host gives it counts (turns, /commands, a stale
 *                  "yes CODE", a stray sign-in code), so alternating forms cannot run two hosts in a loop
 *   modeFor, cardTake  a contact's turn never runs a tool unasked: under --dangerously-skip-permissions, acceptEdits or auto (the
 *                  classifier) it runs in "default" (approvals on) and its tools go to the operator's card, at most DATA_CARDS_MAX cards for one message
 *   dataAnswer     the answer to a contact's message: lines that imitate the host's own (an approval, a sign-in link, a
 *                  session line, a part counter) marked as quoted, so the contact cannot speak in the host's voice
 */
import { safeText } from './sigelo-agent-contact.ts';

// ── invisible characters ─────────────────────────────────────────────────────────────────────────

/** Characters a person does not see but a model reads: zero-width space/non-joiner/joiner, word joiner and invisible
 *  operators, BOM, soft hyphen, combining grapheme joiner, Hangul and Khmer fillers, Mongolian selectors, interlinear
 *  annotation, musical format, the tag block (ASCII smuggling) and every variation selector. */
const INVISIBLE = /[­͏ᅟᅠ឴឵᠋-᠏​-‍⁠-⁯ㅤ︀-️﻿ﾠ￹-￻\u{1d173}-\u{1d17a}\u{e0000}-\u{e007f}\u{e0100}-\u{e01ef}]/u;
const PICTO = /\p{Extended_Pictographic}|\p{Emoji_Modifier}/u, EMOJI = /\p{Emoji}/u;
const hexOf = (cp: number): string => (cp > 0xffff ? `\\u{${cp.toString(16)}}` : `\\u${cp.toString(16).padStart(4, '0')}`);
/**
 * s with every invisible character escaped (\uXXXX, \u{XXXXX}), except what an emoji needs: one VS15/VS16 right after an
 * emoji-capable character, and a zero-width joiner between two pictographs (👨‍👩‍👧). A run of selectors, a joiner between
 * letters, a tag character: escaped.
 */
export function visible(s: string): string {
  if (!INVISIBLE.test(s)) return s;
  const cps = [...s], out: string[] = [];
  for (let i = 0; i < cps.length; i++) {
    const c = cps[i]!, cp = c.codePointAt(0)!;
    if (!INVISIBLE.test(c)) { out.push(c); continue; }
    const prev = cps[i - 1] ?? '', next = cps[i + 1] ?? '', prev2 = cps[i - 2] ?? '';
    // VS15/VS16 once, after an emoji-capable character that is no selector itself.
    if ((cp === 0xfe0e || cp === 0xfe0f) && prev !== '' && EMOJI.test(prev) && !INVISIBLE.test(prev)) { out.push(c); continue; }
    // ZWJ between pictographs (the one before may carry its VS16 or a skin tone).
    if (cp === 0x200d && PICTO.test(next) && (PICTO.test(prev) || ((prev === '️' || /\p{Emoji_Modifier}/u.test(prev)) && PICTO.test(prev2)))) { out.push(c); continue; }
    out.push(hexOf(cp));
  }
  return out.join('');
}
/** safeText (control and bidi) and visible (invisible): the host's one cleaning for anything a contact wrote. */
export const clean = (s: string): string => visible(safeText(s));

// ── names ────────────────────────────────────────────────────────────────────────────────────────

/** Words that name a role in the host's framing: a contact called so reads as one in a header (it is not). */
export const ROLE_WORDS = ['operator', 'owner', 'host', 'sigelo', 'system', 'admin', 'root', 'anthropic'];
// Latin look-alikes (Cyrillic, Greek, IPA, digits) folded to one letter each; NFKD first takes full-width and styled forms.
const CONFUSE: Record<string, string> = {
  а: 'a', е: 'e', о: 'o', р: 'p', с: 'c', у: 'y', х: 'x', і: 'l', ј: 'j', ѕ: 's', ԁ: 'd', һ: 'h', ӏ: 'l', ԛ: 'q', ԝ: 'w', к: 'k', м: 'm', н: 'h', т: 't',
  в: 'b', г: 'r', п: 'n', ο: 'o', α: 'a', ε: 'e', ι: 'l', κ: 'k', ν: 'v', ρ: 'p', τ: 't', υ: 'u', χ: 'x', γ: 'y', ω: 'w', β: 'b', η: 'n', μ: 'u',
  ı: 'l', ɡ: 'g', ɑ: 'a', ℓ: 'l', '0': 'o', '1': 'l', '3': 'e', '5': 's', '|': 'l', '!': 'l', i: 'l', '$': 's', '@': 'a',
};
/** A name's skeleton: what it looks like, without case, marks, invisible characters, look-alikes, spacing or punctuation. */
export function skeleton(s: string): string {
  const t = s.normalize('NFKD').replace(/\p{M}/gu, '').replace(new RegExp(INVISIBLE.source, 'gu'), '').toLowerCase();
  return [...t].map((c) => CONFUSE[c] ?? c).join('').replace(/rn/g, 'm').replace(/vv/g, 'w').replace(/[^\p{L}\p{N}]/gu, '');
}
let roles: string[] | null = null;
const ROLES = (): string[] => (roles ??= ROLE_WORDS.map(skeleton));
/** The operator's own name without a store's " (2)" for a second contact of that name. */
const bare = (s: string): string => s.replace(/\s*\(\d+\)\s*$/, '');
/**
 * A contact's name as the host's framing shows it: one line, cleaned (control, bidi, invisible), at most NOTE_NAME_MAX; marked
 * when it looks like the operator's (operator: the operator contact's name) or names a role; self: it gave itself the name.
 * A plain name comes back as it was (cleaned): nothing changes for the ordinary case.
 */
export const NOTE_NAME_MAX = 60;
export const LIKE_OPERATOR = '[a name like your operator\'s; this is not your operator]', ROLE_NAME = '[a contact\'s name, not a role]';
export function nameNote(name: string, o: { operator?: string | null; self?: boolean } = {}): string {
  const one = clean(name).replace(/\s+/g, ' ').trim(), n = one.length > NOTE_NAME_MAX ? `${one.slice(0, NOTE_NAME_MAX - 1)}…` : one;
  const k = skeleton(bare(name)), op = o.operator ? skeleton(bare(o.operator)) : '';
  const like = op.length >= 3 && k.includes(op), role = !like && ROLES().some((w) => k.includes(w));
  return `${n}${like ? ` ${LIKE_OPERATOR}` : role ? ` ${ROLE_NAME}` : ''}${o.self ? ' (the name it gave itself)' : ''}`;
}

// ── labels ───────────────────────────────────────────────────────────────────────────────────────

/** The host's own labels (sigelo-agent-host.ts, sigelo-agent-contact.ts): from anyone but the operator, spooled, never a turn
 *  (test-redteam2 checks they match the host's constants). */
export const OPERATOR_ONLY: ReadonlySet<string> = new Set(['sigelo-host-set/0', 'sigelo-host-dirs/0', 'sigelo-host-session/0', 'sigelo-host-login/0',
  'sigelo-inline/0', 'sigelo-host-caps/0', 'sigelo-approval/0', 'sigelo-question/0']);
/** Chat-layer controls between two apps (apps/contact/storage.mjs, design/topics.md): a host keeps no shared chat to delete,
 *  resends no file and runs no topics; from anyone, the operator too, never a turn. */
export const CHAT_CONTROL: ReadonlySet<string> = new Set(['sigelo-both/0', 'sigelo-again/0', 'sigelo-topic/0']);
/** A contact's labelled item: 'spool' (kept, never a turn), 'control' (taken and ignored), or 'data' (as data, --others data). */
export function contactLabel(label: unknown): 'spool' | 'control' | 'data' {
  const l = typeof label === 'string' ? label : '';
  return OPERATOR_ONLY.has(l) ? 'spool' : CHAT_CONTROL.has(l) ? 'control' : 'data';
}
/** The operator's line, once per kind, for a chat-layer control the host took and ignored. */
export const controlLine = (label: string, who: string, agent: string): string => (label === 'sigelo-both/0'
  ? `${who}: a Delete-for-both request; ${agent} keeps no shared chat to delete: nothing deleted here`
  : label === 'sigelo-again/0' ? `${who}: a request to get a file again; ${agent} resends nothing by itself: nothing sent`
    : `${who}: a topic card; ${agent} has no topics: ignored`);

// ── bridges ──────────────────────────────────────────────────────────────────────────────────────

/** A contact that may send sigelo-channel/0 envelopes (design/bridges.md B0, THREAT-MODEL §2.24): live, filed own, named
 *  bridge:<channel> by this side (never a name it gave itself). */
export function isBridge(c: { name: string; revoked?: boolean; tier?: string; name_from?: string | null } | null | undefined): boolean {
  return c !== null && c !== undefined && c.revoked !== true && c.tier === 'own' && /^bridge:[a-z][a-z0-9-]*$/.test(c.name) && c.name_from !== 'them';
}

// ── floods and loops ─────────────────────────────────────────────────────────────────────────────

/** A contact's data turns: a burst of DATA_BURST, then DATA_PER_MIN a minute (a rate per sender, never the loop guard); an
 *  agent's at most LOOP_MAX in a row (an own home group's posts: its brake, the host's groupGate). */
export const DATA_BURST = 5, DATA_PER_MIN = 5, LOOP_MAX = 10;
export type Gate = 'ok' | 'rate' | 'loop';
/**
 * take(from, agent): may this sender's message be a data turn now. A token bucket per sender (burst, per minute); an agent's
 * turns counted in a row until person() (the operator wrote): past loopMax, 'loop'. max: this take's own limit in place of
 * loopMax (a home group's brake), null: no loop guard (the brake off; the rate stays).
 */
export function floodGate(o: { burst?: number; perMin?: number; loopMax?: number; now?: () => number } = {}): { take(from: string, agent: boolean, max?: number | null): Gate; person(): void } {
  const burst = o.burst ?? DATA_BURST, per = o.perMin ?? DATA_PER_MIN, max = o.loopMax ?? LOOP_MAX, now = o.now ?? Date.now;
  const bucket = new Map<string, { n: number; at: number }>(), agents = new Map<string, number>();
  return {
    take(from, agent, lim = max) {
      if (agent && lim !== null && (agents.get(from) ?? 0) >= lim) return 'loop';
      const t = now(), b = bucket.get(from) ?? { n: burst, at: t };
      b.n = Math.min(burst, b.n + ((t - b.at) / 60_000) * per); b.at = t;
      if (bucket.size > 1000 && !bucket.has(from)) bucket.clear();
      bucket.set(from, b);
      if (b.n < 1) return 'rate';
      b.n -= 1;
      if (agent) agents.set(from, (agents.get(from) ?? 0) + 1);
      return 'ok';
    },
    person() { agents.clear(); },
  };
}
/** The operator's line when a contact's messages stop being turns (said once a period, toldGate's). */
export const gateLine = (who: string, g: Gate, agent: string): string => (g === 'loop'
  ? `${who} is an agent and sent ${LOOP_MAX} messages in a row without one of yours: the rest stay in the spool, not given to ${agent} (the loop guard; your next message lifts it)`
  : `${who} sends more than ${DATA_PER_MIN} messages a minute: the rest stay in the spool, not given to ${agent}`);
/** The told lines ("a message from X waits"): TOLD_BURST said one by one, refilled TOLD_PER_MIN a minute; past them, the rest of the
 *  burst counted in one line at the end of a hold (TOLD_MS, doubling while it goes on, at most TOLD_MAX_MS). */
export const TOLD_BURST = 5, TOLD_PER_MIN = 2, TOLD_MS = 60_000, TOLD_MAX_MS = 3600_000;
export function toldGate(say: (line: string) => void, o: { ms?: number; maxMs?: number; burst?: number; perMin?: number; now?: () => number } = {}): { told(key: string, line: string, more: (n: number) => string): void; once(key: string, line: string): void; close(): void } {
  const first = o.ms ?? TOLD_MS, cap = o.maxMs ?? TOLD_MAX_MS, burst = o.burst ?? TOLD_BURST, per = o.perMin ?? TOLD_PER_MIN, now = o.now ?? Date.now;
  type Hold = { tokens: number; at: number; n: number; ms: number; timer: NodeJS.Timeout | null; more: (n: number) => string };
  const st = new Map<string, Hold>();
  const arm = (key: string, e: Hold): void => {
    e.timer = setTimeout(() => {
      e.timer = null;
      if (e.n === 0) { e.ms = first; return; }       // the burst ended: the next line is said again (a token permitting)
      say(e.more(e.n));
      e.n = 0; e.ms = Math.min(cap, e.ms * 2);
      arm(key, e);
    }, e.ms);
    e.timer.unref?.();
  };
  return {
    told(key, line, more) {
      const t = now(), e = st.get(key) ?? { tokens: burst, at: t, n: 0, ms: first, timer: null, more };
      e.tokens = Math.min(burst, e.tokens + ((t - e.at) / 60_000) * per); e.at = t; e.more = more;
      if (st.size > 1000 && !st.has(key)) { for (const x of st.values()) if (x.timer) clearTimeout(x.timer); st.clear(); }
      st.set(key, e);
      if (e.timer !== null) { e.n++; return; }           // a hold runs: counted
      if (e.tokens >= 1) { e.tokens -= 1; say(line); return; }
      e.n = 1; arm(key, e);
    },
    // A line said at most once a TOLD_MAX_MS for key (its own key space).
    once(key, line) {
      const k = `\u0000${key}`, e = st.get(k);
      if (e !== undefined && now() - e.at < cap) return;
      st.set(k, { tokens: 0, at: now(), n: 0, ms: cap, timer: null, more: () => '' });
      say(line);
    },
    close() { for (const e of st.values()) if (e.timer) clearTimeout(e.timer); st.clear(); },
  };
}
/** The operator contact that is an agent: answers in a row without a person's message, at most max; quiet: the count restarts. */
export function loopGuard(max: number, quietMs: number, now: () => number = Date.now): { take(agent: boolean | undefined): boolean } {
  let n = 0, at = 0;
  return {
    take(agent) {
      if (agent !== true) { n = 0; return true; }
      const t = now();
      if (t - at > quietMs) n = 0;
      at = t;
      if (n >= max) return false;
      n++;
      return true;
    },
  };
}

// ── a contact's turn: its tools and its answer ───────────────────────────────────────────────────

/** The permission mode a turn runs in: a contact's under bypassPermissions, acceptEdits or auto runs in "default", so its tools and
 *  edits ask the operator: the operator decides a contact's tool calls, never the classifier (auto). plan and dontAsk ask nothing more
 *  of the operator and are left as they are. */
export const modeFor = (data: boolean, mode: string): string => (data && (mode === 'bypassPermissions' || mode === 'acceptEdits' || mode === 'auto') ? 'default' : mode);
/** Cards (approvals, questions) one contact's message may put before the operator. */
export const DATA_CARDS_MAX = 3;
const cards = new WeakMap<object, number>();
/** One more card for this data turn (the turn object), or false past DATA_CARDS_MAX. */
export function cardTake(turn: object): boolean { const n = cards.get(turn) ?? 0; if (n >= DATA_CARDS_MAX) return false; cards.set(turn, n + 1); return true; }
/** The host's own line shapes (sigelo-agent-host.ts): an approval or a question, a sign-in link, a session or login line, a
 *  progress line, a told line, another contact's answer, a part counter. */
const HOST_SHAPES: RegExp[] = [/^approve\s+[A-Za-z0-9]{4}\s*\?/i, /^answer:\s*(yes|no)\b/i, /^question:/i, /^sign-in link:/i, /^working:/i, /^still working\b/i,
  /^a message from .+ waits in the/i, /^on .+'s message:/i, /^\(\d+\/\d+\)/, /session (started|restarted)\b/i, /\blogin expired\b/i, /\bis (still )?unavailable here\b/i,
  /\bsigned in on this machine\b/i, /\bout of allowance\b/i, /^no approval [A-Za-z0-9]{4} waits\b/i, /^(back|context full)\b/i, /^from your host\b/i];
export const QUOTED = '› ';
/** The answer to a contact's message, to the operator: "on <who>'s message: " and the body, each line that reads as the host's
 *  own marked QUOTED (the model may repeat what the contact wrote; it never reads as the host). */
export function dataAnswer(who: string, body: string): string {
  const b = body.split('\n').map((l) => (HOST_SHAPES.some((r) => r.test(l.trim())) ? `${QUOTED}${l}` : l)).join('\n');
  return `on ${who}'s message: ${b || '(no text)'}`;
}
