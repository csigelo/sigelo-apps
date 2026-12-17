// SPDX-License-Identifier: AGPL-3.0-only
// The profile and its storyline (design/profile.md P1; apps/agent/PROFILE.md): what one identity shows, held on its own device
// and served from it over the market's ask lane (market.mjs, relay/listings.mjs). Nothing here is stored by the relay but one
// pointer row; nothing is fetched from a link.
//
//   const p = makeProfile({ carrier, market, base?, clock?, onEvent? })   market: makeMarket's (its ask topic, lane and blocks)
//   p.profile(), p.save(fields), p.stories(), p.post(story), p.remove(id)   the operator's own, signed and published at once
//   p.avatarOf(bytes), p.putAsset(bytes, type), p.photoOf(full, preview), p.asset(sha256) → bytes | null
//   await p.publish(), await p.round()      the pointer row posted, renewed daily, deleted; marks; the daily re-ask
//   await p.view(did, { part, page, fresh }), await p.fetch(did, want)    another identity's, asked and verified, kept
//   p.keep(did), p.forget(did), p.kept(), p.takeMark(message), p.ring(did), p.lane (market.extend's)
//
// Files beside the identity: <base>.profile.json (the profile, design/profile.md §2), <base>.story.json (the story entries
// with their statements, newest first), <base>.profile/ (cover, photos and clips by SHA-256, ≤ 32 MB), <base>.profile-state.json
// (0600: the pointer row, who reads marks, marks received, profiles kept and the copies asked), <base>.profile-cache/ (their
// files fetched by hash).
//
// Wire (the relay sees opaque bytes on the market's ask topic, k/<32 hex>):
//   pointer    POST /listings { v: "sigelo-listing/0", cat: hex SHA-256("sigelo-profile/0" ‖ original DID), kind: "profile",
//              ask, hours: null, exp } (relay/listings.mjs), while a part is not private
//   ask        JCS { v: "sigelo-profile-ask/0", typ: "profile-ask", did, iat, to, part, page?, since?, want?, kem_pk, reply,
//              bundle, sig } ≤ 4 KB, checked as a catalog ask (market.mjs checkSigned), braked alike
//   answer     the catalog answer's frames (market.mjs sealAnswer) to kem_pk, one JCS { v: "sigelo-profile-answer/0", part, … }:
//              profile { profile: view | null, statement | null }; story { entries: [{ entry, statement }], total };
//              haves | wants { body: { v: "sigelo-profile-part/0", did, part, iat, ask, lang, seller, entries } | null,
//              statement | null }; want { assets: [{ sha256, type, data }] }. A part the asker may not see is answered as
//              absent: the same plaintext as "has none" (design/profile.md §3).
//   mark       a contact message labelled "sigelo-profile-mark/0", content { rev, story_rev }: no chat line, no notification.
// The profile served is a view of the own file without `visibility`, its story count that of the entries the asker may see;
// each view, story entry and part is signed as a sigelo-statement/0 (statement.mjs) over "<v> sha256:" + hex SHA-256 of its JCS.
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, randomBytes, utf8ToBytes } from '@noble/hashes/utils.js';
import { ml_kem768_x25519 as xwing } from '@noble/post-quantum/hybrid.js';
import { canonicalize, parseBytes, verify } from 'sigelo';
import { MsgError } from './kdf.mjs';
import { checkPhoto, imageType } from './photo.mjs';
import { didWords } from './short.mjs';
import { chainOnly, checkStatement, signStatement } from './statement.mjs';
import * as C from './catalog.mjs';
import { LISTING_V, b64u, checkSigned, coverOf, openFrames, sealAnswer, signed, unb64u } from './market.mjs';

