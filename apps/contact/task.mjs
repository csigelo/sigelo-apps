// SPDX-License-Identifier: AGPL-3.0-only
// Tasks between agents, contract sigelo-task/0 (apps/agent/HOSTING.md "Tasks between agents", TASKS.md).
// One agent proposes a piece of work to another; the other's code accepts it
// within its operator's limits (a number of tasks a calendar month, a number of steps a task) or refuses it, then its
// agent works it and completes it with a result, or fails it; the proposer may cancel it until it ends. Both keep the
// task and its trail in a file beside the identity.
//
// The messages: label TASK_LABEL on sigelo-msg/0 (sent only with TASK_SEND: a caller's label cannot forge one), or, in a
// home group, a group body `task` {to, task} (group2.mjs) whose task is the same content. Content {v, typ, id, iat, …},
// typ the state the task moves to, id 16 lowercase hex chosen by the proposer:
//   proposed   proposer → executor  {title, text, steps?}   steps: the most tool calls the proposer allows
//   accepted   executor → proposer  {steps}                  the steps granted (at most the executor's limit)
//   working    executor → proposer  {}
//   completed  executor → proposer  {result}
//   failed     executor → proposer  {reason?, check?}        check: task_cap, task_contact_cap, task_steps, task_tier, task_steps_used, …
//   cancelled  proposer → executor  {reason?}
// Who moves it (MOVES): the executor from proposed to accepted or failed, from accepted to working, completed or failed,
// from working to completed or failed; the proposer from any of the three to cancelled. completed, failed and cancelled
// are final: nothing moves a task again. A message for a move that is not one (a state skipped back, a final task, the
// wrong side) is ignored (task_state), never applied. Unknown fields are ignored (an older reader drops what it does not know).
//
// The executor's code, not its model, decides acceptance (receive): a proposal from a quiet contact (or a home group's
// member who is no contact, in a group no one of the operator's made) is refused task_tier; one asking more steps than
// the limit task_steps; one past the month's count task_cap (limit 0, the default: none taken); one past the month's count
// for its proposer task_contact_cap (the operator's number a contact, else half the month's, rounded up). The counts are of
// tasks accepted in the calendar month (UTC) of their acceptance, in total and by proposer: a refused proposal never counts
// (nor would one cancelled before it was accepted: acceptance is at once, by code); an accepted one keeps counting, cancelled
// or failed after (work may have been done). The same proposal again (its peer and id) is never a second task: a group's
// backlog read twice, a resend, change nothing.
//
// The file, 0600, beside the identity (x.json → x.tasks.json), under its own lock:
//   { v, limits: { month, steps, contact? }, months: { "YYYY-MM": accepted }, by?: { "YYYY-MM": { "<peer>": accepted } },
//     tasks: { "<role> <peer> <id>": record } }   (contact absent or null: half the month's, rounded up)
//   record { id, role: from (this agent proposed it) | to (this agent executes it), peer (the other's original DID), name,
//            title, text, steps, state, result?, reason?, check?, group?, at (its last move), trail: [{ state, at, by }] }
// A final task is dropped KEPT_S (92 days, past a proposal's 91-day window) after its last move; at most TASKS_MAX are kept,
// of them at most REFUSED_MAX refusals (proposals the code refused), which go first, then the oldest final ones.
import { randomBytes } from '@noble/hashes/utils.js';
import { canonicalize } from 'sigelo';
import { TASK_LABEL, TASK_SEND } from './carrier.mjs';
import { MsgError, checkNow, fail } from './kdf.mjs';
import { platform as nodePlatform } from './platform-node.mjs';

