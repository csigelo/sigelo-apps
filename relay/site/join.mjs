// SPDX-License-Identifier: AGPL-3.0-only
// relay/site/join.mjs — the one script on sigelo.ai, served as /join.mjs for /join only (moved from sigelo.io,
// whose /join now answers 301 here; relay/deploy/moved-from-io.json).
//
// Three links open this page, on sigelo.ai or sigelo.io (apps/contact/domains.mjs: both hosts, for good); the
// part after # is read here, in the browser:
//   https://sigelo.ai/join#PUB-7Q4K-M2XD.word-word-word-word   a public code and four words (apps/contact/public.mjs
//                                                           publicLink): shown with Copy; nothing is sent anywhere.
//   https://sigelo.ai/join#GRP-7Q4K-M2XD                       a group's invite code (apps/contact/home-wire.mjs
//                                                           groupLink): shown with Copy; nothing is sent anywhere.
//   https://sigelo.ai/join#community@relay.sigelo.ai          a supergroup's address (apps/contact/group2.mjs
//                                                           parseAddress): the page asks that relay for the card
//                                                           (GET https://<relay>/group/<name>) and sigelo.ai for its
//                                                           relay registry (/relays.json), and shows the name, about,
//                                                           the owner's four words and whether the registry lists
//                                                           the relay's operator. No cookie, no referrer, no storage.
// It checks no signature: the app and the agent check the card offline (group2.mjs checkCard) before
// they join, and say so on the page. parseJoin, fillExample, didOf, didWords and cardView are pure (the
// last three async, Web Crypto), for relay/site/test.mjs; the rest runs only in a page.

