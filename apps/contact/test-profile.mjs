// SPDX-License-Identifier: AGPL-3.0-only
// The profile and its storyline (profile.mjs; design/profile.md P1): the checks first (fields, caps, links, the story entry,
// a statement tampered with, visibility narrowed, a hidden part answered exactly as an empty one); then, with the relay
// checkout beside apps/contact/ (SIGELO_RELAY_DIR, else ../../relay), on a loopback relay with one clock: a publisher's
// pointer row under its DID's hash on the market's ask topic (the market unpublished), a stranger and a contact asking each
// part (public, contacts, private), a blocked contact dropped, a story mark to a contact that reads them (no chat line, the
// ring until opened), files by hash, a stranger's profile kept and asked again at the next day's round.
//   node apps/contact/test-profile.mjs   → ALL PASS (n)
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { canonicalize, keygen } from 'sigelo';
import * as M from './market.mjs';
import * as PR from './profile.mjs';
import { signStatement } from './statement.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
let count = 0;
const fails = [];
const ok = (cond, what, more) => { count++; if (!cond) fails.push(more === undefined ? what : `${what} (${String(more).slice(0, 600)})`); };
const checkOf = (f) => { try { f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.message}`; } };
const failure = async (f) => { try { await f(); return 'accepted'; } catch (e) { return e.check ?? `exception ${e.message}`; } };
const report = () => {
  for (const f of fails) console.log('FAIL ' + f);
  if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (cond, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await cond()) return true; await sleep(50); } return Boolean(await cond()); };

const CREATED = '2026-10-01T00:00:00Z', DAY = 86400;
let now = Date.parse('2026-11-13T10:00:00Z') / 1000;
const seed = (l) => new Uint8Array(createHash('sha256').update(`sigelo-profile-test/0 ${l}`).digest());
function agent(label) {
  const k = keygen({ seed: seed(label), recovery: 'sha256:' + '0'.repeat(64), created: CREATED, nonce: seed(`${label} nonce`).slice(0, 16) });
  return { label, did: k.did, secret: k.secret, genesis: k.genesis, bundle: { v: 'sigelo/0', typ: 'bundle', genesis: k.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } };
}
const jpeg = (n, fill = 7) => { const b = new Uint8Array(n).fill(fill); b.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0, 0, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x00, 0x20, 0x00, 0x40]); return b; };
const b64 = (b) => Buffer.from(b).toString('base64');
const photo = (n, sha, size) => ({ type: 'image/jpeg', data: b64(jpeg(n)), w: 64, h: 32, sha256: sha, size, name: 'p.jpg' });
const H = (i) => i.toString(16).padStart(64, '0');

// ================================================================ checks, no relay
const K0 = agent('k0');
{
  const base = { v: PR.PROFILE_V, did: K0.did, rev: 1, iat: now, name: 'k', about: 'Roaster in Leipzig. **Arabica** only.', avatar: null, cover: null, links: [{ label: 'Shop', url: 'https://shop.example' }],
    visibility: { profile: 'public', story: 'contacts', haves: 'public', wants: 'private' }, story: { count: 0, latest: null } };
  ok(checkOf(() => PR.checkProfile(base)) === 'accepted', 'checkProfile: design/profile.md §2\'s example');
  ok(checkOf(() => PR.checkProfile({ ...base, name: 'x'.repeat(41) })) === 'profile_bad', 'name: at most 40 characters');
  ok(checkOf(() => PR.checkProfile({ ...base, about: 'x'.repeat(501) })) === 'profile_bad' && checkOf(() => PR.checkProfile({ ...base, about: 'a\nb' })) === 'accepted', 'about: at most 500, line breaks kept');
  ok(checkOf(() => PR.checkProfile({ ...base, name: 'k\u202e' })) === 'profile_bad', 'name: no direction characters');
  ok(checkOf(() => PR.checkProfile({ ...base, links: Array(6).fill({ label: 'x', url: 'https://a.example' }) })) === 'profile_bad', 'links: at most 5');
  for (const url of ['http://a.example', 'javascript:alert(1)', 'https://a.example/ b', 'https://user:pw@a.example', `https://a.example/${'x'.repeat(300)}`]) ok(checkOf(() => PR.checkLink({ label: 'x', url })) === 'profile_bad', `a link: https only, no spaces, no login, ≤ 300 (${url.slice(0, 30)})`);
  ok(checkOf(() => PR.checkProfile({ ...base, visibility: { ...base.visibility, wants: 'friends' } })) === 'profile_bad', 'visibility: public, contacts or private per part');
  ok(checkOf(() => PR.checkProfile({ ...base, extra: 1 })) === 'profile_bad', 'a profile: its keys exactly');
  ok(checkOf(() => PR.checkProfile({ ...base, avatar: photo(25 * 1024, H(1), 9) })) === 'profile_bad' && checkOf(() => PR.checkProfile({ ...base, avatar: photo(2000, H(1), 9) })) === 'accepted', 'avatar: a sigelo-photo/0 preview ≤ 24 KB');
  ok(checkOf(() => PR.checkProfile({ ...base, cover: { sha256: H(2), size: 256 * 1024 + 1, type: 'image/jpeg' } })) === 'profile_bad', 'cover: ≤ 256 KB by hash');
  const { visibility: _v, ...view } = base;
  ok(checkOf(() => PR.checkView(view)) === 'accepted' && checkOf(() => PR.checkView(base)) === 'profile_bad', 'the served view has no visibility');
  ok(checkOf(() => PR.checkProfile({ ...base, about: 'x'.repeat(70 * 1024) })) === 'profile_bad', 'a profile: ≤ 64 KB');

  const e = { v: PR.STORY_V, did: K0.did, id: 'ab12', rev: 1, iat: now, text: 'First roast of the week.', photos: [], clip: null, vis: 'contacts' };
  ok(checkOf(() => PR.checkStory(e)) === 'accepted', 'checkStory: a text post');
  ok(checkOf(() => PR.checkStory({ ...e, text: 'x'.repeat(2001) })) === 'profile_bad', 'story text: at most 2,000 characters');
  ok(checkOf(() => PR.checkStory({ ...e, text: '' })) === 'profile_bad', 'an entry has a text, a photo or a clip');
  const ph = (i) => ({ preview: photo(1000, H(i), 9000), sha256: H(i), size: 9000 });
  ok(checkOf(() => PR.checkStory({ ...e, photos: [1, 2, 3, 4].map(ph) })) === 'accepted' && checkOf(() => PR.checkStory({ ...e, photos: [1, 2, 3, 4, 5].map(ph) })) === 'profile_bad', 'photos: at most 4');
  ok(checkOf(() => PR.checkStory({ ...e, photos: [{ preview: photo(1000, H(9), 9000), sha256: H(1), size: 9000 }] })) === 'profile_bad', 'a photo\'s preview names its own full file');
  ok(checkOf(() => PR.checkStory({ ...e, photos: [{ preview: photo(1000, H(1), 600 * 1024), sha256: H(1), size: 600 * 1024 }] })) === 'profile_bad', 'a full photo ≤ 512 KB');
  ok(checkOf(() => PR.checkStory({ ...e, clip: { sha256: H(3), size: 1000, secs: 21 } })) === 'profile_bad' && checkOf(() => PR.checkStory({ ...e, clip: { sha256: H(3), size: 2 * 1024 * 1024 + 1, secs: 5 } })) === 'profile_bad'
    && checkOf(() => PR.checkStory({ ...e, clip: { sha256: H(3), size: 1000, secs: 20 } })) === 'accepted', 'clip: one, ≤ 2 MB, ≤ 20 s');
  ok(PR.narrower('public', 'contacts') === 'contacts' && PR.narrower('private', 'public') === 'private' && PR.narrower('contacts', 'contacts') === 'contacts', 'narrower: public < contacts < private');
  ok(PR.profileCat(K0.did) === createHash('sha256').update(`sigelo-profile/0${K0.did}`).digest('hex'), 'the pointer\'s cat: SHA-256("sigelo-profile/0" ‖ DID)');

  // statements: the view signed, then changed
  const id = { secret: K0.secret, bundle: K0.bundle };
  const st = signStatement(id, PR.statementText(PR.PROFILE_V, view), now);
  ok(PR.checkAnswer({ v: PR.ANSWER_V, part: 'profile', profile: view, statement: st }, 'profile', K0.did, now).profile.name === 'k', 'a profile answer: its statement signs the view\'s JCS hash');
  ok(checkOf(() => PR.checkAnswer({ v: PR.ANSWER_V, part: 'profile', profile: { ...view, name: 'mallory' }, statement: st }, 'profile', K0.did, now)) === 'profile_bad', 'the view changed after signing: refused');
  ok(checkOf(() => PR.checkAnswer({ v: PR.ANSWER_V, part: 'profile', profile: view, statement: st }, 'profile', agent('other').did, now)) === 'profile_bad', 'signed by another identity than the one asked: refused');
  const sst = signStatement(id, PR.statementText(PR.STORY_V, e), now);
  ok(PR.checkAnswer({ v: PR.ANSWER_V, part: 'story', entries: [{ entry: e, statement: sst }], total: 1 }, 'story', K0.did, now).entries[0].entry.id === 'ab12', 'a story answer: each entry signed');
  ok(checkOf(() => PR.checkAnswer({ v: PR.ANSWER_V, part: 'story', entries: [{ entry: { ...e, text: 'edited' }, statement: sst }], total: 1 }, 'story', K0.did, now)) === 'profile_bad', 'a story entry changed after signing: refused');
  ok(checkOf(() => PR.checkAnswer({ v: PR.ANSWER_V, part: 'haves', body: null, statement: null }, 'wants', K0.did, now)) === 'profile_bad', 'an answer to another part: refused');
}