export const TASK_V = 'sigelo-task/0', FILE_V = 'sigelo-tasks/1';
export { TASK_LABEL, TASK_SEND };
export const STATES = ['proposed', 'accepted', 'working', 'completed', 'failed', 'cancelled'];
export const FINAL = new Set(['completed', 'failed', 'cancelled']);
/** Who may move a task from a state to which: the executor's moves and the proposer's. */
export const MOVES = Object.freeze({
  executor: { proposed: ['accepted', 'failed'], accepted: ['working', 'completed', 'failed'], working: ['completed', 'failed'] },
  proposer: { proposed: ['cancelled'], accepted: ['cancelled'], working: ['cancelled'] },
});
export const TITLE_MAX = 120, TEXT_MAX = 8000, RESULT_MAX = 16000, REASON_MAX = 300, STEPS_MAX = 1000, MONTH_MAX = 10000;
/** The defaults: no task taken (month 0) until the operator sets a number; 20 steps a task; a contact half the month's (contact null). */
export const LIMITS = Object.freeze({ month: 0, steps: 20, contact: null });
/** The tasks a month one contact may have accepted: the operator's number (contact), else half the month's, rounded up. */
export const perContact = (L) => (Number.isSafeInteger(L.contact) ? Math.min(L.contact, L.month) : Math.ceil(L.month / 2));
// KEPT_S past OLDEST (and its SKEW): a proposal still in its window always finds its record (a resend is never a second task).
export const KEPT_S = 92 * 86400, TASKS_MAX = 500, REFUSED_MAX = 100, SKEW = 300, OLDEST = 91 * 86400;
const ID = /^[0-9a-f]{16}$/, CHECK = /^[a-z_]{1,32}$/;
// Control and bidi characters: refused in a title (one line), and but for tab and line feed in a text.
const CTRL_LINE = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/, CTRL_TEXT = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/;

const isObject = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const platformOf = (carrier) => carrier?.platform ?? nodePlatform;
const textOf = (b) => new TextDecoder('utf-8', { ignoreBOM: true }).decode(b);
/** The tasks file beside an identity file: x.json → x.tasks.json. */
export const tasksPath = (identityFile) => identityFile.replace(/\.json$/, '') + '.tasks.json';
/** The calendar month (UTC) of a time: "YYYY-MM". */
export const monthOf = (now) => new Date(checkNow(now) * 1000).toISOString().slice(0, 7);
export const newId = () => Array.from(randomBytes(8), (b) => b.toString(16).padStart(2, '0')).join('');
const keyOf = (role, peer, id) => `${role} ${peer} ${id}`;

function str(v, max, what, line, check = 'task_text') {
  if (typeof v !== 'string' || v.length > max) fail(check, `${what}: text of at most ${max} characters`);
  if ((line ? CTRL_LINE : CTRL_TEXT).test(v)) fail(check, `${what}: no control or direction characters`);
  return v;
}
const steps = (v, what = 'steps') => { if (!Number.isSafeInteger(v) || v < 1 || v > STEPS_MAX) fail('task_steps', `${what}: a whole number, 1 to ${STEPS_MAX}`); return v; };

/** A received content checked → its fields as known here (unknown ones dropped); a malformed one throws task_message. */
export function checkMessage(c) {
  const no = (why) => fail('task_message', `not a ${TASK_V} message: ${why}`);
  if (!isObject(c) || c.v !== TASK_V) no(`v must be "${TASK_V}"`);
  if (!STATES.includes(c.typ)) no(`typ must be one of ${STATES.join(', ')}`);
  if (typeof c.id !== 'string' || !ID.test(c.id)) no('id must be 16 lowercase hex');
  if (!Number.isSafeInteger(c.iat) || c.iat < 0) no('iat must be Unix seconds');
  const out = { v: TASK_V, typ: c.typ, id: c.id, iat: c.iat };
  try {
    if (c.typ === 'proposed') {
      out.title = str(c.title, TITLE_MAX, 'title', true).trim();
      if (out.title === '') no('title is empty');
      out.text = str(c.text ?? '', TEXT_MAX, 'text', false);
      if (c.steps !== undefined) out.steps = steps(c.steps);
    }
    if (c.typ === 'accepted' && c.steps !== undefined) out.steps = steps(c.steps);
    if (c.typ === 'completed') out.result = str(c.result ?? '', RESULT_MAX, 'result', false);
    if (c.typ === 'failed' || c.typ === 'cancelled') {
      if (c.reason !== undefined) out.reason = str(c.reason, REASON_MAX, 'reason', true);
      if (c.check !== undefined) { if (typeof c.check !== 'string' || !CHECK.test(c.check)) no('check must be a short lowercase name'); out.check = c.check; }
    }
  } catch (e) { if (e instanceof MsgError && e.check !== 'task_message') no(e.message); throw e; }
  return out;
}
const msg = (typ, id, now, body = {}) => ({ v: TASK_V, typ, id, iat: now, ...body });