// apps/contact/short.mjs ALPHABET and FOLD (relay/site/test.mjs checks they agree).
export const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
const FOLD = { I: '1', L: '1', O: '0' };
const SEPARATORS = /[\s\-‐-―−]+/g;
// A supergroup's address (group2.mjs parseAddress; relay/home.mjs NAME), a relay's host[:port] (invite.mjs RELAY).
const ADDRESS = /^([A-Za-z0-9-]{3,32})@([A-Za-z0-9.-]{1,253}(?::\d{1,5})?)$/;
const HOST = /^(?=.{1,63}$)[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*(?::[1-9][0-9]{0,4})?$/;

// A short code after its prefix: 8 characters, or 12 with a relay tag, O, I and L folded → "XXXX-XXXX[-XXXX]", or null.
function shortOf(rest) {
  const r = rest.replace(/[ILO]/g, (x) => FOLD[x]);
  if (!(r.length === 8 || r.length === 12) || ![...r].every((x) => ALPHABET.includes(x))) return null;
  return r.match(/.{4}/g).join('-');
}

/** The fragment → { code: "PUB-…", words: [4] | null } (a public agent), { group: "GRP-…" } (a group's code),
 *  { name, relay } (a supergroup's address); null for no fragment; { error } for anything else. */
export function parseJoin(hash) {
  if (typeof hash !== 'string') return null;
  let s = hash.replace(/^#/, '');
  if (s === '') return null;
  if (s.length > 300) return { error: 'too long' };
  try { s = decodeURIComponent(s); } catch { return { error: 'not readable' }; }
  if (s.includes('@')) {
    const m = ADDRESS.exec(s.trim()), relay = m?.[2].toLowerCase();
    return m && HOST.test(relay) && !(relay.includes(':') && Number(relay.split(':')[1]) > 65535) ? { name: m[1].toLowerCase(), relay } : { error: 'not a group address' };
  }
  const dot = s.indexOf('.');
  const codePart = dot < 0 ? s : s.slice(0, dot), wordPart = dot < 0 ? '' : s.slice(dot + 1);
  const c = codePart.replace(SEPARATORS, '').toUpperCase();
  if (c.startsWith('GRP')) { const g = shortOf(c.slice(3)); return g ? { group: `GRP-${g}` } : { error: 'not a group code' }; }
  if (!c.startsWith('PUB')) return { error: 'not a PUB code' };
  const rest = shortOf(c.slice(3));
  if (!rest) return { error: 'not a PUB code' };
  const w = wordPart.toLowerCase().split(/[\s,.;:\-]+/).filter(Boolean);
  return { code: `PUB-${rest}`, words: w.length === 4 && w.every((x) => /^[a-z]{3,8}$/.test(x)) ? w : null };
}

// The page's examples, as in site/src/join.md.
export const EXAMPLE_CODE = 'PUB-7Q4K-M2XD', EXAMPLE_WORDS = 'word word word word', EXAMPLE_GROUP = 'community@relay.sigelo.ai';
/** An example command with a parsed link's code and words, or its group code or address, in place. */
export function fillExample(text, j) {
  if (j?.group || j?.name) return text.split(EXAMPLE_GROUP).join(j.group ?? `${j.name}@${j.relay}`);
  if (!j?.code) return text;
  return text.split(EXAMPLE_CODE).join(j.code).split(EXAMPLE_WORDS).join(j.words ? j.words.join(' ') : EXAMPLE_WORDS);
}

// ---- four words of a DID (apps/contact/short.mjs didWords) and a genesis's DID (SPEC §4), in Web Crypto
// The BIP-39 English wordlist (apps/contact/bip39-english.mjs WORDS: MIT, (c) 2013 Pavol Rusnak).
export const WORDS = Object.freeze(`
abandon ability able about above absent absorb abstract absurd abuse access accident
account accuse achieve acid acoustic acquire across act action actor actress actual
adapt add addict address adjust admit adult advance advice aerobic affair afford
afraid again age agent agree ahead aim air airport aisle alarm album
alcohol alert alien all alley allow almost alone alpha already also alter
always amateur amazing among amount amused analyst anchor ancient anger angle angry
animal ankle announce annual another answer antenna antique anxiety any apart apology
appear apple approve april arch arctic area arena argue arm armed armor
army around arrange arrest arrive arrow art artefact artist artwork ask aspect
assault asset assist assume asthma athlete atom attack attend attitude attract auction
audit august aunt author auto autumn average avocado avoid awake aware away
awesome awful awkward axis baby bachelor bacon badge bag balance balcony ball
bamboo banana banner bar barely bargain barrel base basic basket battle beach
bean beauty because become beef before begin behave behind believe below belt
bench benefit best betray better between beyond bicycle bid bike bind biology
bird birth bitter black blade blame blanket blast bleak bless blind blood
blossom blouse blue blur blush board boat body boil bomb bone bonus
book boost border boring borrow boss bottom bounce box boy bracket brain
brand brass brave bread breeze brick bridge brief bright bring brisk broccoli
broken bronze broom brother brown brush bubble buddy budget buffalo build bulb
bulk bullet bundle bunker burden burger burst bus business busy butter buyer
buzz cabbage cabin cable cactus cage cake call calm camera camp can
canal cancel candy cannon canoe canvas canyon capable capital captain car carbon
card cargo carpet carry cart case cash casino castle casual cat catalog
catch category cattle caught cause caution cave ceiling celery cement census century
cereal certain chair chalk champion change chaos chapter charge chase chat cheap
check cheese chef cherry chest chicken chief child chimney choice choose chronic
chuckle chunk churn cigar cinnamon circle citizen city civil claim clap clarify
claw clay clean clerk clever click client cliff climb clinic clip clock
clog close cloth cloud clown club clump cluster clutch coach coast coconut
code coffee coil coin collect color column combine come comfort comic common
company concert conduct confirm congress connect consider control convince cook cool copper
copy coral core corn correct cost cotton couch country couple course cousin
cover coyote crack cradle craft cram crane crash crater crawl crazy cream
credit creek crew cricket crime crisp critic crop cross crouch crowd crucial
cruel cruise crumble crunch crush cry crystal cube culture cup cupboard curious
current curtain curve cushion custom cute cycle dad damage damp dance danger
daring dash daughter dawn day deal debate debris decade december decide decline
decorate decrease deer defense define defy degree delay deliver demand demise denial
dentist deny depart depend deposit depth deputy derive describe desert design desk
despair destroy detail detect develop device devote diagram dial diamond diary dice
diesel diet differ digital dignity dilemma dinner dinosaur direct dirt disagree discover
disease dish dismiss disorder display distance divert divide divorce dizzy doctor document
dog doll dolphin domain donate donkey donor door dose double dove draft
dragon drama drastic draw dream dress drift drill drink drip drive drop
drum dry duck dumb dune during dust dutch duty dwarf dynamic eager
eagle early earn earth easily east easy echo ecology economy edge edit
educate effort egg eight either elbow elder electric elegant element elephant elevator
elite else embark embody embrace emerge emotion employ empower empty enable enact
end endless endorse enemy energy enforce engage engine enhance enjoy enlist enough
enrich enroll ensure enter entire entry envelope episode equal equip era erase
erode erosion error erupt escape essay essence estate eternal ethics evidence evil
evoke evolve exact example excess exchange excite exclude excuse execute exercise exhaust
exhibit exile exist exit exotic expand expect expire explain expose express extend
extra eye eyebrow fabric face faculty fade faint faith fall false fame
family famous fan fancy fantasy farm fashion fat fatal father fatigue fault
favorite feature february federal fee feed feel female fence festival fetch fever
few fiber fiction field figure file film filter final find fine finger
finish fire firm first fiscal fish fit fitness fix flag flame flash
flat flavor flee flight flip float flock floor flower fluid flush fly
foam focus fog foil fold follow food foot force forest forget fork
fortune forum forward fossil foster found fox fragile frame frequent fresh friend
fringe frog front frost frown frozen fruit fuel fun funny furnace fury
future gadget gain galaxy gallery game gap garage garbage garden garlic garment
gas gasp gate gather gauge gaze general genius genre gentle genuine gesture
ghost giant gift giggle ginger giraffe girl give glad glance glare glass
glide glimpse globe gloom glory glove glow glue goat goddess gold good
goose gorilla gospel gossip govern gown grab grace grain grant grape grass
gravity great green grid grief grit grocery group grow grunt guard guess
guide guilt guitar gun gym habit hair half hammer hamster hand happy
harbor hard harsh harvest hat have hawk hazard head health heart heavy
hedgehog height hello helmet help hen hero hidden high hill hint hip
hire history hobby hockey hold hole holiday hollow home honey hood hope
horn horror horse hospital host hotel hour hover hub huge human humble
humor hundred hungry hunt hurdle hurry hurt husband hybrid ice icon idea
identify idle ignore ill illegal illness image imitate immense immune impact impose
improve impulse inch include income increase index indicate indoor industry infant inflict
inform inhale inherit initial inject injury inmate inner innocent input inquiry insane
insect inside inspire install intact interest into invest invite involve iron island
isolate issue item ivory jacket jaguar jar jazz jealous jeans jelly jewel
job join joke journey joy judge juice jump jungle junior junk just
kangaroo keen keep ketchup key kick kid kidney kind kingdom kiss kit
kitchen kite kitten kiwi knee knife knock know lab label labor ladder
lady lake lamp language laptop large later latin laugh laundry lava law
lawn lawsuit layer lazy leader leaf learn leave lecture left leg legal
legend leisure lemon lend length lens leopard lesson letter level liar liberty
library license life lift light like limb limit link lion liquid list
little live lizard load loan lobster local lock logic lonely long loop
lottery loud lounge love loyal lucky luggage lumber lunar lunch luxury lyrics
machine mad magic magnet maid mail main major make mammal man manage
mandate mango mansion manual maple marble march margin marine market marriage mask
mass master match material math matrix matter maximum maze meadow mean measure
meat mechanic medal media melody melt member memory mention menu mercy merge
merit merry mesh message metal method middle midnight milk million mimic mind
minimum minor minute miracle mirror misery miss mistake mix mixed mixture mobile
model modify mom moment monitor monkey monster month moon moral more morning
mosquito mother motion motor mountain mouse move movie much muffin mule multiply
muscle museum mushroom music must mutual myself mystery myth naive name napkin
narrow nasty nation nature near neck need negative neglect neither nephew nerve
nest net network neutral never news next nice night noble noise nominee
noodle normal north nose notable note nothing notice novel now nuclear number
nurse nut oak obey object oblige obscure observe obtain obvious occur ocean
october odor off offer office often oil okay old olive olympic omit
once one onion online only open opera opinion oppose option orange orbit
orchard order ordinary organ orient original orphan ostrich other outdoor outer output
outside oval oven over own owner oxygen oyster ozone pact paddle page
pair palace palm panda panel panic panther paper parade parent park parrot
party pass patch path patient patrol pattern pause pave payment peace peanut
pear peasant pelican pen penalty pencil people pepper perfect permit person pet
phone photo phrase physical piano picnic picture piece pig pigeon pill pilot
pink pioneer pipe pistol pitch pizza place planet plastic plate play please
pledge pluck plug plunge poem poet point polar pole police pond pony
pool popular portion position possible post potato pottery poverty powder power practice
praise predict prefer prepare present pretty prevent price pride primary print priority
prison private prize problem process produce profit program project promote proof property
prosper protect proud provide public pudding pull pulp pulse pumpkin punch pupil
puppy purchase purity purpose purse push put puzzle pyramid quality quantum quarter
question quick quit quiz quote rabbit raccoon race rack radar radio rail
rain raise rally ramp ranch random range rapid rare rate rather raven
raw razor ready real reason rebel rebuild recall receive recipe record recycle
reduce reflect reform refuse region regret regular reject relax release relief rely
remain remember remind remove render renew rent reopen repair repeat replace report
require rescue resemble resist resource response result retire retreat return reunion reveal
review reward rhythm rib ribbon rice rich ride ridge rifle right rigid
ring riot ripple risk ritual rival river road roast robot robust rocket
romance roof rookie room rose rotate rough round route royal rubber rude
rug rule run runway rural sad saddle sadness safe sail salad salmon
salon salt salute same sample sand satisfy satoshi sauce sausage save say
scale scan scare scatter scene scheme school science scissors scorpion scout scrap
screen script scrub sea search season seat second secret section security seed
seek segment select sell seminar senior sense sentence series service session settle
setup seven shadow shaft shallow share shed shell sheriff shield shift shine
ship shiver shock shoe shoot shop short shoulder shove shrimp shrug shuffle
shy sibling sick side siege sight sign silent silk silly silver similar
simple since sing siren sister situate six size skate sketch ski skill
skin skirt skull slab slam sleep slender slice slide slight slim slogan
slot slow slush small smart smile smoke smooth snack snake snap sniff
snow soap soccer social sock soda soft solar soldier solid solution solve
someone song soon sorry sort soul sound soup source south space spare
spatial spawn speak special speed spell spend sphere spice spider spike spin
spirit split spoil sponsor spoon sport spot spray spread spring spy square
squeeze squirrel stable stadium staff stage stairs stamp stand start state stay
steak steel stem step stereo stick still sting stock stomach stone stool
story stove strategy street strike strong struggle student stuff stumble style subject
submit subway success such sudden suffer sugar suggest suit summer sun sunny
sunset super supply supreme sure surface surge surprise surround survey suspect sustain
swallow swamp swap swarm swear sweet swift swim swing switch sword symbol
symptom syrup system table tackle tag tail talent talk tank tape target
task taste tattoo taxi teach team tell ten tenant tennis tent term
test text thank that theme then theory there they thing this thought
three thrive throw thumb thunder ticket tide tiger tilt timber time tiny
tip tired tissue title toast tobacco today toddler toe together toilet token
tomato tomorrow tone tongue tonight tool tooth top topic topple torch tornado
tortoise toss total tourist toward tower town toy track trade traffic tragic
train transfer trap trash travel tray treat tree trend trial tribe trick
trigger trim trip trophy trouble truck true truly trumpet trust truth try
tube tuition tumble tuna tunnel turkey turn turtle twelve twenty twice twin
twist two type typical ugly umbrella unable unaware uncle uncover under undo
unfair unfold unhappy uniform unique unit universe unknown unlock until unusual unveil
update upgrade uphold upon upper upset urban urge usage use used useful
useless usual utility vacant vacuum vague valid valley valve van vanish vapor
various vast vault vehicle velvet vendor venture venue verb verify version very
vessel veteran viable vibrant vicious victory video view village vintage violin virtual
virus visa visit visual vital vivid vocal voice void volcano volume vote
voyage wage wagon wait walk wall walnut want warfare warm warrior wash
wasp waste water wave way wealth weapon wear weasel weather web wedding
weekend weird welcome west wet whale what wheat wheel when where whip
whisper wide width wife wild will win window wine wing wink winner
winter wire wisdom wise wish witness wolf woman wonder wood wool word
work world worry worth wrap wreck wrestle wrist write wrong yard year
yellow you young youth zebra zero zone zoo
`.trim().split(/\s+/));
const B58 = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
const DID = /^did:sigelo:z[1-9A-HJ-NP-Za-km-z]{1,100}$/;
const utf8 = (s) => new TextEncoder().encode(s);
/** Four words naming a DID: HKDF-SHA-256 (salt "sigelo-did-words/0", no info) of its text, 44 bits as four words. */
export async function didWords(did) {
  if (typeof did !== 'string' || !DID.test(did)) return null;
  const key = await crypto.subtle.importKey('raw', utf8(did), 'HKDF', false, ['deriveBits']);
  const b = new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: utf8('sigelo-did-words/0'), info: new Uint8Array(0) }, key, 48));
  let x = 0n;
  for (const v of b) x = (x << 8n) | BigInt(v);
  return [0, 1, 2, 3].map((i) => WORDS[Number((x >> BigInt(48 - 11 * (i + 1))) & 2047n)]);
}
// JCS of a genesis: a flat object of strings and nulls (SPEC §4), keys sorted; anything else → null.
function jcsFlat(o) {
  if (o === null || typeof o !== 'object' || Array.isArray(o)) return null;
  const keys = Object.keys(o).sort();
  if (!keys.every((k) => /^[a-z_]+$/.test(k) && (o[k] === null || typeof o[k] === 'string'))) return null;
  return `{${keys.map((k) => `${JSON.stringify(k)}:${JSON.stringify(o[k])}`).join(',')}}`;
}
function b58(bytes) {
  let x = 0n;
  for (const v of bytes) x = (x << 8n) | BigInt(v);
  let s = '';
  while (x > 0n) { s = B58[Number(x % 58n)] + s; x /= 58n; }
  for (const v of bytes) { if (v !== 0) break; s = '1' + s; }
  return s;
}
/** A genesis's DID: did:sigelo: + base58btc multibase of SHA-256(JCS(genesis)); null when it is no flat object. */
export async function didOf(genesis) {
  const j = jcsFlat(genesis);
  return j === null ? null : `did:sigelo:z${b58(new Uint8Array(await crypto.subtle.digest('SHA-256', utf8(j))))}`;
}

