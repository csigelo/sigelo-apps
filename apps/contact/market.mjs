// SPDX-License-Identifier: AGPL-3.0-only
// The market's client core (design/market.md M1; relay/README.md "Market"; apps/agent/MARKET.md): the seller's catalog
// served from its own device, pointers at its relay, the k/ ask lane both ways, search, and the contact request.
//
//   const m = makeMarket({ carrier, base?, clock?, onEvent? })     base: the identity file less .json (pathsFor's)
//   m.setup(fields), m.settings()        name, country, vat_id, currency, hours, lang; monero, stripe_link, stripe_key,
//                                        coin, bank kept for a later slice (nothing done with them)
//   m.catalog() → { catalog, statement } | null; m.setCatalog({ hours?, lang?, seller? }); m.addEntry(e), m.updateEntry(id, patch),
//   m.removeEntry(id) → the entry and rev; m.putAsset(bytes, type, { digital? }) → { sha256, size, type }; m.asset(sha256) → bytes | null
//   await m.publish(), await m.unpublish(), await m.round()   pointers posted, renewed daily, deleted; lapses
//   m.attach()                            a started carrier answers asks (setLane): catalogs, assets, contact requests;
//   m.extend(lane)                        another reader of the ask topic (profile.mjs): its asks, its topic held, its rounds
//   await m.search({ q, cat, kind }), await m.fetch(ask, { want }), await m.request({ listing, entry, gross })
//   m.requests(), m.sent(), await m.answer(id, 'accept' | 'decline' | 'block'), m.notice(), m.ackNotice()
//
// Files beside the identity: <base>.catalog.json (the catalog, as design/market.md §2, plus `ask` and `kem`), its assets in
// <base>.catalog/ by SHA-256 (≤ 16 MB), <base>.market.json (0600: the ask topic, the X-Wing seed, the setup with its keys,
// the rows posted, requests both ways, blocked DIDs, catalogs fetched), assets fetched in <base>.market-cache/.
//
// Wire (design/market.md §2; the relay sees opaque bytes on k/ topics, relay/listings.mjs):
//   ask        JCS { v: "sigelo-catalog-ask/0", typ: "catalog-ask", did, iat, to, kem_pk, reply, want?, bundle, sig } ≤ 4 KB
//   request    JCS { v: "sigelo-contact-request/0", typ: "contact-request", did, iat, to, listing, entry, gross, settle?,
//              invite, bundle, sig } ≤ 4 KB. sig over "sigelo\n" ‖ JCS(the rest, less bundle and sig) (SPEC §3), by the
//              key of did (the asker's current DID), bundle its chain only (genesis and rotations), checked by SPEC §9.
//              invite: the requester's one-time long code (invite.mjs, never parked), sealed to the catalog's `kem`:
//              b64url(X-Wing ciphertext ‖ nonce ‖ XChaCha20-Poly1305), key HKDF-SHA256(shared, salt LABEL.invite, info to).
//   answer     frames ≤ 256 KB on the asker's reply topic: 0x01 ‖ kind ‖ answer id (8) ‖ seq (u16) ‖ total (u16), then
//              kind 1 (to kem_pk): X-Wing ciphertext (1,120) ‖ nonce (24) ‖ AEAD, key HKDF(shared, LABEL.answer, topic);
//              kind 2 (a refused request, within the reply topic's 60 s): nonce ‖ AEAD, key HKDF(invite secret,
//              LABEL.refused, topic), on the topic "k/" + hex HKDF(invite secret, LABEL.reply, 16). Additional data: the
//              bytes before the nonce ‖ the topic. The frames' plaintexts, in order, are JCS { v: "sigelo-catalog-answer/0",
//              catalog, statement } or { v, assets: [{ sha256, type, data }] } or { v, refused: true }.
// A catalog is trusted only once its statement (statement.mjs) verifies offline, signs the hash of its JCS, names the
// catalog's did as its signer's original DID, and the catalog names the ask topic it came from.
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import { canonicalize, did as didOf, parseBytes, verify, verifySig } from 'sigelo';
import { MsgError, signAs } from './kdf.mjs';
import { parseInvite } from './invite.mjs';
import { didWords } from './short.mjs';
import { imageType } from './photo.mjs';
import { chainOnly, checkStatement, signStatement } from './statement.mjs';
import * as C from './catalog.mjs';
import * as U from './unspsc.mjs';