export const PROFILE_V = 'sigelo-profile/0', STORY_V = 'sigelo-story/0', ASK_V = 'sigelo-profile-ask/0', ANSWER_V = 'sigelo-profile-answer/0', PART_V = 'sigelo-profile-part/0';
export const MARK_LABEL = 'sigelo-profile-mark/0', STATE_V = 'sigelo-profile-state/0';
export const PARTS = ['profile', 'story', 'haves', 'wants'], VIS = ['public', 'contacts', 'private'];
export const DEFAULT_VIS = Object.freeze({ profile: 'contacts', story: 'contacts', haves: 'contacts', wants: 'contacts' });
export const PROFILE_MAX = 64 * 1024, NAME_MAX = 40, ABOUT_MAX = 500, AVATAR_MAX = 24 * 1024, COVER_MAX = 256 * 1024, LINKS_N = 5, LINK_LABEL_MAX = 40, URL_MAX = 300;
export const TEXT_MAX = 2000, PHOTOS_N = 4, PREVIEW_MAX = 24 * 1024, PHOTO_MAX = 512 * 1024, CLIP_MAX = 2 * 1024 * 1024, CLIP_SECS = 20, STORIES_MAX = 500, PAGE = 20, FILES_MAX = 32 * 1024 * 1024;
export const IMAGE_TYPES = ['image/jpeg', 'image/webp'], CLIP_TYPES = ['video/mp4', 'video/webm', 'audio/ogg', 'audio/mpeg'];
export const DAY = 86400, ROW_S = 30 * DAY, CACHE_S = 3600, ASK_SKEW = 600, ASK_BYTES = 4096, WANT_MAX = 16, SEARCH_MS = 20000;
/** Asks answered per asking identity and in all, per 10 minutes (as the catalog's, market.mjs BRAKE). */
export const BRAKE = { per: 10, all: 120, window: 600 };
const XWING_PUB = 1216, TOPIC = /^k\/[0-9a-f]{32}$/, DID_RE = /^did:sigelo:z[1-9A-HJ-NP-Za-km-z]{40,60}$/, SHA = /^[0-9a-f]{64}$/;
const fail = (check, why) => { throw new MsgError(check, why); };
const bad = (why) => fail('profile_bad', why);
const isObj = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const int = (x, lo, hi) => Number.isSafeInteger(x) && x >= lo && x <= hi;
const hex = bytesToHex;
const b64 = (bytes) => { let t = ''; for (let i = 0; i < bytes.length; i += 0x8000) t += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(t); };
const unb64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
const b64Size = (d) => Math.floor((d.length * 3) / 4) - (d.endsWith('==') ? 2 : d.endsWith('=') ? 1 : 0);
// Control characters and bidi overrides never reach a name or a label; a text keeps its line breaks (catalog.mjs's rule).
const CTRL = /[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const LINE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/;
const rank = (v) => VIS.indexOf(v);
/** The narrower of two visibilities (public < contacts < private). */
export const narrower = (a, b) => (rank(a) >= rank(b) ? a : b);
/** The pointer's category: hex SHA-256("sigelo-profile/0" ‖ the original DID). */
export const profileCat = (did) => hex(sha256(utf8ToBytes(PROFILE_V + did)));
/** The text a statement signs for an object of version v: "<v> sha256:" + hex SHA-256 of its JCS. */
export const statementText = (v, o) => `${v} sha256:${hex(sha256(utf8ToBytes(canonicalize(o))))}`;

// ---------------------------------------------------------------- checks, no I/O

const str = (x, max, what, line = false) => {
  if (typeof x !== 'string' || [...x].length > max) bad(`${what}: at most ${max} characters`);
  if ((line ? LINE : CTRL).test(x)) bad(`${what}: no control or direction characters`);
  return x;
};
function preview(x, what) {
  let p;
  try { p = checkPhoto(x); } catch (e) { bad(`${what}: ${e.message.replace(/^photo: /, '')}`); }
  if (b64Size(p.data) > PREVIEW_MAX) bad(`${what}: a preview of at most ${PREVIEW_MAX / 1024} KB`);
  return p;
}
const fileRef = (x, max, types, what) => {
  if (!isObj(x) || Object.keys(x).sort().join() !== 'sha256,size,type') bad(`${what}: { sha256, size, type }`);
  if (typeof x.sha256 !== 'string' || !SHA.test(x.sha256)) bad(`${what}.sha256: 64 lowercase hex digits`);
  if (!int(x.size, 1, max)) bad(`${what}.size: 1 to ${max} bytes`);
  if (!types.includes(x.type)) bad(`${what}.type: one of ${types.join(', ')}`);
  return { sha256: x.sha256, size: x.size, type: x.type };
};
/** A link: { label, url }, https only, opened outside the app and never fetched. */
export function checkLink(l, what = 'link') {
  if (!isObj(l) || Object.keys(l).sort().join() !== 'label,url') bad(`${what}: { label, url }`);
  if (str(l.label, LINK_LABEL_MAX, `${what}.label`).trim() === '') bad(`${what}.label: 1 to ${LINK_LABEL_MAX} characters`);
  let u = null;
  try { u = new URL(l.url); } catch {}
  if (typeof l.url !== 'string' || l.url.length > URL_MAX || /\s/.test(l.url) || !u || u.protocol !== 'https:' || !u.hostname || u.username || u.password) bad(`${what}.url: a link like https://example.com, at most ${URL_MAX} characters`);
  return { label: l.label, url: l.url };
}
export function checkVisibility(v) {
  if (!isObj(v) || Object.keys(v).sort().join() !== [...PARTS].sort().join() || !PARTS.every((k) => VIS.includes(v[k]))) bad(`visibility: { ${PARTS.join(', ')} }, each ${VIS.join(', ')}`);
  return Object.fromEntries(PARTS.map((k) => [k, v[k]]));
}
const FIELDS = ['v', 'did', 'rev', 'iat', 'name', 'about', 'avatar', 'cover', 'links'];
function fields(p, keys) {
  if (!isObj(p) || Object.keys(p).sort().join() !== [...keys].sort().join()) bad(`a profile is { ${keys.join(', ')} }`);
  if (p.v !== PROFILE_V) bad(`v: ${PROFILE_V}`);
  if (typeof p.did !== 'string' || !DID_RE.test(p.did)) bad('did: the original DID');
  if (!int(p.rev, 0, 2 ** 32) || !int(p.iat, 0, 2 ** 40)) bad('rev, iat: whole numbers');
  str(p.name, NAME_MAX, 'name'); str(p.about, ABOUT_MAX, 'about', true);
  const o = { v: p.v, did: p.did, rev: p.rev, iat: p.iat, name: p.name, about: p.about, avatar: p.avatar === null ? null : preview(p.avatar, 'avatar'),
    cover: p.cover === null ? null : fileRef(p.cover, COVER_MAX, [...IMAGE_TYPES, 'image/png'], 'cover') };
  if (!Array.isArray(p.links) || p.links.length > LINKS_N) bad(`links: at most ${LINKS_N}`);
  o.links = p.links.map((l, i) => checkLink(l, `links[${i}]`));
  if (!isObj(p.story) || Object.keys(p.story).sort().join() !== 'count,latest' || !int(p.story.count, 0, STORIES_MAX) || !(p.story.latest === null || int(p.story.latest, 0, 2 ** 40))) bad('story: { count, latest }');
  o.story = { count: p.story.count, latest: p.story.latest };
  return o;
}
const sized = (o, max, what) => { const n = utf8ToBytes(canonicalize(o)).length; if (n > max) bad(`${what}: ${n} bytes, at most ${max}`); return o; };
/** The own profile file (design/profile.md §2), checked → it in its checked form, or throws profile_bad. */
export function checkProfile(p) {
  const o = fields(p, [...FIELDS, 'visibility', 'story']);
  o.visibility = checkVisibility(p.visibility);
  if (canonicalize(o) !== canonicalize(p)) bad('a field out of its checked form');
  return sized(o, PROFILE_MAX, 'the profile');
}
/** A profile as served (no visibility): checked → it, or throws profile_bad. */
export function checkView(p) {
  const o = fields(p, [...FIELDS, 'story']);
  if (canonicalize(o) !== canonicalize(p)) bad('a field out of its checked form');
  return sized(o, PROFILE_MAX, 'the profile');
}
/** A story entry, sigelo-story/0: checked → it, or throws profile_bad. */
export function checkStory(e) {
  const keys = ['v', 'did', 'id', 'rev', 'iat', 'text', 'photos', 'clip', 'vis'];
  if (!isObj(e) || Object.keys(e).sort().join() !== [...keys].sort().join()) bad(`a story entry is { ${keys.join(', ')} }`);
  if (e.v !== STORY_V) bad(`v: ${STORY_V}`);
  if (typeof e.did !== 'string' || !DID_RE.test(e.did)) bad('did: the original DID');
  if (typeof e.id !== 'string' || !C.ENTRY_ID.test(e.id)) bad('id: 4 to 12 lowercase letters and digits');
  if (!int(e.rev, 1, 2 ** 32) || !int(e.iat, 0, 2 ** 40)) bad('rev, iat: whole numbers');
  str(e.text, TEXT_MAX, 'text', true);
  if (!Array.isArray(e.photos) || e.photos.length > PHOTOS_N) bad(`photos: at most ${PHOTOS_N}`);
  const photos = e.photos.map((x, i) => {
    if (!isObj(x) || Object.keys(x).sort().join() !== 'preview,sha256,size') bad(`photos[${i}]: { preview, sha256, size }`);
    if (typeof x.sha256 !== 'string' || !SHA.test(x.sha256) || !int(x.size, 1, PHOTO_MAX)) bad(`photos[${i}]: sha256 and a size of 1 to ${PHOTO_MAX} bytes`);
    const p = preview(x.preview, `photos[${i}].preview`);
    if (p.sha256 !== x.sha256 || p.size !== x.size) bad(`photos[${i}].preview: names another file`);
    return { preview: p, sha256: x.sha256, size: x.size };
  });
  let clip = null;
  if (e.clip !== null) {
    if (!isObj(e.clip) || Object.keys(e.clip).sort().join() !== 'secs,sha256,size' || typeof e.clip.sha256 !== 'string' || !SHA.test(e.clip.sha256) || !int(e.clip.size, 1, CLIP_MAX) || !int(e.clip.secs, 1, CLIP_SECS)) {
      bad(`clip: null or { sha256, size (≤ ${CLIP_MAX / 1024 / 1024} MB), secs (1 to ${CLIP_SECS}) }`);
    }
    clip = { sha256: e.clip.sha256, size: e.clip.size, secs: e.clip.secs };
  }
  if (!VIS.includes(e.vis)) bad(`vis: ${VIS.join(', ')}`);
  if (e.text.trim() === '' && photos.length === 0 && clip === null) bad('an entry has a text, a photo or a clip');
  const o = { v: e.v, did: e.did, id: e.id, rev: e.rev, iat: e.iat, text: e.text, photos, clip, vis: e.vis };
  if (canonicalize(o) !== canonicalize(e)) bad('a field out of its checked form');
  return o;
}
/** Haves or wants as served: the catalog's entries of that kind with what a card needs (design/market.md §2). */
export function checkPart(b) {
  const keys = ['v', 'did', 'part', 'iat', 'ask', 'lang', 'seller', 'entries'];
  if (!isObj(b) || Object.keys(b).sort().join() !== [...keys].sort().join() || b.v !== PART_V) bad(`a part is { ${keys.join(', ')} }`);
  if (b.part !== 'haves' && b.part !== 'wants') bad('part: haves or wants');
  if (typeof b.did !== 'string' || !DID_RE.test(b.did) || !int(b.iat, 0, 2 ** 40) || typeof b.ask !== 'string' || !TOPIC.test(b.ask) || typeof b.lang !== 'string' || !C.LANG.test(b.lang)) bad('did, iat, ask, lang');
  try { C.checkSeller(b.seller); } catch (e) { bad(e.message.replace(/^market_catalog: /, '')); }
  if (!Array.isArray(b.entries) || b.entries.length > C.ENTRIES_MAX) bad(`entries: at most ${C.ENTRIES_MAX}`);
  const kind = b.part === 'haves' ? 'offer' : 'want';
  for (const e of b.entries) { try { C.checkEntry(e); } catch (x) { bad(x.message.replace(/^market_catalog: /, '')); } if (e.kind !== kind) bad(`entries: ${kind}s only`); }
  return sized(b, C.CATALOG_MAX, 'the part');
}
/** A signed object as it came: its statement checked offline, signing this object by `did` (original) → the object, or throws. */
export function checkSignedObject(o, statement, v, did, now, check) {
  const s = checkStatement(statement, now);
  if (!s.valid) bad(`its statement: ${s.message}`);
  const x = check(o);
  if (s.text !== statementText(v, x)) bad('the statement signs another object (changed after signing)');
  if (s.original !== did || x.did !== did) bad('signed by another identity than the one asked');
  return x;
}
/** An answer as it came (the asker's side), checked against the part asked and the DID → its parts, or throws profile_bad. */
export function checkAnswer(a, part, did, now) {
  if (!isObj(a) || a.v !== ANSWER_V || a.part !== part) bad('not an answer to this ask');
  if (part === 'profile') {
    if (a.profile === null) return { profile: null, statement: null };
    return { profile: checkSignedObject(a.profile, a.statement, PROFILE_V, did, now, checkView), statement: a.statement };
  }
  if (part === 'story') {
    if (!Array.isArray(a.entries) || a.entries.length > PAGE || !int(a.total, 0, STORIES_MAX)) bad('story: { entries ≤ 20, total }');
    return { entries: a.entries.map((x) => ({ entry: checkSignedObject(x?.entry, x?.statement, STORY_V, did, now, checkStory), statement: x.statement })), total: a.total };
  }
  if (a.body === null) return { body: null, statement: null };
  const b = checkSignedObject(a.body, a.statement, PART_V, did, now, checkPart);
  if (b.part !== part) bad('another part than the one asked');
  return { body: b, statement: a.statement };
}

// ---------------------------------------------------------------- one identity's profile

export function makeProfile({ carrier, market, base = carrier.statePath.replace(/(\.carrier)?\.json$/, ''), clock = carrier.clock, onEvent = () => {} }) {
  const F = carrier.platform.files, P = carrier.platform.path;
  const paths = { profile: `${base}.profile.json`, story: `${base}.story.json`, state: `${base}.profile-state.json`, assets: `${base}.profile`, cache: `${base}.profile-cache` };
  const now = () => clock();
  const emit = (e) => { try { onEvent(e); } catch {} };
  const readJson = (name) => { const b = F.read(name); if (b === null) return null; try { return parseBytes(b); } catch { return fail('profile_file', `${name} is not JSON: restore it, or remove it to start again`); } };
  const writeJson = (name, v) => F.write(name, utf8ToBytes(JSON.stringify(v)));
  const fresh = () => ({ v: STATE_V, published: false, row: null, row_error: null, row_try: 0, story_rev: 0, readers: [], marks: {}, opened: {}, kept: {}, cache: {}, ftypes: {}, assets: {}, daily: 0 });
  const locked = (fn) => carrier.platform.transact(paths.state, () => {
    const s = { ...fresh(), ...(readJson(paths.state) ?? {}) };
    const r = fn(s);
    writeJson(paths.state, s);
    return r;
  }, 'sigelo profile');
  const state = () => ({ ...fresh(), ...(readJson(paths.state) ?? {}) });
  function me() {
    const id = carrier.identity(), r = verify(chainOnly(id.bundle), now());
    return { id, did: r.did, original: r.chain[0] };
  }
  const everyone = () => { try { return carrier.contacts().contacts; } catch { return []; } };
  const contacts = () => everyone().filter((c) => !c.revoked);
  const contactOf = (did) => contacts().find((c) => c.did === did || c.chain?.[0] === did) ?? null;
  // Blocked: the market's block list (a request's Block), a contact blocked in the chat (store.mjs blocked, THREAT-MODEL §2.27:
  // never a contacts reader, no profile update sent to it), or one forgotten (revoked, never to pair again).
  const barred = () => {
    let l = [];
    try { l = market.market().blocked; } catch {}
    const set = new Set([...l, ...everyone().filter((c) => c.revoked || c.blocked === true).flatMap((c) => [c.did, ...(c.chain ?? [])])]);
    return (did) => set.has(did);
  };
  const blocked = (did) => { try { return barred()(did); } catch { return false; } };
  /** Who asks: a paired, unblocked contact, or anyone else (public). */
  const audienceOf = (did) => (contactOf(did) && !blocked(did) ? 'contacts' : 'public');
  const sees = (vis, aud) => vis === 'public' || (vis === 'contacts' && aud === 'contacts');

  // ---- the own profile and story

  const stories = () => readJson(paths.story) ?? [];
  const effective = (e, p) => narrower(e.vis, p.visibility.story);
  function summary(list, p, aud) {
    const v = list.filter((x) => aud === null || (sees(p.visibility.story, aud) && sees(effective(x.entry, p), aud)));
    return { count: v.length, latest: v.length ? Math.max(...v.map((x) => x.entry.iat)) : null };
  }
  /** The own profile, as saved, or an empty one (rev 0) before the first save. */
  function profile() {
    const p = readJson(paths.profile);
    if (p !== null) return p;
    return { v: PROFILE_V, did: me().original, rev: 0, iat: 0, name: '', about: '', avatar: null, cover: null, links: [], visibility: { ...DEFAULT_VIS }, story: summary(stories(), { visibility: DEFAULT_VIS }, null) };
  }
  function write(fn) {
    const was = profile(), p = { ...was, links: [...was.links], visibility: { ...was.visibility } };
    fn(p);
    p.rev = was.rev + 1; p.iat = now(); p.did = me().original; p.story = summary(stories(), p, null);
    checkProfile(p);
    missing([...(p.cover ? [p.cover.sha256] : [])]);
    writeJson(paths.profile, p);
    prune();
    return p;
  }
  /** fields: name, about, links, visibility, avatar (a preview or null), cover ({ sha256, size, type } or null); the rest kept. */
  function save(f) {
    if (!isObj(f)) bad('fields: an object');
    const ks = ['name', 'about', 'links', 'visibility', 'avatar', 'cover'];
    for (const k of Object.keys(f)) if (!ks.includes(k)) bad(`${k}: not a profile field (${ks.join(', ')})`);
    if (f.name !== undefined && (typeof f.name !== 'string' || [...f.name.trim()].length > NAME_MAX)) fail('profile_name', `Keep the name under ${NAME_MAX} characters`);
    if (f.about !== undefined && (typeof f.about !== 'string' || [...f.about].length > ABOUT_MAX)) fail('profile_about', `Make it shorter: at most ${ABOUT_MAX} characters`);
    if (f.links !== undefined && (!Array.isArray(f.links) || f.links.length > LINKS_N)) fail('profile_link', `At most ${LINKS_N} links`);
    for (const [i, l] of (f.links ?? []).entries()) { try { checkLink(l, `links[${i}]`); } catch { fail('profile_link', 'Enter a link like https://example.com'); } }
    if (f.visibility !== undefined) checkVisibility({ ...profile().visibility, ...f.visibility });
    return write((p) => {
      if (f.name !== undefined) p.name = f.name.trim();
      if (f.about !== undefined) p.about = f.about;
      if (f.links !== undefined) p.links = f.links.map((l) => ({ label: l.label.trim(), url: l.url.trim() }));
      if (f.visibility !== undefined) p.visibility = { ...p.visibility, ...f.visibility };
      if (f.avatar !== undefined) p.avatar = f.avatar;
      if (f.cover !== undefined) p.cover = f.cover;
    });
  }
  const newId = (list) => { for (;;) { const id = hex(randomBytes(3)).replace(/^[0-9]/, 's'); if (!list.some((x) => x.entry.id === id)) return id; } };
  /** A story entry, new or edited (id): its text, photos, clip and vis, at most as wide as the story's own setting. */
  function post({ id, text = '', photos = [], clip = null, vis } = {}) {
    const p = profile(), list = stories(), was = id === undefined ? null : list.find((x) => x.entry.id === id) ?? fail('story_unknown', `no story entry ${JSON.stringify(id)}`);
    if (typeof text !== 'string' || [...text].length > TEXT_MAX) fail('story_text', `Make it shorter: at most ${TEXT_MAX.toLocaleString('en')} characters`);
    const v = vis ?? p.visibility.story;
    if (!VIS.includes(v)) bad(`vis: ${VIS.join(', ')}`);
    if (rank(v) < rank(p.visibility.story)) fail('story_vis', 'A post is shown to at most who sees your story: pick that or narrower');
    if (!was && list.length >= STORIES_MAX) fail('story_full', `A story keeps ${STORIES_MAX} posts: delete older ones first`);
    const who = me(), t = now();
    const e = checkStory({ v: STORY_V, did: who.original, id: was ? was.entry.id : newId(list), rev: was ? was.entry.rev + 1 : 1, iat: t, text, photos, clip, vis: v });
    missing([...e.photos.map((x) => x.sha256), ...(e.clip ? [e.clip.sha256] : [])]);
    const item = { entry: e, statement: signStatement(who.id, statementText(STORY_V, e), t), at: was ? was.at : t };
    writeJson(paths.story, was ? list.map((x) => (x.entry.id === e.id ? item : x)) : [item, ...list]);
    const sr = locked((s) => { if (!was) s.story_rev += 1; return s.story_rev; });
    write(() => {});
    prune();
    return { entry: e, story_rev: sr, new: !was };
  }
  function remove(id) {
    const list = stories();
    if (!list.some((x) => x.entry.id === id)) fail('story_unknown', `no story entry ${JSON.stringify(id)}`);
    writeJson(paths.story, list.filter((x) => x.entry.id !== id));
    if (readJson(paths.profile) !== null) write(() => {});
    prune();
    return { removed: id };
  }

  // ---- files by SHA-256 beside the profile (cover, photos, clips)

  const assetPath = (sha) => P.join(paths.assets, sha);
  function missing(hashes) {
    const s = state();
    for (const h of hashes) if (!s.assets[h] || F.read(assetPath(h)) === null) fail('profile_asset', `file ${h.slice(0, 12)}… is not here: add it first (POST /api/profile/assets)`);
  }
  function putAsset(bytes, type) {
    if (!(bytes instanceof Uint8Array) || bytes.length === 0) fail('profile_asset', 'no bytes');
    const image = type.startsWith?.('image/');
    if (!(image ? [...IMAGE_TYPES, 'image/png'] : CLIP_TYPES).includes(type)) fail('profile_asset', `type: one of ${[...IMAGE_TYPES, 'image/png', ...CLIP_TYPES].join(', ')}`);
    if (image && type !== 'image/png' && imageType(bytes) !== type) fail('profile_asset', `not a ${type} file`);
    const max = image ? Math.max(PHOTO_MAX, COVER_MAX) : CLIP_MAX;
    if (bytes.length > max) fail('profile_asset', `at most ${max / 1024} KB for ${image ? 'a picture' : 'a clip'}`);
    const sha = hex(sha256(bytes));
    return locked((s) => {
      const total = Object.entries(s.assets).filter(([k]) => k !== sha).reduce((n, [, a]) => n + a.size, 0);
      if (total + bytes.length > FILES_MAX) fail('profile_asset', `A profile keeps at most ${FILES_MAX / 1024 / 1024} MB of photos and clips: delete some posts first`);
      F.folder(paths.assets);
      F.write(assetPath(sha), bytes);
      s.assets[sha] = { type, size: bytes.length, at: now() };
      return { sha256: sha, size: bytes.length, type };
    });
  }
  /** An avatar from a small JPEG or WebP (≤ 24 KB): a sigelo-photo/0 preview, kept in the profile itself. */
  const avatarOf = (bytes) => { try { return preview(coverOf(bytes, 'avatar'), 'avatar'); } catch (e) { return fail('profile_asset', e.message.replace(/^(market_cover|profile_bad): /, '')); } };
  /** A story photo: the full file kept by hash (≤ 512 KB), its preview (≤ 24 KB) inline. */
  function photoOf(full, small, type) {
    if (full.length > PHOTO_MAX) fail('profile_asset', `A photo is at most ${PHOTO_MAX / 1024} KB: make it smaller first`);
    const a = putAsset(full, type);
    let pv;
    try { pv = coverOf(small, 'photo'); } catch (e) { fail('profile_asset', e.message.replace(/^market_cover: /, '')); }
    return { preview: preview({ ...pv, sha256: a.sha256, size: a.size }, 'preview'), sha256: a.sha256, size: a.size };
  }
  function clipOf(bytes, type, secs) {
    if (!CLIP_TYPES.includes(type)) fail('profile_asset', `A clip is ${CLIP_TYPES.join(', ')}`);
    if (!int(secs, 1, CLIP_SECS)) fail('profile_asset', `A clip is at most ${CLIP_SECS} seconds: pick a shorter one`);
    const a = putAsset(bytes, type);
    return { sha256: a.sha256, size: a.size, secs };
  }
  const asset = (sha) => (SHA.test(String(sha)) ? F.read(assetPath(sha)) ?? F.read(P.join(paths.cache, sha)) : null);
  const ownType = (sha) => state().assets[sha]?.type ?? null;
  // Files nothing names, a day after they came (an upload waits that long for its post).
  function prune() {
    const p = readJson(paths.profile), used = new Set([...(p?.cover ? [p.cover.sha256] : []), ...stories().flatMap((x) => [...x.entry.photos.map((y) => y.sha256), ...(x.entry.clip ? [x.entry.clip.sha256] : [])])]);
    locked((s) => { for (const [k, a] of Object.entries(s.assets)) if (!used.has(k) && a.at < now() - DAY) { F.remove(assetPath(k)); delete s.assets[k]; } });
  }

  // ---- the pointer row, marks

  const live = () => { const s = state(), p = readJson(paths.profile); return s.published && p !== null && PARTS.some((k) => p.visibility[k] !== 'private'); };
  async function relay(method, path, body, retried = false) {
    const r = await carrier.relayHttp(method, path, body);
    if (!retried && r.body?.check === 'pow') { await carrier.sync(); return relay(method, path, body, true); }
    return r;
  }
  /** The pointer row posted while a part is not private (deleted once all are), then the marks to the contacts that read them. */
  async function publish({ marks = null } = {}) {
    const p = readJson(paths.profile) ?? fail('profile_empty', 'Your profile is empty: add a name or a photo first');
    const open = PARTS.some((k) => p.visibility[k] !== 'private'), cat = profileCat(p.did), t = now();
    let row = null, error = null;
    if (open) {
      const r = await relay('POST', '/listings', { v: LISTING_V, cat, kind: 'profile', ask: market.market().ask, hours: null, exp: t + ROW_S - 60 });
      if (r.status === 200 && r.body?.ok === true) row = { exp: r.body.exp, at: t };
      else error = { check: r.body?.check ?? `http_${r.status}`, detail: String(r.body?.detail ?? r.body?.error ?? '').slice(0, 200) };
    } else if (state().row) {
      const r = await relay('DELETE', '/listings', { cat, kind: 'profile' });
      if (!(r.status === 200 && r.body?.ok === true)) error = { check: r.body?.check ?? `http_${r.status}`, detail: String(r.body?.detail ?? '').slice(0, 200) };
    }
    locked((s) => { s.published = true; s.row = open ? row ?? s.row : error ? s.row : null; s.row_error = error; s.row_try = t; });
    carrier.laneRefresh?.();
    const sent = marks ? await mark(marks) : 0;
    return { published: true, row: state().row, error, marked: sent };
  }
  /** Marks to the contacts that read them (they asked a part, or sent one) and may see `part`: no chat line at theirs. */
  async function mark(part) {
    const p = profile(), s = state(), vis = part === 'story' ? p.visibility.story : p.visibility[part];
    if (vis === 'private') return 0;
    let n = 0;
    const isBlocked = barred();
    for (const c of contacts()) {
      const d = c.chain?.[0] ?? c.did;
      if (!s.readers.includes(d) || isBlocked(d)) continue;
      try { await carrier.send(c.did, { rev: p.rev, story_rev: s.story_rev }, { label: MARK_LABEL }); n++; } catch {}
    }
    return n;
  }
  const reader = (did) => locked((s) => { if (!s.readers.includes(did)) { s.readers.push(did); if (s.readers.length > 5000) s.readers.shift(); } });
  /** A contact's mark (the page's inbox: label MARK_LABEL): kept, never a chat line. → true when it was one. */
  function takeMark(m) {
    if (m?.label !== MARK_LABEL) return false;
    const c = contactOf(String(m.from)), v = m.content;
    if (!c || !isObj(v) || !int(v.rev, 0, 2 ** 32) || !int(v.story_rev, 0, 2 ** 32)) return true;
    const d = c.chain?.[0] ?? c.did;
    locked((s) => { s.marks[d] = { rev: v.rev, story_rev: v.story_rev, at: now() }; if (!s.readers.includes(d)) s.readers.push(d); });
    emit({ type: 'profile_mark', did: d, story_rev: v.story_rev });
    return true;
  }
  /** A new story from this contact, not opened yet (the chat list's ring). */
  const ring = (did, s = state()) => { const m = s.marks[did]; return Boolean(m && m.story_rev > 0 && m.story_rev > (s.opened[did]?.story_rev ?? 0)); };
  const rings = () => { const s = state(); return Object.keys(s.marks).filter((d) => ring(d, s)); };

  // ---- the publisher's side of the lane (market.extend)

  const brake = new Map();
  function braked(did) {
    const w = Math.floor(now() / BRAKE.window);
    for (const [k, n] of [[did, BRAKE.per], ['', BRAKE.all]]) { const x = brake.get(k); if (x?.w === w && x.n >= n) return true; }
    for (const k of [did, '']) { const x = brake.get(k); brake.set(k, x?.w === w ? { w, n: x.n + 1 } : { w, n: 1 }); }
    if (brake.size > 10000) brake.clear();
    return false;
  }
  /** What the publisher answers `aud` (public | contacts) for an ask: hidden parts as absent, the same as none. */
  function answerFor(part, aud, { want, page = 0, since } = {}) {
    const p = readJson(paths.profile), list = stories(), who = () => me();
    const vis = p?.visibility ?? DEFAULT_VIS, open = (k) => p !== null && sees(vis[k], aud);
    const shown = open('story') ? list.filter((x) => sees(effective(x.entry, p), aud)) : [];
    if (want) {
      const named = new Map();
      if (open('profile') && p.cover) named.set(p.cover.sha256, p.cover.type);
      for (const x of shown) { for (const y of x.entry.photos) named.set(y.sha256, null); if (x.entry.clip) named.set(x.entry.clip.sha256, null); }
      return { v: ANSWER_V, part, assets: want.filter((h) => named.has(h)).map((h) => ({ h, b: F.read(assetPath(h)) })).filter((x) => x.b !== null).map((x) => ({ sha256: x.h, type: ownType(x.h) ?? named.get(x.h) ?? 'application/octet-stream', data: b64(x.b) })) };
    }
    if (part === 'profile') {
      if (!open('profile')) return { v: ANSWER_V, part, profile: null, statement: null };
      const { visibility: _v, ...view } = { ...p, story: summary(list, p, aud) };
      const w = who();
      return { v: ANSWER_V, part, profile: view, statement: signStatement(w.id, statementText(PROFILE_V, view), now()) };
    }
    if (part === 'story') {
      const v = since === undefined ? shown : shown.filter((x) => x.entry.iat > since);
      return { v: ANSWER_V, part, entries: v.slice(page * PAGE, page * PAGE + PAGE).map((x) => ({ entry: x.entry, statement: x.statement })), total: v.length };
    }
    // The catalog is the one source: its entries as this asker's relation sees them (market.mjs view: public ones to anyone,
    // contacts ones to a contact, private never; the market's Publish aside), under the part's own switch as a cap.
    const c = open(part) ? market.view(aud, { published: true }) : null, kind = part === 'haves' ? 'offer' : 'want', es = c ? c.entries.filter((e) => e.kind === kind) : [];
    if (es.length === 0) return { v: ANSWER_V, part, body: null, statement: null };
    const w = who(), body = { v: PART_V, did: w.original, part, iat: now(), ask: c.ask, lang: c.lang, seller: c.seller, entries: es };
    return { v: ANSWER_V, part, body, statement: signStatement(w.id, statementText(PART_V, body), now()) };
  }
  const dropped = (check) => emit({ type: 'profile_dropped', check });
  /** A profile ask on the market's ask topic (market.mjs routes sigelo-profile-ask/0 here): checked, braked, answered. */
  async function onAsk(o, topic) {
    let a;
    try { a = checkSigned(o, ASK_V, 'profile-ask', ['v', 'typ', 'did', 'iat', 'to', 'part', 'kem_pk', 'reply', 'bundle', 'sig'], now(), ['page', 'since', 'want']); } catch (e) { return dropped(e.check); }
    // Blocked: dropped silently, as if offline (design/profile.md §6).
    if (blocked(a.original)) return dropped('profile_blocked');
    if (braked(a.original)) return dropped('profile_brake');
    const pk = unb64u(o.kem_pk);
    if (o.to !== topic || !pk || pk.length !== XWING_PUB || typeof o.reply !== 'string' || !TOPIC.test(o.reply) || !PARTS.includes(o.part)) return dropped('profile_ask');
    if (o.page !== undefined && !int(o.page, 0, STORIES_MAX / PAGE)) return dropped('profile_ask');
    if (o.since !== undefined && !int(o.since, 0, 2 ** 40)) return dropped('profile_ask');
    if (o.want !== undefined && (!Array.isArray(o.want) || o.want.length === 0 || o.want.length > WANT_MAX || !o.want.every((x) => typeof x === 'string' && SHA.test(x)))) return dropped('profile_ask');
    if (!live()) return dropped('profile_off');
    const aud = audienceOf(a.original);
    if (aud === 'contacts') reader(a.original);
    const r = await carrier.laneSend(o.reply, sealAnswer(answerFor(o.part, aud, o), pk, o.reply));
    emit({ type: 'profile_ask', did: a.original, part: o.part, ...(r && { refused: r.code }) });
  }

  // ---- the asker's side

  async function locate(did) {
    const r = await carrier.relayHttp('GET', `/listings/${profileCat(did)}`);
    if (r.status !== 200 || r.body?.ok !== true || !Array.isArray(r.body.listings)) return null;
    return r.body.listings.find((l) => l?.kind === 'profile' && typeof l.ask === 'string' && TOPIC.test(l.ask))?.ask ?? null;
  }
  async function ask(topic, bodies, { ms = SEARCH_MS } = {}) {
    const k = xwing.keygen(randomBytes(32)), who = me(), t = now();
    const asks = bodies.map((b) => {
      const reply = `k/${hex(randomBytes(16))}`, body = { v: ASK_V, typ: 'profile-ask', did: who.did, iat: t, to: topic, kem_pk: b64u(k.publicKey), reply, ...b };
      const bytes = utf8ToBytes(canonicalize(signed(who.id, body)));
      if (bytes.length > ASK_BYTES) fail('profile_size', `an ask of ${bytes.length} bytes, at most ${ASK_BYTES}: this identity's chain is too long`);
      return { topic, reply, bytes };
    });
    const parts = new Map(asks.map((a) => [a.reply, new Map()])), got = new Map();
    const take = (res) => { for (const a of asks) { const r = res.get(a.reply); for (const x of openFrames(r.frames.splice(0), a.reply, { secretKey: k.secretKey }, parts.get(a.reply))) got.set(a.reply, x); } };
    const res = await carrier.laneAsk(asks, { ms, done: (r) => { take(r); return asks.every((a) => got.has(a.reply) || r.get(a.reply).refused); } });
    take(res);
    k.secretKey.fill(0);
    return asks.map((a) => ({ answer: got.get(a.reply) ?? null, refused: res.get(a.reply)?.refused ?? null }));
  }
  const nameOf = (did, s) => contactOf(did)?.name ?? s.cache[did]?.profile?.data?.profile?.name ?? s.kept[did]?.name ?? null;
  /**
   * Another identity's part (design/profile.md §3): asked while its device is online and verified, else the copy kept here
   * (offline: true, at: when it was asked). → { did, part, online, offline, at, copy, contact, kept, words, …the part }.
   */
  async function view(did, { part = 'profile', page = 0, fresh = false, ms } = {}) {
    if (typeof did !== 'string' || !DID_RE.test(did)) fail('profile_did', 'did: a sigelo DID (did:sigelo:z…)');
    if (!PARTS.includes(part)) bad(`part: ${PARTS.join(', ')}`);
    const t = now(), key = page ? `${part}:${page}` : part, mine = did === me().original;
    const out = (x, extra) => ({ did, part, words: didWords(did), contact: Boolean(contactOf(did)), kept: Boolean(state().kept[did]), mine, ...extra, ...x });
    if (mine) {
      const p = readJson(paths.profile);
      // The operator sees every part as it is (Only me included).
      if (part === 'profile') return out({ profile: p ? (({ visibility: _v, ...v }) => ({ ...v, story: summary(stories(), p, null) }))(p) : null, created: carrier.identity().bundle.genesis.created ?? null }, { online: true, offline: false, at: t, copy: false });
      if (part === 'story') { const l = stories(); return out({ entries: l.slice(page * PAGE, page * PAGE + PAGE).map((x) => ({ entry: x.entry })), total: l.length }, { online: true, offline: false, at: t, copy: false }); }
      const c = market.catalog()?.catalog, kind = part === 'haves' ? 'offer' : 'want', es = c ? c.entries.filter((e) => e.kind === kind) : [];
      return out({ body: es.length ? { v: PART_V, did, part, iat: t, ask: c.ask, lang: c.lang, seller: c.seller, entries: es } : null }, { online: true, offline: false, at: t, copy: false });
    }
    const s = state(), had = s.cache[did]?.[key];
    if (!fresh && had && had.at > t - CACHE_S) return out(had.data, { online: true, offline: false, at: had.at, copy: true });
    const topic = await locate(did);
    let got = null, why = null;
    if (topic) {
      const [r] = await ask(topic, [{ part, ...(page ? { page } : {}) }], { ...(ms !== undefined && { ms }) });
      if (r.refused) why = r.refused.code;
      else if (!r.answer) why = 'profile_no_answer';
      else { try { got = checkAnswer(r.answer, part, did, now()); } catch (e) { why = e.check ?? 'profile_bad'; } }
      // The identity's age, a badge the viewer computes (design/profile.md §2): its genesis, from the chain the statement carries.
      if (got?.statement && part === 'profile') got.created = checkStatement(got.statement, now()).created ?? null;
      // A part's ask topic, verified: the market's daily match asks a contact's catalog there (contacts-only entries have no pointer).
      if (got?.body?.ask && (part === 'haves' || part === 'wants')) market.learn?.(did, got.body.ask);
    } else why = 'profile_offline';
    if (got === null) {
      if (had) return out(had.data, { online: false, offline: true, at: had.at, copy: true, why });
      return out(part === 'profile' ? { profile: null } : part === 'story' ? { entries: [], total: 0 } : { body: null }, { online: false, offline: true, at: null, copy: false, why });
    }
    locked((x) => {
      x.cache[did] = { ...(x.cache[did] ?? {}), [key]: { data: got, at: t } };
      if (part === 'profile' && x.kept[did]) Object.assign(x.kept[did], { name: got.profile?.name ?? x.kept[did].name, latest: got.profile?.story.latest ?? null, at: t });
    });
    return out(got, { online: true, offline: false, at: t, copy: false });
  }
  /** Opened by the operator (the viewer): the ring goes, a contact's profile joins the daily re-ask. */
  function opened(did) {
    return locked((s) => {
      s.opened[did] = { story_rev: s.marks[did]?.story_rev ?? 0, at: now() };
      if (s.kept[did]) s.kept[did].seen = s.kept[did].latest ?? null;
      return { did, ring: false };
    });
  }
  /** Their files by hash (cover, photos, clips), checked against the copy kept here, saved in the cache. */
  async function fetch(did, want, { ms } = {}) {
    if (!Array.isArray(want) || want.length === 0 || want.length > WANT_MAX || !want.every((h) => typeof h === 'string' && SHA.test(h))) fail('profile_asset', `want: 1 to ${WANT_MAX} SHA-256 hashes`);
    const s = state(), named = new Map();
    for (const v of Object.values(s.cache[did] ?? {})) {
      const d = v.data;
      if (d.profile?.cover) named.set(d.profile.cover.sha256, { size: d.profile.cover.size, types: [d.profile.cover.type] });
      for (const x of d.entries ?? []) { for (const y of x.entry.photos) named.set(y.sha256, { size: y.size, types: [...IMAGE_TYPES, 'image/png'] }); if (x.entry.clip) named.set(x.entry.clip.sha256, { size: x.entry.clip.size, types: CLIP_TYPES }); }
    }
    for (const h of want) if (!named.has(h)) fail('profile_asset', `${h.slice(0, 12)}…: not a file of their profile as kept here`);
    const have = want.filter((h) => F.read(P.join(paths.cache, h)) !== null), need = want.filter((h) => !have.includes(h)), got = [];
    if (need.length) {
      const topic = await locate(did);
      if (topic) {
        const [r] = await ask(topic, [{ part: 'story', want: need }], { ...(ms !== undefined && { ms }) });
        for (const x of r.answer?.assets ?? []) {
          const n = named.get(x?.sha256), b = n && typeof x.data === 'string' && x.data.length <= Math.ceil(CLIP_MAX / 3) * 4 + 4 ? (() => { try { return unb64(x.data); } catch { return null; } })() : null;
          // Untrusted bytes: size-capped before anything reads them, hash-checked, never decoded here.
          if (!b || b.length !== n.size || hex(sha256(b)) !== x.sha256 || !n.types.includes(x.type)) continue;
          F.folder(paths.cache);
          F.write(P.join(paths.cache, x.sha256), b);
          locked((y) => { y.ftypes[x.sha256] = x.type; const k = Object.keys(y.ftypes); if (k.length > 2000) delete y.ftypes[k[0]]; });
          got.push(x.sha256);
        }
      }
    }
    const types = state().ftypes;
    return { assets: want.filter((h) => have.includes(h) || got.includes(h)).map((h) => ({ sha256: h, size: named.get(h).size, type: types[h] ?? named.get(h).types[0] })), missing: want.filter((h) => !have.includes(h) && !got.includes(h)) };
  }
  /** Keep a profile (a stranger's public one): the daily round asks it again; its publisher sees this DID daily. */
  function keep(did) {
    if (typeof did !== 'string' || !DID_RE.test(did)) fail('profile_did', 'did: a sigelo DID');
    return locked((s) => {
      const c = s.cache[did]?.profile?.data?.profile;
      s.kept[did] ??= { name: c?.name ?? null, avatar: c?.avatar ?? null, latest: c?.story.latest ?? null, seen: c?.story.latest ?? null, at: now(), since: now() };
      return { kept: did };
    });
  }
  const forget = (did) => locked((s) => { delete s.kept[did]; if (!contactOf(did)) delete s.cache[did]; return { forgot: did }; });
  function kept() {
    const s = state();
    return Object.entries(s.kept).map(([did, k]) => {
      const c = s.cache[did]?.profile?.data?.profile;
      return { did, words: didWords(did), name: c?.name ?? k.name ?? null, avatar: c?.avatar ?? k.avatar ?? null, at: k.at, since: k.since, new: k.latest !== null && k.latest !== undefined && k.latest !== k.seen };
    }).sort((a, b) => b.at - a.at);
  }

  // ---- each round of a started carrier: the row renewed daily, copies pruned, the daily re-ask

  async function round() {
    const t = now(), s = state(), day = Math.floor(t / DAY);
    // Copies of strangers neither kept nor contacts: an hour, as the market's.
    locked((x) => { for (const d of Object.keys(x.cache)) if (!x.kept[d] && !contactOf(d) && Object.values(x.cache[d]).every((v) => v.at < t - CACHE_S)) delete x.cache[d]; });
    let renewed = false;
    // Renewed daily; a row the relay refused is tried again an hour later, not at every round.
    if (live() && (!s.row || s.row.at <= t - DAY) && !(s.row_try > t - CACHE_S && s.row_error)) { try { await publish(); renewed = true; } catch (e) { emit({ type: 'profile_error', check: e.check ?? 'profile', detail: e.message }); } }
    if (s.daily >= day) return { renewed, asked: 0 };
    locked((x) => { x.daily = day; });
    // Kept profiles and the contacts' the operator opened: asked again once a day, quietly.
    const dids = [...new Set([...Object.keys(s.kept), ...Object.keys(s.opened).filter((d) => contactOf(d))])];
    let asked = 0;
    for (const d of dids) { try { await view(d, { part: 'profile', fresh: true }); asked++; } catch {} }
    return { renewed, asked };
  }
  const status = () => {
    const s = state(), held = carrier.laneHeld?.()[market.market().ask] ?? false;
    return { published: s.published, live: live(), held, row: s.row, error: s.row_error, story_rev: s.story_rev, readers: s.readers.length };
  };
  const lane = { takes: (v) => v === ASK_V, live, onAsk, onRound: () => round() };

  return { paths, profile, save, stories, post, remove, putAsset, avatarOf, photoOf, clipOf, asset, publish, mark, takeMark, ring, rings, answerFor, onAsk, view, opened, fetch, keep, forget, kept,
    round, status, lane, state, locate };
}