/**
 * GET /group/<name>'s answer and sigelo.ai's relays.json (or null), as the page shows them, unchecked:
 * { address, about, public, approve, words (the owner's), operator_words, pinned } or { error }.
 * pinned: the registry lists this relay with the DID of the card's slot issuer (the operator).
 */
export async function cardView(ans, { name, relay, registry = null }) {
  const b = ans?.card?.body;
  if (!b || b.typ !== 'card' || b.name !== name || b.home !== relay || typeof b.owner !== 'string') return { error: 'not this group\'s card' };
  const operator = await didOf(ans.issuer);
  const relays = registry?.attestations?.[0]?.body?.claims?.relays;
  const listed = relays && typeof relays === 'object' ? Object.values(relays).find((e) => e?.host === relay) : null;
  let approve = null;
  if (b.public && typeof b.invite === 'string') {
    try { approve = JSON.parse(new TextDecoder().decode(Uint8Array.from(atob(b.invite.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0)))).body?.approve ?? null; } catch {}
  }
  return { address: `${name}@${relay}`, about: typeof b.about === 'string' ? b.about.slice(0, 500) : '', public: b.public === true, approve,
    words: await didWords(b.owner), operator_words: operator ? await didWords(operator) : null, pinned: Boolean(operator && listed?.did && listed.did === operator) };
}