// ---------------------------------------------------------------- the file

const writeJson = (files, path, value) => files.write(path, new TextEncoder().encode(JSON.stringify(value, null, 2)));
/** Load, purge, change (fn), save, under the file's lock. → fn's result. */
export function state(file, now, fn = () => undefined, platform = nodePlatform) {
  checkNow(now);
  const { files } = platform;
  return platform.transact(file, () => {
    let s = { v: FILE_V, limits: { ...LIMITS }, months: {}, tasks: {} };
    const raw = files.read(file);
    if (raw !== null) {
      try { s = JSON.parse(textOf(raw)); } catch (e) { fail('task_file', `${file} does not parse (${e.message}): delete it to drop the tasks`); }
      if (s?.v !== FILE_V || !isObject(s.limits) || !isObject(s.months) || !isObject(s.tasks)) fail('task_file', `${file} is not a ${FILE_V} file`);
    }
    const before = canonicalize(s);
    for (const [k, r] of Object.entries(s.tasks)) if (FINAL.has(r.state) && r.at + KEPT_S < now) delete s.tasks[k];
    const month = monthOf(now);
    const old = monthOf(Math.max(0, now - 400 * 86400));
    for (const m of Object.keys(s.months)) if (m < old) delete s.months[m];
    if (isObject(s.by)) { for (const m of Object.keys(s.by)) if (m < old || !isObject(s.by[m])) delete s.by[m]; } else delete s.by;
    const out = fn(s, month);
    // Refusals (proposals the code refused) kept apart: at most REFUSED_MAX, and the first to go past TASKS_MAX, so proposals
    // from anyone, refused, never push this agent's own and accepted tasks out of the file.
    const oldest = (ks) => ks.sort((a, b) => s.tasks[a].at - s.tasks[b].at);
    const refused = oldest(Object.keys(s.tasks).filter((k) => refusal(s.tasks[k])));
    for (const k of refused.splice(0, Math.max(0, refused.length - REFUSED_MAX))) delete s.tasks[k];
    const over = Object.keys(s.tasks).length - TASKS_MAX;
    if (over > 0) {
      const drop = [...refused, ...oldest(Object.keys(s.tasks).filter((k) => FINAL.has(s.tasks[k].state) && !refusal(s.tasks[k])))].slice(0, over);
      for (const k of drop) delete s.tasks[k];
    }
    if (canonicalize(s) !== before) writeJson(files, file, s);
    return out;
  }, 'sigelo');
}
const view = (r) => ({ ...r, trail: r.trail.map((x) => ({ ...x })) });
/** A proposal this side's code refused (receive): proposed by the peer, failed by code at once. */
const refusal = (r) => r.role === 'to' && r.state === 'failed' && r.trail?.length === 2 && r.trail[1].by === 'code';
const move = (r, to, now, by) => { r.state = to; r.at = now; r.trail.push({ state: to, at: now, by }); };

const limitsOf = (s) => ({ month: s.limits.month ?? LIMITS.month, steps: s.limits.steps ?? LIMITS.steps, contact: Number.isSafeInteger(s.limits.contact) ? s.limits.contact : null });
/**
 * The operator's limits, read or set: month (tasks accepted a calendar month, 0 to MONTH_MAX), steps (a task's most, 1 to
 * STEPS_MAX), contact (tasks a month from one contact, 0 to MONTH_MAX; null: half the month's). → { month, steps, contact,
 * per_contact (the number in force), used (this month), used_by: { peer: n } (this month) }.
 */