export const ASK_V = 'sigelo-catalog-ask/0', REQUEST_V = 'sigelo-contact-request/0', ANSWER_V = 'sigelo-catalog-answer/0', MARKET_V = 'sigelo-market/0';
export const LISTING_V = U.LISTING_V;
/** design/market.md §5, verbatim: shown once before the first publish. */
export const NOTICE_TEXT = 'You publish this listing yourself, from your own device. Nobody else stores it or checks it. You answer for it under the law where you are and where you sell. What is legal in one country may be a crime in another. Sigelo moderates nothing it does not host.';
export const LABEL = { invite: 'sigelo-contact-request/0 invite', reply: 'sigelo-contact-request/0 reply', refused: 'sigelo-contact-request/0 refused', answer: 'sigelo-catalog-answer/0' };
export const DAY = 86400, REQUEST_S = 7 * DAY, RENEW_S = DAY, LISTING_S = 30 * DAY, ASK_SKEW = 600, REFUSE_S = 60, CACHE_S = 3600;
export const ASK_BYTES = 4096, FRAME_BYTES = 256 * 1024, FRAME_DATA = 200 * 1024, WANT_MAX = 16, ASKS_PER_SEARCH = 10, SEARCH_MS = 20000;
/** Asks answered per asking identity and in all, per 10 minutes (the relay's own brake is 10 per identity). */
export const BRAKE = { per: 10, all: 120, window: 600 };
const XWING_PUB = 1216, XWING_CT = 1120, NONCE = 24, HEAD = 14, TOPIC = /^k\/[0-9a-f]{32}$/;
const fail = (check, why) => { throw new MsgError(check, why); };
const isObj = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const hex = bytesToHex;
const b64 = (bytes) => { let t = ''; for (let i = 0; i < bytes.length; i += 0x8000) t += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(t); };
const unb64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
export const b64u = (b) => b64(b).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
export function unb64u(t) {
  if (typeof t !== 'string' || !/^[A-Za-z0-9_-]*$/.test(t)) return null;
  try { return unb64(t.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (t.length % 4)) % 4)); } catch { return null; }
}
const kdf = (ikm, label, info, n = 32) => hkdf(sha256, ikm, utf8ToBytes(label), utf8ToBytes(info), n);
const newTopic = () => `k/${hex(randomBytes(16))}`;
const fold = (t) => String(t ?? '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

// ---------------------------------------------------------------- signed asks (both kinds)

/** A body signed by identity id (the carrier's) with its chain → the wire object { …body, bundle, sig }. */
export function signed(id, body) {
  return { ...body, bundle: chainOnly(id.bundle), sig: signAs(id, body) };
}
/**
 * An ask or a request as it came, checked: its keys exactly `keys` (want optional), v and typ, its time within ASK_SKEW, its
 * chain by SPEC §9, its DID in that chain and its signature by that DID's key → { body, did (current), original }.
 */
export function checkSigned(o, v, typ, keys, now, optional = []) {
  if (!isObj(o)) fail('market_ask', 'not an object');
  const ks = Object.keys(o);
  if (!keys.every((k) => ks.includes(k)) || !ks.every((k) => keys.includes(k) || optional.includes(k))) fail('market_ask', `want {${keys.join(', ')}}`);
  if (o.v !== v || o.typ !== typ) fail('market_ask', `v ${v}, typ ${typ}`);
  if (!Number.isSafeInteger(o.iat) || Math.abs(o.iat - now) > ASK_SKEW) fail('market_time', 'iat: more than 10 minutes from this clock');
  const { bundle, sig, ...body } = o;
  if (!isObj(bundle) || (bundle.bindings?.length ?? 0) + (bundle.attestations?.length ?? 0) + (bundle.issuers?.length ?? 0) > 0) fail('market_ask', 'bundle: the chain only');
  let r;
  try { r = verify(bundle, now); } catch (e) { fail('market_identity', `the chain does not verify (${e.message})`); }
  const g = [bundle.genesis, ...(bundle.rotations ?? []).map((x) => x.next_genesis)].find((x) => { try { return didOf(x) === body.did; } catch { return false; } });
  if (!g || !r.chain.includes(body.did) || body.did !== r.did) fail('market_identity', 'did: not the chain\'s current DID');
  if (typeof sig !== 'string' || !verifySig(g.key, body, sig)) fail('market_sig', 'the signature does not verify');
  return { body, did: body.did, original: r.chain[0] };
}

// ---------------------------------------------------------------- frames

function frames(kind, content, topic, keyFor, rng = randomBytes) {
  const pt = utf8ToBytes(canonicalize(content)), id = rng(8), total = Math.max(1, Math.ceil(pt.length / FRAME_DATA)), out = [];
  if (total > 0xffff) fail('market_size', 'an answer too large');
  for (let seq = 0; seq < total; seq++) {
    const head = new Uint8Array(HEAD);
    head[0] = 0x01; head[1] = kind; head.set(id, 2);
    new DataView(head.buffer).setUint16(10, seq); new DataView(head.buffer).setUint16(12, total);
    const { pre, key } = keyFor(), nonce = rng(NONCE), at = concatBytes(head, pre);
    out.push(concatBytes(at, nonce, xchacha20poly1305(key, nonce, concatBytes(at, utf8ToBytes(topic))).encrypt(pt.subarray(seq * FRAME_DATA, (seq + 1) * FRAME_DATA))));
  }
  return out;
}
/** An answer (kind 1) sealed to an asker's X-Wing key, as frames for its reply topic. */
export function sealAnswer(content, kemPk, topic, rng = randomBytes) {
  return frames(1, content, topic, () => { const { cipherText, sharedSecret } = xwing.encapsulate(kemPk, rng(64)); return { pre: cipherText, key: kdf(sharedSecret, LABEL.answer, topic) }; }, rng);
}
/** A refusal (kind 2) under a request's invite secret. */
export const sealRefused = (secret, topic, rng = randomBytes) => frames(2, { v: ANSWER_V, refused: true }, topic, () => ({ pre: new Uint8Array(0), key: kdf(secret, LABEL.refused, topic) }), rng);
/** The frames come in on a reply topic: whole answers out → [content], the parts kept in `parts` (a Map). */
export function openFrames(bytesList, topic, { secretKey = null, secret = null } = {}, parts = new Map()) {
  const done = [];
  for (const b of bytesList) {
    if (!(b instanceof Uint8Array) || b.length < HEAD + NONCE + 16 || b.length > FRAME_BYTES || b[0] !== 0x01 || (b[1] !== 1 && b[1] !== 2)) continue;
    const dv = new DataView(b.buffer, b.byteOffset), seq = dv.getUint16(10), total = dv.getUint16(12), id = hex(b.subarray(2, 10));
    if (total === 0 || seq >= total || total > 128) continue;
    let pre = 0, key;
    try {
      if (b[1] === 1) {
        if (!secretKey) continue;
        pre = XWING_CT;
        key = kdf(xwing.decapsulate(b.subarray(HEAD, HEAD + XWING_CT), secretKey), LABEL.answer, topic);
      } else { if (!secret) continue; key = kdf(secret, LABEL.refused, topic); }
      const at = b.subarray(0, HEAD + pre), nonce = b.subarray(HEAD + pre, HEAD + pre + NONCE);
      const pt = xchacha20poly1305(key, nonce, concatBytes(at, utf8ToBytes(topic))).decrypt(b.subarray(HEAD + pre + NONCE));
      const p = parts.get(id) ?? { total, got: new Map() };
      if (p.total !== total) continue;
      p.got.set(seq, pt);
      parts.set(id, p);
      if (p.got.size === total) {
        parts.delete(id);
        try { done.push(parseBytes(concatBytes(...[...Array(total).keys()].map((i) => p.got.get(i))))); } catch {}
      }
    } catch { /* not ours, or altered: dropped */ }
  }
  return done;
}

// ---------------------------------------------------------------- the invite sealed into a request

export function sealInvite(code, kemPk, to, rng = randomBytes) {
  const { cipherText, sharedSecret } = xwing.encapsulate(kemPk, rng(64)), nonce = rng(NONCE);
  return b64u(concatBytes(cipherText, nonce, xchacha20poly1305(kdf(sharedSecret, LABEL.invite, to), nonce, utf8ToBytes(to)).encrypt(utf8ToBytes(code))));
}
export function openInvite(sealed, secretKey, to) {
  const b = unb64u(sealed);
  if (!b || b.length < XWING_CT + NONCE + 17 || b.length > 1024 + XWING_CT) fail('market_invite', 'invite: a sealed code');
  try {
    const ss = xwing.decapsulate(b.subarray(0, XWING_CT), secretKey);
    return new TextDecoder('utf-8', { fatal: true }).decode(xchacha20poly1305(kdf(ss, LABEL.invite, to), b.subarray(XWING_CT, XWING_CT + NONCE), utf8ToBytes(to)).decrypt(b.subarray(XWING_CT + NONCE)));
  } catch { return fail('market_invite', 'the sealed code does not open here'); }
}
/** The reply topic of a request and the key of its refusal, both from the code's one-time secret. */
export const requestReply = (secret) => `k/${hex(kdf(secret, LABEL.reply, '', 16))}`;

/** A catalog answer checked (the header's last paragraph) → { catalog, statement, words }, or throws market_catalog. */
export function checkAnswer(a, ask, now) {
  if (!isObj(a) || a.v !== ANSWER_V || !isObj(a.catalog) || typeof a.statement !== 'string') fail('market_catalog', 'not a catalog answer');
  const s = checkStatement(a.statement, now);
  if (!s.valid) fail('market_catalog', `its statement: ${s.message}`);
  C.checkCatalog(a.catalog);
  if (s.text !== C.statementText(a.catalog)) fail('market_catalog', 'the statement signs another catalog (changed after signing)');
  if (s.original !== a.catalog.did) fail('market_catalog', 'the statement is signed by another identity than the catalog names');
  if (a.catalog.ask !== ask) fail('market_catalog', 'the catalog names another ask topic than the one asked');
  return { catalog: a.catalog, statement: a.statement, words: didWords(a.catalog.did) };
}

// ---------------------------------------------------------------- pictures for a cover

/** A JPEG or WebP's width and height from its header, or null. */
export function imageSize(b) {
  const t = imageType(b);
  if (t === 'image/jpeg') {
    for (let i = 2; i + 9 < b.length;) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1], len = (b[i + 2] << 8) | b[i + 3];
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8] };
      i += 2 + len;
    }
    return null;
  }
  if (t === 'image/webp') {
    const k = String.fromCharCode(...b.subarray(12, 16));
    if (k === 'VP8X') return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) };
    if (k === 'VP8 ') return { w: ((b[27] << 8) | b[26]) & 0x3fff, h: ((b[29] << 8) | b[28]) & 0x3fff };
    if (k === 'VP8L') { const x = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24); return { w: (x & 0x3fff) + 1, h: ((x >>> 14) & 0x3fff) + 1 }; }
  }
  return null;
}
/** A cover (sigelo-photo/0 preview, ≤ 24 KB) from a small JPEG or WebP's bytes, or throws market_cover. */
export function coverOf(bytes, name = 'cover') {
  const type = imageType(bytes), wh = type && imageSize(bytes);
  if (!type || !wh || wh.w < 1 || wh.h < 1) fail('market_cover', 'a cover is a JPEG or WebP picture');
  if (bytes.length > C.COVER_MAX) fail('market_cover', `a cover is at most ${C.COVER_MAX / 1024} KB (this one ${Math.ceil(bytes.length / 1024)} KB): make it smaller first`);
  return { type, data: b64(bytes), w: Math.min(wh.w, 4096), h: Math.min(wh.h, 4096), sha256: hex(sha256(bytes)), size: bytes.length, name: String(name).slice(0, 255) || 'cover' };
}