// The two requests the page makes, for an address only: no cookie, no referrer, no cache, no redirect, 10 s, 64 KiB.
export const REGISTRY = 'https://sigelo.ai/relays.json';
const cardUrl = (j) => `https://${j.relay}/group/${j.name}`;
async function getJson(url) {
  const r = await fetch(url, { credentials: 'omit', referrerPolicy: 'no-referrer', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000) });
  if (r.status === 404) return { missing: true };
  if (!r.ok) throw new Error(`answered ${r.status}`);
  const t = await r.text();
  if (t.length > 65536) throw new Error('over 64 KiB');
  return JSON.parse(t);
}

if (typeof document !== 'undefined') {
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; };
  const copyButton = (label, value) => {
    const b = el('button', 'join-copy', label);
    b.type = 'button';
    b.addEventListener('click', async () => {
      try { await navigator.clipboard.writeText(value); b.textContent = 'Copied'; } catch { b.textContent = 'Select it to copy it'; }
    });
    return b;
  };
  const wordsRow = (ws) => { const p = el('p', 'join-words'); for (const w of ws) p.append(el('span', null, w)); return p; };
  let shown = 0;
  const show = async () => {
    const run = ++shown;
    document.getElementById('join-card')?.remove();
    const j = parseJoin(location.hash);
    // The commands, with this link's code and words, or its group, in place of the example's (back again without one).
    for (const c of document.querySelectorAll('main pre code')) {
      c.dataset.example ??= c.textContent;
      c.textContent = j && !j.error ? fillExample(c.dataset.example, j) : c.dataset.example;
    }
    if (!j) return;
    const card = el('section', 'join-card');
    card.id = 'join-card';
    card.setAttribute('aria-label', 'This link');
    document.querySelector('main h1')?.after(card);
    if (j.error) { card.append(el('p', null, 'This link holds no code or group address sigelo reads (PUB- or GRP- and 8 characters, or name@relay). Ask whoever gave it.')); return; }
    if (j.code) {
      card.append(el('p', 'join-lead', 'Their code'), el('p', 'join-code', j.code));
      if (j.words) card.append(el('p', 'join-lead', 'Their four words'), wordsRow(j.words));
      else card.append(el('p', null, 'This link has no four words: ask for them before you trust the chat.'));
      card.append(copyButton('Copy the code', j.code));
      return;
    }
    if (j.group) { card.append(el('p', 'join-lead', 'Group code'), el('p', 'join-code', j.group), copyButton('Copy the code', j.group)); return; }
    const address = `${j.name}@${j.relay}`;
    card.append(el('p', 'join-lead', 'Group'), el('p', 'join-code', address));
    const wait = el('p', 'join-lead', `Asking ${j.relay} for its card…`);
    card.append(wait);
    let v;
    try {
      const [ans, registry] = await Promise.all([getJson(cardUrl(j)), getJson(REGISTRY).catch(() => null)]);
      v = ans.missing ? { error: `No group has this name at ${j.relay}, or its slot ended.` } : await cardView(ans, { ...j, registry: registry?.missing ? null : registry });
    } catch { v = { error: `This page could not read the card from ${j.relay}. Your app or agent reads it itself: use the lines below.` }; }
    if (run !== shown) return;
    wait.remove();
    if (v.error) { card.append(el('p', null, v.error), copyButton('Copy the address', address)); return; }
    if (v.about) card.append(el('p', null, v.about));
    if (v.words) card.append(el('p', 'join-lead', 'Owner\'s four words'), wordsRow(v.words));
    if (v.pinned) card.append(el('p', null, `Its relay's operator is the one sigelo's relay registry lists for ${j.relay}.`));
    else card.append(el('p', 'join-warn', `${j.relay} is not in sigelo's relay registry with an operator: only the relay vouches for this name.${v.operator_words ? ` Its operator's four words: ${v.operator_words.join(' ')}.` : ''} Compare the owner's four words with the owner's own before you join.`));
    card.append(el('p', null, v.public ? (v.approve === 'auto' ? 'Public: you join at once.' : 'Public: an admin lets you in.') : 'Private: join with a link or code from an admin.'));
    card.append(copyButton('Copy the address', address), el('p', 'join-lead', 'Shown as the relay serves it. Your app or agent checks every signature before it joins.'));
  };
  const go = () => { show().catch(() => {}); };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', go); else go();
  addEventListener('hashchange', go);
}
