// SPDX-License-Identifier: AGPL-3.0-only
// A received message in its portable signed form (apps/agent/UI-API.md "Signed messages"): what a contact or a group
// member signed, handed on so someone else checks it offline. Three lines, as a signed statement (statement.mjs):
//
//   <the text as signed (a file: its name)>
//   -- Signed with sigelo by <four words>. Check it in the sigelo app.
//   sigelo-signed/0 <base64url of JCS {body, sig, chain}>
//
// body: the signed body exactly as it came (a chat's sigelo-msg/0 envelope body, a home group's sigelo-group/2 msg, edit
// or poll body), its time (iat) and its signer (from) inside; sig: its detached signature over "sigelo\n" ‖ JCS(body)
// (SPEC §3); chain: the signer's {genesis, rotations}, as far as this device holds it. Checked offline: SPEC §9 over the
// chain, then the signature by the key of the DID body.from names. Not deniable: anyone holding it can show who signed it.
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { canonicalize, did as didOf, parseBytes, verify, verifySig } from 'sigelo';
import { MSG_V } from './kdf.mjs';
import { GROUP2_V, checkBody } from './home-wire.mjs';
import { didWords } from './short.mjs';
import { SIGNED_LINE, chainOnly } from './statement.mjs';

export const SIGNED_LABEL = 'sigelo-signed/0', SIGNED_MAX = 64_000;
export const SIGNED_RE = /(?:^|\n)sigelo-signed\/0\s+([A-Za-z0-9_\-\s]+?)\s*$/;
const MSG_KEYS = 'content,epoch,from,iat,label,n,pair,to,typ,v';
const GROUP_TYPS = new Set(['msg', 'edit', 'poll']);
const b64url = (bytes) => { let t = ''; for (let i = 0; i < bytes.length; i += 0x8000) t += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(t).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); };
const unb64url = (t) => Uint8Array.from(atob(t.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (t.length % 4)) % 4)), (c) => c.charCodeAt(0));
const isObj = (o) => o !== null && typeof o === 'object' && !Array.isArray(o);

/** What a signed body says, in words: a chat's text, a group's text, a poll's question or a file's name (null: none). */
export function signedText(body) {
  if (body?.v === MSG_V) return typeof body.content === 'string' ? body.content : null;
  if (body?.v !== GROUP2_V) return null;
  if (body.typ === 'poll') return typeof body.question === 'string' ? body.question : null;
  if (typeof body.text === 'string' && body.text !== '') return body.text;
  return typeof body.file?.name === 'string' ? body.file.name : null;
}
// The body's shape: a chat's envelope body with a text, or a home group's msg, edit or poll (home-wire.mjs checkBody).
function shapeOk(body) {
  if (!isObj(body)) return false;
  if (body.v === MSG_V) return Object.keys(body).sort().join() === MSG_KEYS && body.typ === 'message' && typeof body.content === 'string' && typeof body.from === 'string' && Number.isSafeInteger(body.iat) && body.iat >= 0;
  if (body.v !== GROUP2_V || !GROUP_TYPS.has(body.typ)) return false;
  try { checkBody(body); } catch { return false; }
  return signedText(body) !== null;
}

/** {body, sig, chain: {genesis, rotations}}, now (unix seconds) → the portable text. The chain holds the key of body.from. */
export function signedForm({ body, sig, chain }, now) {
  const text = signedText(body);
  if (text === null) throw Object.assign(new Error('nothing to show of this message in words'), { check: 'signed_none' });
  const ch = { genesis: chain.genesis, rotations: chain.rotations ?? [] }, r = verify(chainOnly(ch), now);
  return `${text.trim()}\n-- Signed with sigelo by ${didWords(r.chain[0])}. Check it in the sigelo app.\n${SIGNED_LABEL} ${b64url(utf8ToBytes(canonicalize({ body, sig, chain: ch })))}`;
}

/**
 * A portable signed message checked offline → {valid: true, form: 'message' | 'group', text, iat, did, original, chain,
 * current, created, edited, gid?, group_typ?, file?} or {valid: false, check, message}, as statement.mjs checkStatement
 * answers. did: the DID that signed (body.from); original: its chain's first; gid: a group's id (never its name).
 */
export function checkSigned(portable, now) {
  const no = (check, message) => ({ valid: false, check, message });
  const t = String(portable ?? '').replace(/\r\n?/g, '\n');
  const m = SIGNED_RE.exec(t);
  if (!m) return no('statement_format', 'No sigelo signature in this text: paste all of it, the last line too.');
  if (m[1].length > SIGNED_MAX) return no('statement_format', 'Too long for a signed message.');
  let blob;
  try { blob = parseBytes(unb64url(m[1].replace(/\s+/g, ''))); } catch { return no('statement_format', 'The signature line is cut or changed: paste all of it.'); }
  const keys = (o) => (isObj(o) ? Object.keys(o).sort().join() : '');
  const { body, sig, chain } = blob ?? {};
  if (keys(blob) !== 'body,chain,sig' || keys(chain) !== 'genesis,rotations' || !Array.isArray(chain.rotations) || typeof sig !== 'string' || !shapeOk(body)) return no('statement_format', 'Not a sigelo signed message.');
  let r;
  try { r = verify(chainOnly(chain), now); } catch (e) { return no('statement_identity', `The identity it carries does not verify (${e.message}).`); }
  const g = [chain.genesis, ...chain.rotations.map((x) => x.next_genesis)].find((x) => { try { return didOf(x) === body.from; } catch { return false; } });
  if (!g || !r.chain.includes(body.from)) return no('statement_identity', 'The key that signed it is not in the identity it carries.');
  if (!verifySig(g.key, body, sig)) return no('statement_sig', 'The text or its signature was changed after it was signed.');
  if (body.iat > now + 300) return no('statement_time', 'It says it was signed in the future: the signer\'s clock is wrong, or it was changed.');
  const text = signedText(body), shown = t.slice(0, m.index).replace(SIGNED_LINE, '').trim();
  const group = body.v === GROUP2_V;
  return { valid: true, form: group ? 'group' : 'message', text, iat: body.iat, did: body.from, original: r.chain[0], chain: r.chain, current: r.did === body.from, created: chain.genesis.created ?? null,
    edited: shown !== '' && shown !== text.trim(), ...(group && { gid: body.gid, group_typ: body.typ, ...(body.typ === 'msg' && typeof body.file?.name === 'string' && { file: body.file.name }) }) };
}
