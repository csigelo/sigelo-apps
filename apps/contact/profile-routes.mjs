// SPDX-License-Identifier: AGPL-3.0-only
// The page's profile routes (apps/agent/UI-API.md "Profile"; profile.mjs over the page's carrier and market). No UI here: the
// routes My profile, the story composer, the profile viewer and Kept build on. Refusals by check: a field or a file wrong →
// 400; a story entry unknown → 404; the rest (the notice, an empty profile, a full story) → 409.
import { CLIP_TYPES, PARTS } from './profile.mjs';

const BAD = new Set(['body', 'profile_bad', 'profile_name', 'profile_about', 'profile_link', 'profile_asset', 'profile_did', 'story_text', 'story_vis']);
const UNKNOWN = new Set(['story_unknown']);
const FIELDS = ['name', 'about', 'links', 'visibility', 'avatar', 'cover', 'notice'];
const unb64 = (t) => Uint8Array.from(atob(t), (c) => c.charCodeAt(0));
const b64 = (bytes) => { let t = ''; for (let i = 0; i < bytes.length; i += 0x8000) t += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(t); };

/** PF: makeProfile's; M: makeMarket's (its notice); serial, refuse, changed: the page's. → { 'METHOD /api/profile…': route }. */
export function profileRoutes({ PF, M, serial, refuse, changed }) {
  const call = async (fn) => {
    try { const r = await fn(); changed(); return r; } catch (e) {
      if (e.check !== undefined && e.status === undefined) e.status = BAD.has(e.check) ? 400 : UNKNOWN.has(e.check) ? 404 : 409;
      throw e;
    }
  };
  const w = (fn) => (b, q) => serial(() => call(() => fn(b, q)));
  const r = (fn) => (b, q) => call(() => fn(b, q));
  const bytesOf = (b, k, max) => {
    if (typeof b[k] !== 'string' || b[k].length > Math.ceil(max / 3) * 4 + 4 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b[k])) refuse(400, 'profile_asset', `${k}: base64 of at most ${max / 1024} KB`);
    return unb64(b[k]);
  };
  const didOf = (x) => (typeof x === 'string' && x.startsWith('did:sigelo:') ? x : refuse(400, 'profile_did', 'did: a sigelo DID (did:sigelo:z…)'));
  // The market's notice (design/market.md §5) once before anything is shown to everyone (design/profile.md §6 "Legal").
  const noticed = (wide, b) => {
    if (!wide || M.notice().acked) return;
    if (b['notice'] === true) { M.ackNotice(); return; }
    refuse(409, 'market_notice', `read the notice first (POST /api/market/notice/ack): ${M.notice().text}`);
  };
  const view = () => ({ profile: PF.profile(), stories: PF.stories().map((x) => ({ entry: x.entry, at: x.at })), ...PF.status(), notice: M.notice().acked });
  return {
    'GET /api/profile': r(() => view()),
    // Saved and published at once: the pointer row (while a part is not Only me), a mark to the contacts that read them.
    'PUT /api/profile': w(async (b) => {
      for (const k of Object.keys(b)) if (!FIELDS.includes(k)) refuse(400, 'body', `${k}: not a profile field (${FIELDS.join(', ')})`);
      const { notice: _n, ...f } = b;
      noticed(Object.values({ ...PF.profile().visibility, ...(f.visibility ?? {}) }).includes('public'), b);
      PF.save(f);
      const p = await PF.publish({ marks: 'profile' });
      return { ...view(), marked: p.marked, error: p.error };
    }),
    // A file for the profile or a post: avatar (≤ 24 KB, kept inline), cover (≤ 256 KB), photo (the full file ≤ 512 KB and its
    // preview ≤ 24 KB), clip (≤ 2 MB, secs ≤ 20). → { avatar } | { cover } | { photo } | { clip }, named by the next save or post.
    'POST /api/profile/assets': w((b) => {
      const kind = b['kind'];
      if (kind === 'avatar') return { avatar: PF.avatarOf(bytesOf(b, 'data', 24 * 1024)) };
      if (kind === 'cover') return { cover: PF.putAsset(bytesOf(b, 'data', 256 * 1024), typeof b['type'] === 'string' ? b['type'] : 'image/jpeg') };
      if (kind === 'photo') return { photo: PF.photoOf(bytesOf(b, 'data', 512 * 1024), bytesOf(b, 'preview', 24 * 1024), typeof b['type'] === 'string' ? b['type'] : 'image/jpeg') };
      if (kind === 'clip') return { clip: PF.clipOf(bytesOf(b, 'data', 2 * 1024 * 1024), CLIP_TYPES.includes(b['type']) ? b['type'] : refuse(400, 'profile_asset', `type: ${CLIP_TYPES.join(', ')}`), b['secs']) };
      return refuse(400, 'body', 'kind: avatar, cover, photo or clip');
    }),
    'GET /api/profile/assets': r((_, q) => {
      const h = q.get('sha256') ?? '', x = PF.asset(h);
      if (!x) refuse(404, 'profile_asset', 'no such file here: fetch it first (POST /api/profile/fetch)');
      return { sha256: h, size: x.length, data: b64(x) };
    }),
    // A post, new or edited (id): marked to the contacts that read them when it is new and not Only me.
    'POST /api/profile/story': w(async (b) => {
      const vis = b['vis'] ?? PF.profile().visibility.story;
      noticed(vis === 'public', b);
      const x = PF.post({ ...(b['id'] !== undefined && { id: b['id'] }), text: typeof b['text'] === 'string' ? b['text'] : '', photos: Array.isArray(b['photos']) ? b['photos'] : [], clip: b['clip'] ?? null, vis });
      const p = await PF.publish({ marks: x.new && x.entry.vis !== 'private' ? 'story' : null });
      return { ...x, marked: p.marked };
    }),
    'DELETE /api/profile/story': w(async (_, q) => { const x = PF.remove(q.get('id') ?? ''); await PF.publish(); return x; }),
    'POST /api/profile/publish': w(() => PF.publish()),
    // Another identity's part, asked while its device is online (at most 20 s), else the copy kept here. Opening the profile
    // takes the ring away and keeps a contact's profile in the daily re-ask.
    'GET /api/profile/view': r(async (_, q) => {
      const did = didOf(q.get('did')), part = q.get('part') || 'profile';
      if (!PARTS.includes(part)) refuse(400, 'body', `part: ${PARTS.join(', ')}`);
      const page = Number(q.get('page') ?? 0);
      const v = await PF.view(did, { part, page: Number.isSafeInteger(page) && page >= 0 ? page : 0, fresh: q.get('fresh') === '1' });
      if (part === 'profile' || part === 'story') PF.opened(did);
      return v;
    }),
    'POST /api/profile/fetch': r((b) => PF.fetch(didOf(b['did']), Array.isArray(b['want']) ? b['want'] : refuse(400, 'body', 'want: [sha256]'))),
    'GET /api/profile/kept': r(() => ({ kept: PF.kept() })),
    'POST /api/profile/keep': w((b) => PF.keep(didOf(b['did']))),
    'POST /api/profile/forget': w((b) => PF.forget(didOf(b['did']))),
  };
}