// ---------------------------------------------------------------- the market of one identity

/** A market verb by name with its options (a CLI beside a watcher asks it to run one: sigelo-agent-contact.ts askWatcher). */
export function runOp(m, op, o = {}) {
  if (op === 'search') return m.search(o);
  if (op === 'request') return m.request(o);
  if (op === 'answer') return m.answer(o.id, o.what);
  if (op === 'fetch') return m.fetch(o.listing, o);
  return fail('market_op', `no market verb ${JSON.stringify(op)}`);
}

export function makeMarket({ carrier, base = carrier.statePath.replace(/(\.carrier)?\.json$/, ''), clock = carrier.clock, onEvent = () => {} }) {
  const F = carrier.platform.files, P = carrier.platform.path;
  const paths = { catalog: `${base}.catalog.json`, assets: `${base}.catalog`, market: `${base}.market.json`, cache: `${base}.market-cache` };
  const now = () => clock();
  const emit = (e) => { try { onEvent(e); } catch {} };
  const readJson = (name) => { const b = F.read(name); if (b === null) return null; try { return parseBytes(b); } catch { return fail('market_file', `${name} is not JSON: restore it, or remove it to start again`); } };
  const writeJson = (name, v) => F.write(name, utf8ToBytes(JSON.stringify(v)));
  const fresh = () => ({ v: MARKET_V, ask: newTopic(), kem_seed: hex(randomBytes(32)), setup: null, published: false, rows: {}, requests: {}, sent: {}, blocked: [], cache: {}, assets: {}, notice_at: null, statement: null });
  const lockedMarket = (fn) => carrier.platform.transact(paths.market, () => {
    const m = { ...fresh(), ...(readJson(paths.market) ?? {}) };
    const r = fn(m);
    writeJson(paths.market, m);
    return r;
  }, 'sigelo market');
  const market = () => { if (F.read(paths.market) === null) lockedMarket(() => {}); return { ...fresh(), ...readJson(paths.market) }; };
  // Another reader of this ask topic (profile.mjs, design/profile.md §3): { takes(v), live(), onAsk(o, topic), onRound() }.
  let extra = null;
  const kemKeys = (m) => xwing.keygen(Uint8Array.from(m.kem_seed.match(/../g), (h) => parseInt(h, 16)));
  function me() {
    const id = carrier.identity(), r = verify(chainOnly(id.bundle), now());
    return { id, did: r.did, original: r.chain[0] };
  }

  // ---- setup and the catalog

  function setup(f) {
    if (!isObj(f)) fail('market_setup', 'setup: an object');
    const seller = C.checkSeller({ name: f.name, country: f.country, currency: f.currency, ...(f.vat_id ? { vat_id: f.vat_id } : {}) });
    const hours = f.hours === undefined ? null : C.checkHours(f.hours);
    const lang = f.lang ?? 'en';
    if (!C.LANG.test(lang)) fail('market_setup', 'lang: a language tag (BCP 47, e.g. de)');
    const opt = (k, ok, why) => { if (f[k] === undefined || f[k] === null || f[k] === '') return {}; if (!ok(f[k])) fail('market_setup', why); return { [k]: f[k] }; };
    const s = {
      ...seller, hours, lang,
      monero: f.monero === 'keeper' ? 'keeper' : null,
      // Kept for the payment slice (design/market.md M3): stored, nothing done with them yet.
      ...opt('stripe_link', (x) => typeof x === 'string' && /^https:\/\/buy\.stripe\.com\/\S{1,200}$/.test(x), 'stripe_link: https://buy.stripe.com/…'),
      ...opt('stripe_key', (x) => typeof x === 'string' && /^(rk|sk)_(live|test)_[A-Za-z0-9]{8,200}$/.test(x), 'stripe_key: a Stripe key, rk_… or sk_…'),
      ...opt('coin', (x) => isObj(x) && typeof x.chain === 'string' && /^[a-z0-9-]{2,20}$/.test(x.chain) && typeof x.addr === 'string' && /^[A-Za-z0-9:]{20,120}$/.test(x.addr), 'coin: { chain, addr }'),
      ...opt('bank', (x) => isObj(x) && typeof x.iban === 'string' && /^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(x.iban.replace(/\s/g, '')) && (x.bic === undefined || /^[A-Z0-9]{8}([A-Z0-9]{3})?$/.test(x.bic)), 'bank: { iban, bic? }'),
    };
    lockedMarket((m) => { m.setup = s; });
    if (catalog() !== null) writeCatalog((c) => { c.seller = seller; c.hours = hours; c.lang = lang; });
    return settings();
  }
  /** The setup as a page shows it: keys never (stripe_key: whether one is kept). */
  function settings() {
    const m = market();
    if (!m.setup) return null;
    const { stripe_key: k, ...s } = m.setup;
    return { ...s, stripe_key: k ? true : false };
  }
  function catalog() {
    const c = readJson(paths.catalog);
    if (c === null) return null;
    return { catalog: c, statement: market().statement };
  }
  const sellerOf = (x) => C.checkSeller({ name: x.name, country: x.country, currency: x.currency, ...(x.vat_id !== undefined && { vat_id: x.vat_id }) });
  // Every change: rev one more, iat now, checked whole, written, signed (the statement over its JCS hash).
  function writeCatalog(fn) {
    const m = market();
    if (!m.setup) fail('market_setup', 'set up the market first (market setup: name, country, currency)');
    const who = me(), t = now();
    const was = readJson(paths.catalog);
    const c = was ?? { v: C.CATALOG_V, did: who.original, rev: 0, iat: t, lang: m.setup.lang, ask: m.ask, kem: b64u(kemKeys(m).publicKey), seller: sellerOf(m.setup), hours: m.setup.hours, entries: [] };
    const r = fn(c);
    c.rev += 1; c.iat = t; c.did = who.original; c.ask = m.ask; c.kem = b64u(kemKeys(m).publicKey);
    C.checkCatalog(c);
    writeJson(paths.catalog, c);
    const statement = signStatement(who.id, C.statementText(c), t);
    lockedMarket((x) => { x.statement = statement; });
    pruneAssets(c);
    return r;
  }
  // A cleaned statement is redone when the file changed under it (edited by hand): never served stale.
  function served() {
    const c = readJson(paths.catalog);
    if (c === null) return null;
    let st = market().statement, s = st && checkStatement(st, now());
    if (!s?.valid || s.text !== C.statementText(c)) {
      C.checkCatalog(c);
      st = signStatement(me().id, C.statementText(c), now());
      lockedMarket((x) => { x.statement = st; });
    }
    return { catalog: c, statement: st };
  }
  const newId = (c) => { for (;;) { const id = hex(randomBytes(3)).replace(/^[0-9]/, 'e'); if (!c.entries.some((e) => e.id === id)) return id; } };
  function addEntry(e) {
    return writeCatalog((c) => {
      const x = C.checkEntry({ ...e, id: e.id ?? newId(c) });
      if (c.entries.some((y) => y.id === x.id)) fail('market_entry', `an entry ${x.id} exists already`);
      missingAssets(x);
      c.entries.push(x);
      return { entry: x, rev: c.rev + 1 };
    });
  }
  // patch: the fields to change; null removes an optional one.
  function updateEntry(id, patch) {
    return writeCatalog((c) => {
      const i = c.entries.findIndex((y) => y.id === id);
      if (i < 0) fail('market_entry_unknown', `no entry ${id}`);
      if (!isObj(patch) || 'id' in patch) fail('market_entry', 'a change is an object of fields, never id');
      const x = { ...c.entries[i], ...patch };
      for (const [k, v] of Object.entries(patch)) if (v === null) delete x[k];
      c.entries[i] = C.checkEntry(x);
      missingAssets(c.entries[i]);
      return { entry: c.entries[i], rev: c.rev + 1 };
    });
  }
  function removeEntry(id) {
    return writeCatalog((c) => {
      const i = c.entries.findIndex((y) => y.id === id);
      if (i < 0) fail('market_entry_unknown', `no entry ${id}`);
      c.entries.splice(i, 1);
      return { removed: id, rev: c.rev + 1 };
    });
  }
  function setCatalog({ hours, lang, seller } = {}) {
    return writeCatalog((c) => {
      if (hours !== undefined) c.hours = C.checkHours(hours);
      if (lang !== undefined) { if (typeof lang !== 'string' || !C.LANG.test(lang)) fail('market_catalog', 'lang: a language tag (BCP 47, e.g. de)'); c.lang = lang; }
      if (seller !== undefined) c.seller = C.checkSeller(seller);
    });
  }

  // ---- assets, by SHA-256, beside the catalog

  const assetPath = (sha) => P.join(paths.assets, sha);
  function missingAssets(e) {
    const m = market();
    for (const a of C.assetsOf(e)) if (!m.assets[a.sha256] || F.read(assetPath(a.sha256)) === null) fail('market_asset', `asset ${a.sha256.slice(0, 12)}… is not here: add it first (POST /api/market/assets, --gallery)`);
    const d = e.digital;
    if (d && (m.assets[d.sha256]?.digital !== true || m.assets[d.sha256].size !== d.size || F.read(assetPath(d.sha256)) === null)) fail('market_asset', `digital file ${d.sha256.slice(0, 12)}… is not here: add it first (POST /api/market/assets with digital: true, --digital)`);
  }
  // A digital file (digital: true): any media type, kept apart (≤ 64 MB a catalog), never served by the ask.
  function putDigital(bytes, type) {
    if (typeof type !== 'string' || !C.MEDIA_TYPE.test(type)) fail('market_asset', 'type: a media type, like application/pdf');
    if (bytes.length > C.DIGITAL_MAX) fail('market_asset', `at most ${C.DIGITAL_MAX / 1024 / 1024} MB for a digital file`);
    const sha = hex(sha256(bytes));
    return lockedMarket((m) => {
      const total = Object.entries(m.assets).filter(([k, a]) => k !== sha && a.digital === true).reduce((n, [, a]) => n + a.size, 0);
      if (total + bytes.length > C.DIGITAL_MAX) fail('market_asset', `a catalog keeps at most ${C.DIGITAL_MAX / 1024 / 1024} MB of digital files: remove some first`);
      F.folder(paths.assets);
      F.write(assetPath(sha), bytes);
      m.assets[sha] = { type, size: bytes.length, at: now(), digital: true };
      return { sha256: sha, size: bytes.length, type };
    });
  }
  function putAsset(bytes, type, { digital = false } = {}) {
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) fail('market_asset', 'no bytes');
    if (digital) return putDigital(bytes, type);
    if (!C.ASSET_TYPES.has(type)) fail('market_asset', `type: one of ${[...C.ASSET_TYPES].join(', ')}`);
    const isImage = type.startsWith('image/');
    if (isImage && type !== 'image/png' && imageType(bytes) !== type) fail('market_asset', `not a ${type} file`);
    if (bytes.length > (isImage ? C.GALLERY_MAX : C.MEDIA_MAX)) fail('market_asset', `at most ${(isImage ? C.GALLERY_MAX : C.MEDIA_MAX) / 1024} KB for ${isImage ? 'a picture' : 'a clip'}`);
    const sha = hex(sha256(bytes));
    return lockedMarket((m) => {
      const total = Object.entries(m.assets).filter(([k, a]) => k !== sha && a.digital !== true).reduce((n, [, a]) => n + a.size, 0);
      if (total + bytes.length > C.ASSETS_MAX) fail('market_asset', `a catalog keeps at most ${C.ASSETS_MAX / 1024 / 1024} MB of pictures and clips: remove some first`);
      F.folder(paths.assets);
      F.write(assetPath(sha), bytes);
      m.assets[sha] = { type, size: bytes.length, at: now() };
      return { sha256: sha, size: bytes.length, type };
    });
  }
  const asset = (sha) => (/^[0-9a-f]{64}$/.test(String(sha)) ? F.read(assetPath(sha)) ?? F.read(P.join(paths.cache, sha)) : null);
  // Assets and digital files no entry names, a day after they came (an upload waits that long for its entry).
  function pruneAssets(c) {
    const used = new Set(c.entries.flatMap((e) => C.keptOf(e).map((a) => a.sha256)));
    lockedMarket((m) => { for (const [k, a] of Object.entries(m.assets)) if (!used.has(k) && a.at < now() - DAY) { F.remove(assetPath(k)); delete m.assets[k]; } });
  }

  // ---- pointers at the relay

  // The rows a catalog wants, per kind: each entry's code, its class and its family (U.rowCodes: at most 3 an entry, shared
  // between entries alike), never its segment, so a word search that names the class or family finds it.
  function rowsWanted(c) {
    const w = new Map();
    for (const e of c.entries) for (const code of U.rowCodes(e.cat)) w.set(`${code} ${e.kind}`, { code, kind: e.kind, cat: U.catOf(code) });
    return w;
  }
  async function relay(method, path, body, retried = false) {
    const r = await carrier.relayHttp(method, path, body);
    // A new identity lists after a login with proof of work (relay/listings.mjs): one session, then once more.
    if (!retried && r.body?.check === 'pow') { await carrier.sync(); return relay(method, path, body, true); }
    return r;
  }
  async function publish({ notice } = {}) {
    const m = market();
    if (m.notice_at === null && notice !== true) fail('market_notice', `read the notice first (market publish --yes, POST /api/market/notice/ack): ${NOTICE_TEXT}`);
    if (notice === true) ackNotice();
    const c = served()?.catalog ?? fail('market_empty', 'no catalog yet: add an offer or a want first');
    if (c.entries.length === 0) fail('market_empty', 'the catalog has no entries: add an offer or a want first');
    const want = rowsWanted(c), t = now(), posted = {}, refused = [];
    for (const [k, x] of want) {
      const r = await relay('POST', '/listings', { v: LISTING_V, cat: x.cat, kind: x.kind, ask: m.ask, hours: c.hours, exp: t + LISTING_S - 60 });
      if (r.status === 200 && r.body?.ok === true) { posted[k] = { ...x, exp: r.body.exp, at: t }; continue; }
      const why = { code: x.code, kind: x.kind, check: r.body?.check ?? `http_${r.status}`, detail: String(r.body?.detail ?? r.body?.error ?? '').slice(0, 200) };
      refused.push(why);
      if (r.status === 429 || why.check === 'listing_cap') break;
    }
    for (const [k, x] of Object.entries(m.rows)) {
      if (want.has(k)) continue;
      const r = await relay('DELETE', '/listings', { cat: x.cat, kind: x.kind });
      if (!(r.status === 200 && r.body?.ok === true)) posted[k] = x;   // kept: deleted at the next round
    }
    lockedMarket((x) => { x.published = true; x.rows = { ...Object.fromEntries(Object.entries(x.rows).filter(([k]) => want.has(k) && !posted[k])), ...posted }; x.renew_error = refused.length ? refused : undefined; });
    carrier.laneRefresh?.();
    return { published: true, ask: m.ask, rows: Object.values(market().rows).map(rowOut), refused };
  }
  const rowOut = (x) => ({ code: x.code, kind: x.kind, exp: x.exp, at: x.at });
  async function unpublish() {
    const r = await relay('DELETE', '/listings', { all: true });
    if (!(r.status === 200 && r.body?.ok === true)) fail(r.body?.check ?? 'connect', `the relay did not remove the listings (${r.body?.detail ?? r.status})`);
    lockedMarket((m) => { m.published = false; m.rows = {}; });
    carrier.laneRefresh?.();
    return { published: false, removed: r.body.removed };
  }

  // ---- each round of a started carrier (and at attach): renewals, lapses, entry lines due

  async function round() {
    const t = now();
    // Requests lapse after 7 days; a sent one says "no answer" then, or "paired" once the seller is a contact.
    const contacts = (() => { try { return carrier.contacts().contacts; } catch { return []; } })();
    const paired = (did) => contacts.some((c) => !c.revoked && (c.did === did || c.chain?.[0] === did));
    const due = lockedMarket((m) => {
      for (const [id, r] of Object.entries(m.requests)) if (r.exp <= t && r.state === 'pending') delete m.requests[id];
      for (const r of Object.values(m.sent)) {
        if (r.state === 'sent' && paired(r.seller)) r.state = 'paired';
        else if (r.state === 'sent' && r.exp <= t) r.state = 'no_answer';
      }
      for (const [id, r] of Object.entries(m.sent)) if (r.at < t - 30 * DAY) delete m.sent[id];
      for (const [k, x] of Object.entries(m.cache)) if (x.at < t - CACHE_S) delete m.cache[k];
      return Object.values(m.requests).filter((r) => r.state === 'accepted' && r.line_due && paired(r.did));
    });
    for (const r of due) await sendLine(r).catch(() => {});
    const m = market(), c = readJson(paths.catalog);
    if (!m.published || !c) return { renewed: false };
    const want = rowsWanted(c), stale = [...want.keys()].some((k) => !m.rows[k] || m.rows[k].at <= t - RENEW_S) || Object.keys(m.rows).some((k) => !want.has(k));
    if (!stale) return { renewed: false };
    try { const r = await publish({ notice: true }); emit({ type: 'market_renewed', rows: r.rows.length, refused: r.refused.length }); return { renewed: true, ...r }; } catch (e) { emit({ type: 'market_error', check: e.check ?? 'market', detail: e.message }); return { renewed: false, error: e.message }; }
  }

  // ---- the seller's side of the lane

  const brake = new Map();   // original DID | '' → { w, n }
  function braked(did) {
    const w = Math.floor(now() / BRAKE.window);
    for (const [k, n] of [[did, BRAKE.per], ['', BRAKE.all]]) {
      const x = brake.get(k);
      if (x?.w === w && x.n >= n) return true;
    }
    for (const k of [did, '']) { const x = brake.get(k); brake.set(k, x?.w === w ? { w, n: x.n + 1 } : { w, n: 1 }); }
    if (brake.size > 10000) brake.clear();
    return false;
  }
  const dropped = (check) => emit({ type: 'market_dropped', check });
  /** An ask on this agent's ask topic (the carrier's lane): checked, braked, answered. → a promise (never rejects). */
  function onAsk(topic, bytes) {
    return (async () => {
      const m = market();
      if (topic !== m.ask) return dropped('market_topic');
      if (bytes.length > ASK_BYTES) return dropped('market_size');
      let o;
      try { o = parseBytes(bytes); } catch { return dropped('market_ask'); }
      if (extra?.takes(o?.v)) return extra.onAsk(o, topic);
      if (!m.published) return dropped('market_topic');
      const t = now();
      if (o?.v === ASK_V) {
        let a;
        try { a = checkSigned(o, ASK_V, 'catalog-ask', ['v', 'typ', 'did', 'iat', 'to', 'kem_pk', 'reply', 'bundle', 'sig'], t, ['want']); } catch (e) { return dropped(e.check); }
        if (m.blocked.includes(a.original)) return dropped('market_blocked');
        if (braked(a.original)) return dropped('market_brake');
        const pk = unb64u(o.kem_pk);
        if (o.to !== topic || !pk || pk.length !== XWING_PUB || typeof o.reply !== 'string' || !TOPIC.test(o.reply)) return dropped('market_ask');
        if (o.want !== undefined && (!Array.isArray(o.want) || o.want.length === 0 || o.want.length > WANT_MAX || !o.want.every((x) => typeof x === 'string' && /^[0-9a-f]{64}$/.test(x)))) return dropped('market_ask');
        const s = served();
        if (!s) return dropped('market_empty');
        let content;
        if (o.want) {
          const named = new Map(s.catalog.entries.flatMap((e) => C.assetsOf(e)).map((x) => [x.sha256, x]));
          // m.assets: a digital file is never served, whatever names it.
          content = { v: ANSWER_V, assets: o.want.filter((h) => named.has(h) && m.assets[h]?.digital !== true).map((h) => ({ h, b: F.read(assetPath(h)) })).filter((x) => x.b !== null).map((x) => ({ sha256: x.h, type: named.get(x.h).type, data: b64(x.b) })) };
        } else content = { v: ANSWER_V, catalog: s.catalog, statement: s.statement };
        const r = await carrier.laneSend(o.reply, sealAnswer(content, pk, o.reply));
        emit({ type: 'market_ask', did: a.original, want: o.want?.length ?? 0, ...(r && { refused: r.code }) });
        return;
      }
      if (o?.v === REQUEST_V) {
        let a;
        try { a = checkSigned(o, REQUEST_V, 'contact-request', ['v', 'typ', 'did', 'iat', 'to', 'listing', 'entry', 'gross', 'invite', 'bundle', 'sig'], t, ['settle']); } catch (e) { return dropped(e.check); }
        if (m.blocked.includes(a.original)) return dropped('market_blocked');
        if (braked(a.original)) return dropped('market_brake');
        const c = readJson(paths.catalog), e = c?.entries.find((x) => x.id === o.entry);
        if (o.to !== topic || o.listing !== topic || !e || typeof o.gross !== 'string' || !C.CENTS.test(o.gross)) return dropped('market_request');
        if (o.settle !== undefined && !(typeof o.settle === 'string' && (e.settle ?? ['prepay']).includes(o.settle))) return dropped('market_request');
        let code;
        try { code = parseInvite(openInvite(o.invite, kemKeys(m).secretKey, topic), t); } catch (x) { return dropped(x.check ?? 'market_invite'); }
        // The code is the requester's own: it pairs with the identity that signed the request.
        if (code.did !== a.did) return dropped('market_invite');
        const id = hex(sha256(utf8ToBytes(code.text))).slice(0, 16);
        const fresh = lockedMarket((x) => {
          if (x.requests[id]) return false;
          x.requests[id] = { id, did: a.original, current: a.did, words: didWords(a.original), entry: e.id, title: e.title, kind: e.kind, gross: o.gross, currency: c.seller.currency,
            ...(o.settle !== undefined && { settle: o.settle }), code: code.text, at: t, exp: Math.min(code.exp, t + REQUEST_S), reply: requestReply(code.secret), state: 'pending' };
          return true;
        });
        if (fresh) emit({ type: 'market_request', id, did: a.original });
        return;
      }
      dropped('market_ask');
    })().catch((e) => emit({ type: 'market_error', check: e.check ?? 'market', detail: e.message }));
  }
  function attach() {
    carrier.setLane({
      topics: () => { try { const m = market(); return m.published || extra?.live() ? [m.ask] : []; } catch { return []; } },
      onMessage: (t, b) => { void onAsk(t, b); },
      // Never awaited inside the carrier's work queue: a renewal may need a session round of its own.
      onRound: () => { void round().catch(() => {}); void extra?.onRound()?.catch?.(() => {}); },
    });
  }

  // ---- the asker's side

  async function ask(list, { ms = SEARCH_MS } = {}) {
    // One X-Wing key pair per batch: every answer in it is sealed to it.
    const k = xwing.keygen(randomBytes(32)), who = me(), t = now();
    const asks = list.map((x) => {
      const reply = newTopic(), body = { v: ASK_V, typ: 'catalog-ask', did: who.did, iat: t, to: x.ask, kem_pk: b64u(k.publicKey), reply, ...(x.want && { want: x.want }) };
      const bytes = utf8ToBytes(canonicalize(signed(who.id, body)));
      if (bytes.length > ASK_BYTES) fail('market_size', `an ask of ${bytes.length} bytes, at most ${ASK_BYTES}: this identity's chain is too long`);
      return { topic: x.ask, reply, bytes, want: x.want };
    });
    const parts = new Map(asks.map((a) => [a.reply, new Map()])), got = new Map();
    const take = (res) => { for (const a of asks) { const r = res.get(a.reply); const fr = r.frames.splice(0); for (const x of openFrames(fr, a.reply, { secretKey: k.secretKey }, parts.get(a.reply))) got.set(a.reply, x); } };
    const res = await carrier.laneAsk(asks.map(({ topic, reply, bytes }) => ({ topic, reply, bytes })), { ms, done: (r) => { take(r); return asks.every((a) => got.has(a.reply) || r.get(a.reply).refused); } });
    take(res);
    k.secretKey.fill(0);
    return asks.map((a) => ({ ask: a.topic, want: a.want, answer: got.get(a.reply) ?? null, refused: res.get(a.reply)?.refused ?? null }));
  }
  /** The catalogs behind these ask topics: cached (an hour) or asked, verified. → Map ask → { catalog, statement, words } | { error }. */
  async function catalogs(topics, { ms = SEARCH_MS, fresh = false } = {}) {
    const out = new Map(), t = now(), m = market(), todo = [];
    for (const a of topics) {
      const x = m.cache[a];
      if (!fresh && x && x.at > t - CACHE_S) out.set(a, { catalog: x.catalog, statement: x.statement, words: didWords(x.catalog.did), cached: true });
      else todo.push(a);
    }
    const now0 = todo.slice(0, ASKS_PER_SEARCH);
    for (const a of todo.slice(ASKS_PER_SEARCH)) out.set(a, { error: 'market_later', detail: `more than ${ASKS_PER_SEARCH} sellers to ask at once: search again in a while` });
    if (now0.length === 0) return out;
    const keep = {};
    for (const r of await ask(now0.map((a) => ({ ask: a })), { ms })) {
      if (r.refused) { out.set(r.ask, { error: r.refused.code, detail: r.refused.detail }); continue; }
      if (!r.answer) { out.set(r.ask, { error: 'market_no_answer', detail: 'no answer in time' }); continue; }
      try { const v = checkAnswer(r.answer, r.ask, now()); out.set(r.ask, v); keep[r.ask] = { catalog: v.catalog, statement: v.statement, at: now() }; } catch (e) { out.set(r.ask, { error: e.check ?? 'market_catalog', detail: e.message }); }
    }
    if (Object.keys(keep).length) lockedMarket((x) => { Object.assign(x.cache, keep); });
    return out;
  }
  /** One seller's catalog (verified), or its assets by hash (checked against the catalog, saved in the cache). */
  async function fetch(askTopic, { want, ms = SEARCH_MS } = {}) {
    if (typeof askTopic !== 'string' || !TOPIC.test(askTopic)) fail('market_listing', 'a listing is its ask topic: k/ and 32 hex');
    if (!want) {
      const r = (await catalogs([askTopic], { ms, fresh: true })).get(askTopic);
      if (r.error) fail(r.error, r.detail);
      return r;
    }
    const cached = market().cache[askTopic]?.catalog ?? (await fetch(askTopic, { ms })).catalog;
    const named = new Map(cached.entries.flatMap((e) => C.assetsOf(e)).map((x) => [x.sha256, x]));
    for (const h of want) if (!named.has(h)) fail('market_asset', `${String(h).slice(0, 12)}…: not an asset of this catalog`);
    const have = want.filter((h) => F.read(P.join(paths.cache, h)) !== null), need = want.filter((h) => !have.includes(h));
    const got = [];
    if (need.length) {
      const [r] = await ask([{ ask: askTopic, want: need }], { ms });
      if (r.refused) fail(r.refused.code, r.refused.detail);
      for (const x of r.answer?.assets ?? []) {
        const n = named.get(x?.sha256), b = typeof x?.data === 'string' && x.data.length <= Math.ceil(C.MEDIA_MAX / 3) * 4 + 4 ? (() => { try { return unb64(x.data); } catch { return null; } })() : null;
        // Untrusted bytes: size-capped before anything reads them, hash-checked, never decoded here.
        if (!n || !b || b.length !== n.size || hex(sha256(b)) !== x.sha256) continue;
        F.folder(paths.cache);
        F.write(P.join(paths.cache, x.sha256), b);
        got.push(x.sha256);
      }
    }
    return { assets: want.filter((h) => have.includes(h) || got.includes(h)).map((h) => ({ sha256: h, type: named.get(h).type, size: named.get(h).size })), missing: want.filter((h) => !have.includes(h) && !got.includes(h)) };
  }
  /**
   * Search (design/market.md §3): words → codes offline (unspsc.mjs, at most 8, the most specific first), or one code;
   * GET /listings for each (a segment for itself and its labelled families: no narrower entry posts a segment row); one ask
   * per live publisher; verified catalogs; their entries of that kind under those codes, those whose text (any language)
   * holds every word first (match "text"), then the rest in the categories (match "category").
   */
  async function search({ q = '', cat, kind = 'offer', ms = SEARCH_MS } = {}) {
    if (!C.KINDS.includes(kind)) fail('market_search', 'kind: offer or want');
    const codes = cat ? [U.checkCode(cat)] : U.search(q).map((x) => x.code);
    if (codes.length === 0) fail('market_cat', `no category for ${JSON.stringify(String(q).slice(0, 60))}: name one (--cat <8 digits>, market taxonomy)`);
    const own = market().ask, live = new Map(), failed = [];
    for (const code of U.lookupCodes(codes)) {
      const r = await carrier.relayHttp('GET', `/listings/${U.catOf(code)}`);
      if (r.status !== 200 || r.body?.ok !== true || !Array.isArray(r.body.listings)) { failed.push({ code, check: r.body?.check ?? `http_${r.status}`, detail: String(r.body?.detail ?? '').slice(0, 200) }); continue; }
      for (const l of r.body.listings) if (l?.kind === kind && typeof l.ask === 'string' && TOPIC.test(l.ask) && l.ask !== own && !live.has(l.ask)) live.set(l.ask, l.since);
    }
    const got = await catalogs([...live.keys()], { ms });
    const words = U.wordsOf(String(q).replace(/(?:unspsc:)?\b\d{8}\b/gi, ' ')), under = (cat) => { try { return U.chainOf(cat).some((c) => codes.includes(c)); } catch { return false; } };
    const results = [];
    for (const [a, r] of got) {
      if (r.error) { failed.push({ ask: a, check: r.error, detail: r.detail }); continue; }
      for (const e of r.catalog.entries) {
        if (e.kind !== kind || !under(e.cat)) continue;
        const texts = [e.title, e.text ?? '', ...Object.values(e.i18n ?? {}).flatMap((x) => [x.title ?? '', x.text ?? ''])].map(fold).join('\n');
        const match = words.length > 0 && words.every((w) => texts.includes(w)) ? 'text' : 'category';
        results.push({ ask: a, did: r.catalog.did, words: r.words, seller: r.catalog.seller, lang: r.catalog.lang, langs: [...new Set([r.catalog.lang, ...Object.keys(e.i18n ?? {})])], rev: r.catalog.rev,
          since: live.get(a) ?? null, online: true, match, entry: e });
      }
    }
    results.sort((x, y) => (x.match === y.match ? 0 : x.match === 'text' ? -1 : 1));
    return { codes, asked: got.size, results, failed };
  }

  // ---- the contact request (design/market.md §2, changed: the requester's own long code travels sealed in it)

  async function request({ listing, entry, gross, settle, wait = 0 } = {}) {
    const m = market();
    let c = null, a = listing;
    if (typeof listing === 'string' && listing.startsWith('did:sigelo:')) {
      const hit = Object.entries(m.cache).find(([, x]) => x.catalog.did === listing);
      if (!hit) fail('market_listing', `no catalog of ${listing} here: search first, or name its listing (k/…)`);
      [a, { catalog: c }] = hit;
    } else c = m.cache[listing]?.catalog ?? (await fetch(listing)).catalog;
    const e = c.entries.find((x) => x.id === entry) ?? fail('market_entry_unknown', `no entry ${JSON.stringify(entry)} in that catalog`);
    const g = gross === undefined ? e.gross ?? e.gross_max ?? fail('market_price', 'gross: the price this request names') : String(gross);
    if (!C.CENTS.test(g)) fail('market_price', 'gross: cents as a string of digits');
    if (settle !== undefined && !(e.settle ?? ['prepay']).includes(settle)) fail('market_settle', `settle: one of ${(e.settle ?? ['prepay']).join(', ')}`);
    const pk = unb64u(c.kem);
    // The requester's own one-time long code, never parked: the seller's accept pairs through it whenever it comes.
    const inv = await carrier.invite({ name: c.seller.name, ttl: REQUEST_S });
    try {
      try { carrier.presetTier(c.did, 'friend'); } catch {}
      const code = parseInvite(inv.code, now()), reply = requestReply(code.secret), who = me();
      const body = { v: REQUEST_V, typ: 'contact-request', did: who.did, iat: now(), to: a, listing: a, entry: e.id, gross: g, ...(settle !== undefined && { settle }), invite: sealInvite(inv.code, pk, a) };
      const bytes = utf8ToBytes(canonicalize(signed(who.id, body)));
      if (bytes.length > ASK_BYTES) fail('market_size', `a request of ${bytes.length} bytes, at most ${ASK_BYTES}: this identity's chain is too long`);
      let refused = false;
      const res = await carrier.laneAsk([{ topic: a, reply, bytes }], { ms: Math.max(1000, wait * 1000), keep: true, done: () => refused });
      const r = res.get(reply);
      for (const x of openFrames(r.frames, reply, { secret: code.secret })) if (x?.refused === true) refused = true;
      if (r.refused) fail(r.refused.code, `the relay did not pass the request on (${r.refused.detail})`);
      // A started carrier keeps listening while the relay holds the reply topic (60 s): a quick Decline is seen.
      const listen = carrier.laneListen(reply, (b) => { for (const x of openFrames([b], reply, { secret: code.secret })) if (x?.refused === true) { refused = true; markSent(code, 'refused'); } });
      setTimeout(() => listen.stop(), REFUSE_S * 1000).unref?.();
      const rec = { id: hex(sha256(utf8ToBytes(inv.code))).slice(0, 16), listing: a, seller: c.did, name: c.seller.name, words: didWords(c.did), entry: e.id, title: e.title, gross: g, currency: c.seller.currency,
        ...(settle !== undefined && { settle }), at: now(), exp: inv.exp, state: refused ? 'refused' : 'sent' };
      lockedMarket((x) => { x.sent[rec.id] = rec; });
      return rec;
    } catch (err) {
      try { await carrier.cancelInvite(inv.code); } catch {}
      throw err;
    }
  }
  function markSent(code, state) {
    const id = hex(sha256(utf8ToBytes(code.text))).slice(0, 16);
    try { lockedMarket((x) => { if (x.sent[id]) x.sent[id].state = state; }); } catch {}
    emit({ type: 'market_refused', id });
  }
  const requestOut = ({ code: _c, reply: _r, ...r }) => r;
  const requests = () => Object.values(market().requests).sort((x, y) => y.at - x.at).map(requestOut);
  const sent = () => Object.values(market().sent).sort((x, y) => y.at - x.at);
  async function sendLine(r) {
    const text = `Contact request: ${r.title} · ${C.money(r.gross, r.currency)}${r.settle ? ` · ${r.settle}` : ''}`;
    await carrier.send(r.did, text);
    lockedMarket((x) => { if (x.requests[r.id]) x.requests[r.id].line_due = false; });
  }
  /** The seller's answer: accept pairs at tier friend through the requester's code; decline says so only within 60 s; block drops that DID. */
  async function answer(id, what) {
    const r = market().requests[id] ?? fail('market_request_unknown', `no request ${JSON.stringify(id)}`);
    if (what === 'accept') {
      if (r.state !== 'pending') fail('market_request_state', `request ${id} is ${r.state}`);
      let res;
      try { res = await carrier.accept(r.code, { tier: 'friend', wait: 10 }); } catch (e) {
        if (e.check === 'code_expired') lockedMarket((x) => { delete x.requests[id]; });
        throw e;
      }
      lockedMarket((x) => { x.requests[id] = { ...x.requests[id], state: 'accepted', line_due: true, accepted_at: now() }; });
      if (res?.status === 'connected') await sendLine(market().requests[id]).catch(() => {});
      return { id, state: 'accepted', pairing: res?.status ?? null, did: r.did };
    }
    if (what === 'decline') {
      let told = false;
      if (now() - r.at <= REFUSE_S) {
        const code = parseInvite(r.code, now());
        try { told = (await carrier.laneSend(r.reply, sealRefused(code.secret, r.reply))) === null; } catch {}
      }
      lockedMarket((x) => { delete x.requests[id]; });
      return { id, state: 'declined', told };
    }
    if (what === 'block') {
      lockedMarket((x) => { if (!x.blocked.includes(r.did)) x.blocked.push(r.did); for (const [k, y] of Object.entries(x.requests)) if (y.did === r.did) delete x.requests[k]; });
      return { id, state: 'blocked', did: r.did };
    }
    return fail('market_answer', 'answer: accept, decline or block');
  }
  const notice = () => { const at = market().notice_at; return { text: NOTICE_TEXT, acked: at !== null, at }; };
  const ackNotice = () => lockedMarket((m) => { m.notice_at ??= now(); return { acked: true, at: m.notice_at }; });
  /** What the page shows of the seller's side. */
  function status() {
    const m = market(), held = carrier.laneHeld?.()[m.ask] ?? false;
    return { ask: m.ask, published: m.published, held, rows: Object.values(m.rows).map(rowOut), refused: m.renew_error ?? [], blocked: m.blocked.length, notice: m.notice_at !== null };
  }
  const block = (did) => lockedMarket((m) => { if (!m.blocked.includes(did)) m.blocked.push(did); return { blocked: did }; });

  return { paths, setup, settings, catalog, served, setCatalog, addEntry, updateEntry, removeEntry, putAsset, asset, publish, unpublish, round, onAsk, attach,
    catalogs, fetch, search, request, requests, sent, answer, notice, ackNotice, status, block, market, extend: (x) => { extra = x; } };
}