const RELAY_DIR = process.env.SIGELO_RELAY_DIR ?? join(HERE, '..', '..', 'relay');
if (!existsSync(join(RELAY_DIR, 'server.mjs')) || !existsSync(join(RELAY_DIR, 'node_modules'))) {
  report();
  console.log(`ALL PASS (${count}): the unit part; SKIP the flow, no relay checkout with its dependencies beside apps/contact/: set SIGELO_RELAY_DIR`);
  process.exit(0);
}

// ================================================================ on a loopback relay
const { startRelay } = await import(pathToFileURL(join(RELAY_DIR, 'server.mjs')).href);
const { relayPolicy } = await import(pathToFileURL(join(RELAY_DIR, 'allowance.mjs')).href);
const { Carrier, pathsFor } = await import('./carrier.mjs');
setTimeout(() => { console.log(`FAIL the run did not finish in 600 s (${count} checks so far)`); process.exit(1); }, 600000).unref();

const HOST = 'relay.test';
const dir = mkdtempSync(join(tmpdir(), 'sigelo-profile-'));
const relay = await startRelay({ host: HOST, db: join(dir, 'relay.db'), tcpPort: 0, httpPort: 0, loginRate: 100000, verifyBudget: 1e9, clock: () => now, diskUsed: () => 0.1,
  log: () => {}, policy: (ctx) => relayPolicy(ctx, { pow: { bits: 4, loadBits: 8, loadPerHour: 1000, cost: { m: 8, t: 1, p: 1 } } }) });