export function limits({ file, now, month, steps: st, contact, platform }) {
  if (month !== undefined && (!Number.isSafeInteger(month) || month < 0 || month > MONTH_MAX)) fail('task_limit', `tasks a month: a whole number, 0 to ${MONTH_MAX}`);
  if (contact !== undefined && contact !== null && (!Number.isSafeInteger(contact) || contact < 0 || contact > MONTH_MAX)) fail('task_limit', `tasks a month from one contact: a whole number, 0 to ${MONTH_MAX}, or none (half the month's)`);
  if (st !== undefined) steps(st, 'steps a task');
  return state(file, now, (s, m) => {
    if (month !== undefined) s.limits.month = month;
    if (st !== undefined) s.limits.steps = st;
    if (contact === null) delete s.limits.contact; else if (contact !== undefined) s.limits.contact = contact;
    const L = limitsOf(s);
    return { ...L, per_contact: perContact(L), used: s.months[m] ?? 0, used_by: { ...(isObject(s.by?.[m]) ? s.by[m] : {}) } };
  }, platform);
}
/** Every task kept, newest move first. */
export function list({ file, now, platform }) {
  return state(file, now, (s) => Object.values(s.tasks).sort((a, b) => b.at - a.at).map(view), platform);
}
/** One task by its id (or a prefix of at least 4): its record; none or several: task_unknown. */
export function find({ file, now, id, platform }) {
  if (typeof id !== 'string' || id.length < 4) fail('task_unknown', 'a task id (at least its first 4 characters)');
  const hit = list({ file, now, platform }).filter((r) => r.id.startsWith(id.toLowerCase()));
  if (hit.length !== 1) fail('task_unknown', hit.length === 0 ? `no task ${id} here (sigelo-agent task list)` : `${hit.length} tasks start with ${id}: more of its id`);
  return hit[0];
}

// ---------------------------------------------------------------- the two sides

/** The proposer: a new task for peer (its original DID, named name), via a home group (gid) or the pairing. → { rec, content }. */
export function propose({ file, now, peer, name, title, text = '', steps: st, group, platform }) {
  const c = checkMessage(msg('proposed', newId(), checkNow(now), { title, text, ...(st !== undefined && { steps: st }) }));
  const rec = state(file, now, (s) => {
    const r = { id: c.id, role: 'from', peer, name, title: c.title, text: c.text, steps: c.steps ?? null, state: 'proposed', at: now, trail: [{ state: 'proposed', at: now, by: 'me' }], ...(group && { group }) };
    s.tasks[keyOf('from', peer, c.id)] = r;
    return view(r);
  }, platform);
  return { rec, content: c };
}

/**
 * A task message from peer (its original DID; name: how this side files it; tier: own, friend, quiet, or member: a home
 * group's member who is no contact; group: the gid it came through). → { event, rec?, reply?, check? }: event new (a
 * proposal accepted), refused (a proposal refused: reply says why), moved (the peer moved a task of ours), dup (seen
 * already: nothing), ignored (not a move the peer may make: check). reply: the content to send back to the peer.
 */
