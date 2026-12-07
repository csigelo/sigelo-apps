// SPDX-License-Identifier: AGPL-3.0-only
// Signed statements (apps/agent/UI-API.md "Signed statements"; page.mjs's header): a text signed with an identity's key,
// portable: the text, a line naming the signer's four words, and `sigelo-statement/0 <base64url of JCS {body, sig,
// bundle}>`; body {v, typ: "statement", did, iat, text}, sig over "sigelo\n" ‖ JCS(body) (SPEC §3), bundle the chain
// only. Checked offline against that bundle (SPEC §9). The page's chat statements and the market's catalogs (market.mjs).
import { utf8ToBytes } from '@noble/hashes/utils.js';
import { canonicalize, did as didOf, parseBytes, verify, verifySig } from 'sigelo';
import { signAs } from './kdf.mjs';
import { didWords } from './short.mjs';

export const STATEMENT_LABEL = 'sigelo-statement/0', STATEMENT_MAX = 10_000;
const refuse = (status, check, message) => { throw Object.assign(new Error(message), { check, status }); };
const b64 = (bytes) => { let t = ''; for (let i = 0; i < bytes.length; i += 0x8000) t += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(t); };
const unb64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
const b64url = (bytes) => b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (t) => unb64(t.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (t.length % 4)) % 4));
export const chainOnly = (b) => ({ v: 'sigelo/0', typ: 'bundle', genesis: b.genesis, rotations: b.rotations ?? [], bindings: [], attestations: [], issuers: [] });
export const SIGNED_LINE = /\n-- Signed with sigelo by [a-z]+ [a-z]+ [a-z]+ [a-z]+\. Check it in the sigelo app\.\s*$/;
/** A statement signed now by identity id ({sign | secret, bundle}, the carrier's): → its portable text. */
export function signStatement(id, text, now) {
  if (typeof text !== 'string' || text.trim() === '' || text.length > STATEMENT_MAX) refuse(400, 'body', `text: 1 to ${STATEMENT_MAX} characters`);
  const bundle = chainOnly(id.bundle), r = verify(bundle, now);
  const body = { v: STATEMENT_LABEL, typ: 'statement', did: r.did, iat: now, text: text.trim() };
  const blob = { body, sig: signAs(id, body), bundle };
  return `${body.text}\n-- Signed with sigelo by ${didWords(r.chain[0])}. Check it in the sigelo app.\n${STATEMENT_LABEL} ${b64url(utf8ToBytes(canonicalize(blob)))}`;
}
/**
 * A statement's portable text checked offline (SPEC §9 on its bundle, then the signature by the key of the DID it names):
 * → {valid: true, text, iat, did, original, chain, current, created, edited} or {valid: false, check, message}. edited: the
 * text shown above the signature differs from the one signed (the signed one is what counts).
 */
export function checkStatement(portable, now) {
  const no = (check, message) => ({ valid: false, check, message });
  const t = String(portable ?? '').replace(/\r\n?/g, '\n');
  const m = /(?:^|\n)sigelo-statement\/0\s+([A-Za-z0-9_\-\s]+?)\s*$/.exec(t);
  if (!m) return no('statement_format', 'No sigelo signature in this text: paste all of it, the last line too.');
  let blob;
  try { blob = parseBytes(unb64url(m[1].replace(/\s+/g, ''))); } catch { return no('statement_format', 'The signature line is cut or changed: paste all of it.'); }
  const keys = (o) => (o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o).sort().join() : '');
  const { body, sig, bundle } = blob ?? {};
  if (keys(blob) !== 'body,bundle,sig' || keys(body) !== 'did,iat,text,typ,v' || body.v !== STATEMENT_LABEL || body.typ !== 'statement' || typeof body.did !== 'string'
    || !Number.isSafeInteger(body.iat) || body.iat < 0 || typeof body.text !== 'string' || body.text.length > STATEMENT_MAX || typeof sig !== 'string') {
    return no('statement_format', 'Not a sigelo signed message.');
  }
  let r;
  try { r = verify(bundle, now); } catch (e) { return no('statement_identity', `The identity it carries does not verify (${e.message}).`); }
  const g = [bundle.genesis, ...bundle.rotations.map((x) => x.next_genesis)].find((x) => { try { return didOf(x) === body.did; } catch { return false; } });
  if (!g || !r.chain.includes(body.did)) return no('statement_identity', 'The key that signed it is not in the identity it carries.');
  if (!verifySig(g.key, body, sig)) return no('statement_sig', 'The text or its signature was changed after it was signed.');
  if (body.iat > now + 300) return no('statement_time', 'It says it was signed in the future: the signer\'s clock is wrong, or it was changed.');
  const shown = t.slice(0, m.index).replace(SIGNED_LINE, '').trim();
  return { valid: true, text: body.text, iat: body.iat, did: body.did, original: r.chain[0], chain: r.chain, current: r.did === body.did, created: bundle.genesis.created ?? null,
    edited: shown !== '' && shown !== body.text.trim() };
}