const endpoints = { [HOST]: { mqtt: `mqtt://127.0.0.1:${relay.ports.tcp}`, http: `http://127.0.0.1:${relay.ports.http}` } };
const make = (a) => {
  const id = join(dir, `${a.label}.local.json`);
  a.paths = pathsFor(id);
  a.events = [];
  a.c = new Carrier({ identity: () => ({ secret: a.secret, bundle: a.bundle }), ...a.paths, relay: HOST, endpoints, clock: () => now, keep: true, backoff: [100, 400], retentionDays: 7, selfName: a.label });
  a.m = M.makeMarket({ carrier: a.c, base: id.replace(/\.json$/, ''), onEvent: (e) => a.events.push(e) });
  a.p = PR.makeProfile({ carrier: a.c, market: a.m, base: id.replace(/\.json$/, ''), onEvent: (e) => a.events.push(e) });
  a.m.extend(a.p.lane);
  return a;
};
async function pair(ci, ca, name, back) {
  const inv = await ci.invite({ name });
  await ca.accept(inv.code, { name: back, wait: 0.3 });
  await ci.inbox(); await ca.inbox(); await ci.inbox();
}

try {
  const K = make(agent('k')), A = make(agent('ana')), S = make(agent('stranger')), X = make(agent('xavier')), E = make(agent('empty')), Z = make(agent('zoe'));
  for (const x of [K, A, S, X, E, Z]) await x.c.sync();
  await pair(K.c, A.c, 'ana', 'k');
  await pair(K.c, X.c, 'xavier', 'k');
  await pair(K.c, Z.c, 'zoe', 'k');
  ok(K.c.contacts().contacts.length === 3 && A.c.contacts().contacts.some((c) => c.did === K.did), 'set-up: k paired with ana and xavier; the stranger is nobody\'s contact');

  // ---- the own profile: caps at the route's checks, files, the first save
  ok(K.p.profile().rev === 0 && K.p.profile().name === '' && K.p.profile().visibility.story === 'contacts', 'before the first save: an empty profile, each part "My contacts"');
  ok(checkOf(() => K.p.save({ name: 'x'.repeat(41) })) === 'profile_name', 'save: a name over 40 → profile_name ("Keep the name under 40 characters")');
  ok(checkOf(() => K.p.save({ links: [{ label: 'Shop', url: 'http://shop.example' }] })) === 'profile_link', 'save: a link not https → profile_link');
  ok(checkOf(() => K.p.save({ visibility: { story: 'everyone' } })) === 'profile_bad', 'save: a visibility not one of the three → profile_bad');
  const av = K.p.avatarOf(jpeg(3000));
  ok(av.type === 'image/jpeg' && av.size === 3000 && checkOf(() => K.p.avatarOf(jpeg(25 * 1024))) === 'profile_asset', 'avatarOf: a preview ≤ 24 KB, else profile_asset');
  const cov = K.p.putAsset(jpeg(200 * 1024), 'image/jpeg');
  let p = K.p.save({ name: 'k', about: 'Roaster in Leipzig. **Arabica** only.', links: [{ label: 'Shop', url: 'https://shop.example' }], avatar: av, cover: cov,
    visibility: { profile: 'public', story: 'contacts', haves: 'public', wants: 'private' } });
  ok(p.rev === 1 && p.did === K.did && p.name === 'k' && p.cover.sha256 === cov.sha256 && PR.checkProfile(p) && statSync(K.p.paths.profile).isFile(), 'save: rev 1, <identity>.profile.json written, checked');
  ok((statSync(K.p.paths.state).mode & 0o777) === 0o600 || !existsSync(K.p.paths.state), 'the state file is 0600');
  ok(checkOf(() => K.p.save({ cover: { sha256: H(5), size: 10, type: 'image/jpeg' } })) === 'profile_asset', 'a cover naming a file not here: profile_asset');

  // ---- the story: vis at most the story's, caps, files
  ok(checkOf(() => K.p.post({ text: 'x', vis: 'public' })) === 'story_vis', 'a post wider than the story\'s setting (contacts): story_vis');
  ok(checkOf(() => K.p.post({ text: 'x'.repeat(2001) })) === 'story_text', 'a post over 2,000 characters: story_text');
  const ph = K.p.photoOf(jpeg(100 * 1024), jpeg(4000), 'image/jpeg');
  ok(ph.sha256 === createHash('sha256').update(jpeg(100 * 1024)).digest('hex') && ph.preview.sha256 === ph.sha256 && ph.size === 100 * 1024, 'photoOf: the full file by hash, its preview inline naming it');
  ok(checkOf(() => K.p.photoOf(jpeg(600 * 1024), jpeg(4000), 'image/jpeg')) === 'profile_asset', 'a photo over 512 KB: profile_asset');
  ok(checkOf(() => K.p.clipOf(new Uint8Array(1000).fill(1), 'video/mp4', 21)) === 'profile_asset', 'a clip over 20 s: profile_asset');
  const clip = K.p.clipOf(new Uint8Array(3000).fill(1), 'video/mp4', 12);
  const s1 = K.p.post({ text: 'First roast of the week. **Ethiopia**.', photos: [ph], clip });
  ok(s1.new && s1.entry.vis === 'contacts' && s1.story_rev === 1 && K.p.stories()[0].entry.id === s1.entry.id && K.p.profile().story.count === 1, 'post: signed, newest first, the story\'s own setting by default; the profile\'s count follows');
  const s2 = K.p.post({ text: 'Only me sees this.', vis: 'private' });
  const e1 = K.p.post({ id: s1.entry.id, text: 'First roast of the week. **Ethiopia**, edited.', photos: [ph], clip });
  ok(e1.entry.rev === 2 && e1.entry.id === s1.entry.id && !e1.new && e1.story_rev === 2 && K.p.stories().map((x) => x.entry.id).join() === [s2.entry.id, s1.entry.id].join(), 'an edit keeps the id, raises rev, keeps its place');

  // the files cap (32 MB) and the entries cap (500)
  {
    const T = make(agent('cap'));
    let got = 'accepted';
    for (let i = 0; i < 17 && got === 'accepted'; i++) got = checkOf(() => T.p.putAsset(new Uint8Array(2 * 1024 * 1024).fill(i + 1), 'video/mp4'));
    ok(got === 'profile_asset', 'files: at most 32 MB per profile');
    T.p.save({ name: 't' });
    const it = (i) => ({ entry: { v: PR.STORY_V, did: T.did, id: `t${String(i).padStart(4, '0')}`, rev: 1, iat: now, text: 'x', photos: [], clip: null, vis: 'contacts' }, statement: 'x', at: now });
    writeFileSync(T.p.paths.story, JSON.stringify(Array.from({ length: 500 }, (_, i) => it(i))));
    ok(checkOf(() => T.p.post({ text: 'one more' })) === 'story_full', 'the 501st post: story_full');
  }

  // ---- what each audience is answered: a hidden part as absent, the same bytes as none
  {
    const pub = (x) => canonicalize(x);
    E.p.save({ name: 'e', visibility: { profile: 'public', story: 'public', haves: 'public', wants: 'public' } });
    ok(pub(K.p.answerFor('wants', 'public')) === pub(E.p.answerFor('wants', 'public')) && pub(K.p.answerFor('wants', 'contacts')) === pub(E.p.answerFor('wants', 'contacts')), 'wants private: answered exactly as an identity that has none');
    ok(pub(K.p.answerFor('story', 'public')) === pub(E.p.answerFor('story', 'public')), 'story contacts-only, to a stranger: the same as an empty story');
    ok(K.p.answerFor('story', 'contacts').entries.length === 1 && K.p.answerFor('story', 'contacts').total === 1, 'to a contact: the contacts post, never the Only me one');
    const v = K.p.answerFor('profile', 'public').profile;
    ok(v.story.count === 0 && v.story.latest === null && !('visibility' in v), 'the profile a stranger gets: no visibility, a story count of what it may see (0)');
    ok(K.p.answerFor('profile', 'contacts').profile.story.count === 1, 'the profile a contact gets: count 1');
    const want = [ph.sha256, clip.sha256, cov.sha256];
    ok(pub(K.p.answerFor('story', 'public', { want })) === pub({ v: PR.ANSWER_V, part: 'story', assets: K.p.answerFor('story', 'public', { want }).assets }) && K.p.answerFor('story', 'public', { want }).assets.map((x) => x.sha256).join() === cov.sha256,
      'files to a stranger: the public cover only, never a contacts post\'s photo or clip');
    ok(K.p.answerFor('story', 'contacts', { want }).assets.length === 3, 'files to a contact: the photo, the clip and the cover');
    const Z = make(agent('zero'));
    Z.p.save({ name: 'z', visibility: { profile: 'private', story: 'private', haves: 'private', wants: 'private' } });
    const Z2 = make(agent('zero2'));
    ok(pub(Z.p.answerFor('profile', 'public')) === pub(Z2.p.answerFor('profile', 'public')) && Z.p.answerFor('profile', 'public').profile === null, 'a private profile: answered as no profile at all');
  }

  // ---- reach: the pointer row on the market's ask topic, the market unpublished
  K.m.setup({ name: 'Rösterei k', country: 'DE', currency: 'EUR', lang: 'en', hours: null });
  K.m.addEntry({ id: 'coffee', kind: 'offer', cat: '50201706', title: 'Coffee, roasted, 1 kg', gross: '1890', vat_rate: 7, unit: 'piece' });
  K.m.addEntry({ id: 'nails', kind: 'want', cat: '31162000', title: 'Nails, 50 mm', gross_max: '2500', unit: 'kg' });
  ok(K.m.status().published === false, 'the market is not published');
  let pb = await K.p.publish();
  ok(pb.published && pb.row?.exp > now + 29 * DAY && pb.error === null, 'publish: one pointer row, 30 days', JSON.stringify(pb));
  ok(await K.p.locate(K.did) === null, 'not found while no carrier of k holds the ask topic');
  await K.c.start(); K.m.attach();
  ok(await until(() => K.p.status().held), 'the started carrier holds the market\'s ask topic for the profile alone');
  ok(await until(async () => (await S.p.locate(K.did)) === K.m.market().ask), 'found by its DID\'s hash');

  // a stranger: the profile and haves (public), an empty story (contacts), no wants (private)
  await S.c.start(); await A.c.start(); await X.c.start();
  let v = await S.p.view(K.did);
  ok(v.online && v.profile?.name === 'k' && v.profile.story.count === 0 && v.contact === false && v.words.split(' ').length === 4, 'a stranger asks the profile: verified, the story counted 0', JSON.stringify(v).slice(0, 300));
  ok(v.created === CREATED, 'the identity\'s age (a badge the viewer computes): its genesis, from the signed chain', v.created);
  v = await S.p.view(K.did, { part: 'story' });
  ok(v.online && v.entries.length === 0 && v.total === 0, 'a stranger asks the story (contacts): none');
  v = await S.p.view(K.did, { part: 'haves' });
  ok(v.online && v.body?.entries.length === 1 && v.body.entries[0].id === 'coffee' && v.body.ask === K.m.market().ask && v.body.seller.currency === 'EUR', 'a stranger asks the haves (public): the offers with the catalog\'s ask topic and seller');
  v = await S.p.view(K.did, { part: 'wants' });
  ok(v.online && v.body === null, 'a stranger asks the wants (private): absent');
  ok(K.events.filter((e) => e.type === 'profile_ask' && e.did === S.did).length === 4, 'the publisher saw the stranger\'s DID ask each time');

  // a contact: the story too; still no wants
  v = await A.p.view(K.did, { part: 'story' });
  ok(v.online && v.entries.length === 1 && v.entries[0].entry.text.endsWith('edited.') && v.total === 1 && v.contact === true, 'a paired contact asks the story: the contacts post (not the Only me one)');
  v = await A.p.view(K.did, { part: 'wants' });
  ok(v.body === null, 'a contact asks the wants (private): absent too');

  // files by hash, checked
  const f = await A.p.fetch(K.did, [ph.sha256, clip.sha256]);
  ok(f.assets.length === 2 && f.missing.length === 0 && Buffer.from(A.p.asset(ph.sha256)).equals(Buffer.from(jpeg(100 * 1024))) && f.assets.find((x) => x.sha256 === clip.sha256).type === 'video/mp4', 'a contact fetches the photo and the clip by hash: the same bytes, their types');
  ok(await failure(() => S.p.fetch(K.did, [ph.sha256])) === 'profile_asset', 'a stranger cannot name a file it was never shown');

  // blocked: dropped silently, as offline
  K.m.block(X.did);
  v = await X.p.view(K.did, { part: 'story', ms: 2500 });
  ok(v.offline && v.entries.length === 0 && K.events.some((e) => e.type === 'profile_dropped' && e.check === 'profile_blocked'), 'a blocked contact: its ask dropped, nothing answered', JSON.stringify(v));
  // Blocked in the chat (forgotten: never to pair again): dropped too, not served as a stranger.
  await Z.c.start();
  v = await Z.p.view(K.did, { part: 'story' });
  ok(v.online && v.entries.length === 1, 'zoe, a contact: the story');
  await K.c.forget(Z.did);
  const drops = K.events.filter((e) => e.check === 'profile_blocked').length;
  v = await Z.p.view(K.did, { part: 'profile', fresh: true, ms: 2500 });
  ok(v.online === false && K.events.filter((e) => e.check === 'profile_blocked').length === drops + 1, 'a contact blocked in the chat (forgotten): its asks dropped, not answered as a stranger', JSON.stringify(v).slice(0, 200));
  await Z.c.stop();

  // ---- marks: to the contacts that read them, silently; the ring until opened
  await K.c.inbox(); await A.c.inbox();
  const before = A.c.peek().length;
  const s3 = K.p.post({ text: 'New beans in.' });
  const marked = await K.p.mark('story');
  ok(marked === 1, 'a story posted: one mark, to ana (she asked a part); none to xavier or zoe (blocked) or strangers', marked);
  // A started carrier keeps what it reads for its reader (the page's inbox), as any message.
  const got = await until(() => A.c.peek().some((m) => m.label === PR.MARK_LABEL), 15000);
  const mk = A.c.peek().find((m) => m.label === PR.MARK_LABEL);
    ok(got && mk.from === K.did && mk.content.story_rev === 3 && Object.keys(mk.content).sort().join() === 'rev,story_rev', 'the mark arrives: label sigelo-profile-mark/0, {rev, story_rev}', JSON.stringify(mk));
  ok(A.p.takeMark(mk) === true && A.p.takeMark({ label: 'x' }) === false && A.p.ring(K.did) === true && A.p.rings().join() === K.did, 'taken as a mark (the page keeps it out of the chat): the ring shows');
  ok(A.c.peek().length - before === 1 && !A.c.peek().some((m) => m.label === '' && JSON.stringify(m.content).includes('story_rev')), 'no other message came with it');
  A.p.opened(K.did);
  ok(A.p.ring(K.did) === false, 'opened: the ring goes');
  v = await A.p.view(K.did, { part: 'story', fresh: true });
  ok(v.entries[0].entry.id === s3.entry.id && v.total === 2, 'the new post first');
  K.p.remove(s3.entry.id);
  v = await A.p.view(K.did, { part: 'story', fresh: true });
  ok(v.total === 1 && !v.entries.some((x) => x.entry.id === s3.entry.id), 'a deleted post vanishes at the next ask');

  // Blocked in the chat (store.mjs blocked, the contact kept): no contacts reader, no mark sent; unblocked, as before.
  K.c.setBlocked(A.did, true);
  const dropsA = K.events.filter((e) => e.check === 'profile_blocked').length;
  v = await A.p.view(K.did, { part: 'story', fresh: true, ms: 2500 });
  ok(v.online === false && K.events.filter((e) => e.check === 'profile_blocked').length === dropsA + 1, 'ana blocked in the chat (still a contact): her ask dropped as blocked, no contacts part', JSON.stringify(v).slice(0, 200));
  ok(await K.p.mark('story') === 0, 'a story mark: none to ana while she is blocked');
  K.c.setBlocked(A.did, false);
  v = await A.p.view(K.did, { part: 'story', fresh: true });
  ok(v.online && v.total === 1 && v.contact === true, 'unblocked: her ask answered as a contact\'s again');

  // ---- offline: the contact's copy, said so
  await K.c.stop();
  ok(await until(async () => (await A.p.locate(K.did)) === null), 'k\'s carrier stopped: not found');
  v = await A.p.view(K.did, { part: 'story', fresh: true });
  ok(v.offline && v.copy && v.entries.length === 1 && v.at > 0, 'offline: the copy kept here, with when it was asked', JSON.stringify(v).slice(0, 200));
  v = await S.p.view(agent('nobody').did);
  ok(v.offline && !v.copy && v.profile === null, 'nobody kept and offline: nothing, said so');

  // ---- keep: a stranger's public profile asked again at the next day's round
  await K.c.start(); K.m.attach();
  ok(await until(async () => (await S.p.locate(K.did)) !== null), 'k online again');
  S.p.keep(K.did);
  ok(S.p.kept().length === 1 && S.p.kept()[0].name === 'k' && S.p.kept()[0].new === false, 'kept: listed with its name');
  const asks0 = K.events.filter((e) => e.type === 'profile_ask' && e.did === S.did).length;
  now += DAY;
  K.p.save({ visibility: { story: 'public' } });
  K.p.post({ text: 'A public post.', vis: 'public' });
  const r = await S.p.round();
  ok(r.asked === 1 && K.events.filter((e) => e.type === 'profile_ask' && e.did === S.did).length === asks0 + 1, 'the next day\'s round asks the kept profile again (the publisher sees that DID)', JSON.stringify(r));
  ok(S.p.kept()[0].new === true, 'a newer post: the "new" dot');
  S.p.opened(K.did);
  ok(S.p.kept()[0].new === false, 'opened: the dot goes');
  ok((await S.p.round()).asked === 0, 'once a day only');
  S.p.forget(K.did);
  ok(S.p.kept().length === 0, 'Forget: gone from the list');

  // ---- all private: the row goes
  K.p.save({ visibility: { profile: 'private', story: 'private', haves: 'private', wants: 'private' } });
  pb = await K.p.publish();
  ok(pb.row === null && await until(async () => (await S.p.locate(K.did)) === null), 'every part Only me: the pointer row deleted, not found');
  // the market's unpublish never takes the profile's row
  K.p.save({ visibility: { profile: 'public' } });
  await K.p.publish();
  await K.m.unpublish();
  ok(await until(async () => (await S.p.locate(K.did)) !== null), 'the market unpublished: the profile still found');

  for (const x of [K, A, S, X]) await x.c.stop();
} finally {
  await relay.close?.();
  rmSync(dir, { recursive: true, force: true });
}
report();
console.log(`ALL PASS (${count})`);
process.exit(0);