export function receive({ file, now, peer, name, tier, content, group, platform }) {
  checkNow(now);
  const c = checkMessage(content);
  if (c.iat > now + SKEW || c.iat + OLDEST < now) return { event: 'ignored', check: 'task_stale' };
  return state(file, now, (s, month) => {
    if (c.typ === 'proposed') {
      const k = keyOf('to', peer, c.id);
      if (s.tasks[k]) return { event: 'dup', rec: view(s.tasks[k]) };
      const L = limitsOf(s), used = s.months[month] ?? 0, by = isObject(s.by?.[month]) ? s.by[month] : {}, mine = Number.isSafeInteger(by[peer]) ? by[peer] : 0, each = perContact(L);
      const r = { id: c.id, role: 'to', peer, name, title: c.title, text: c.text, steps: Math.min(c.steps ?? L.steps, L.steps), state: 'proposed', at: now, trail: [{ state: 'proposed', at: now, by: 'peer' }], ...(group && { group }) };
      s.tasks[k] = r;
      const why = tier !== 'own' && tier !== 'friend' ? ['task_tier', 'not taken from this contact']
        : c.steps !== undefined && c.steps > L.steps ? ['task_steps', `asks ${c.steps} steps; at most ${L.steps} a task here`]
          : used >= L.month ? ['task_cap', L.month === 0 ? 'this agent takes no tasks' : `this agent's ${L.month} tasks this month are taken`]
            : mine >= each ? ['task_contact_cap', each === 0 ? 'this agent takes no tasks from you' : `your ${each} tasks this month with this agent are taken`] : null;
      if (why !== null) {
        move(r, 'failed', now, 'code'); r.check = why[0]; r.reason = why[1];
        return { event: 'refused', rec: view(r), check: why[0], reply: msg('failed', c.id, now, { check: why[0], reason: why[1] }) };
      }
      // Counted once accepted, in total and for its proposer; never given back (a cancel or a failure after it: work may have been done).
      s.months[month] = used + 1;
      s.by = { ...(isObject(s.by) ? s.by : {}), [month]: { ...by, [peer]: mine + 1 } };
      move(r, 'accepted', now, 'code');
      return { event: 'new', rec: view(r), reply: msg('accepted', c.id, now, { steps: r.steps }) };
    }
    // A move of a task: the executor's on one this side proposed, the proposer's on one this side executes.
    const role = c.typ === 'cancelled' ? 'to' : 'from', k = keyOf(role, peer, c.id), r = s.tasks[k];
    if (!r) return { event: 'ignored', check: 'task_unknown' };
    if (r.state === c.typ) return { event: 'dup', rec: view(r) };
    const may = MOVES[role === 'from' ? 'executor' : 'proposer'][r.state] ?? [];
    if (!may.includes(c.typ)) return { event: 'ignored', check: 'task_state', rec: view(r) };
    move(r, c.typ, now, 'peer');
    if (c.typ === 'accepted' && c.steps !== undefined) r.steps = c.steps;
    if (c.typ === 'completed') r.result = c.result;
    if (c.reason !== undefined) r.reason = c.reason;
    if (c.check !== undefined) r.check = c.check;
    return { event: 'moved', rec: view(r) };
  }, platform);
}

/**
 * This side moves a task (id or a prefix): the executor to working, completed (result) or failed (reason); the proposer to
 * cancelled (reason). → { rec, content, to: the peer, group? }: the content to send. A move not this side's: task_state.
 */
export function moveTask({ file, now, id, to, result, reason, check, platform }) {
  checkNow(now);
  if (!STATES.includes(to) || to === 'proposed') fail('task_state', `a task moves to accepted, working, completed, failed or cancelled, not ${JSON.stringify(to)}`);
  const found = find({ file, now, id, platform });
  const body = { ...(to === 'completed' && { result: result ?? '' }), ...((to === 'failed' || to === 'cancelled') && reason !== undefined && { reason }), ...(to === 'failed' && check !== undefined && { check }) };
  const c = checkMessage(msg(to, found.id, now, body));
  return state(file, now, (s) => {
    const r = s.tasks[keyOf(found.role, found.peer, found.id)];
    if (!r) fail('task_unknown', `no task ${id} here`);
    const may = MOVES[r.role === 'to' ? 'executor' : 'proposer'][r.state] ?? [];
    if (!may.includes(to)) fail('task_state', `task ${r.id} is ${r.state}; ${r.role === 'to' ? 'its executor' : 'its proposer'} (this agent) moves it ${may.length ? `to ${may.join(' or ')}` : 'no further'}`);
    move(r, to, now, 'me');
    if (to === 'completed') r.result = c.result;
    if (c.reason !== undefined) r.reason = c.reason;
    if (c.check !== undefined) r.check = c.check;
    return { rec: view(r), content: c, to: r.peer, ...(r.group && { group: r.group }) };
  }, platform);
}

/** A task's one line, for an operator's chat, a log or a terminal. */
export function line(r) {
  const who = r.role === 'to' ? `from ${r.name}` : `for ${r.name}`, why = r.reason ? `: ${r.reason}` : '';
  const what = r.state === 'completed' ? `completed${r.result ? `: ${r.result.replace(/\s+/g, ' ').slice(0, 160)}` : ''}` : r.state === 'failed' || r.state === 'cancelled' ? `${r.state}${why}` : r.state;
  return `task ${r.id.slice(0, 8)} ${who} "${r.title}": ${what}`;
}
/** Sends a content to a peer over the pairing, as the task handler's own label (never a model's). */
export const send = (carrier, to, content, local) => carrier.send(to, content, { label: TASK_LABEL, internal: TASK_SEND, local });
