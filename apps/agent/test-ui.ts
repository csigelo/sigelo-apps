// SPDX-License-Identifier: AGPL-3.0-only
// sigelo-agent ui (sigelo-agent-ui.ts, UI-API.md).
//   node test-ui.ts   (the end-to-end part SKIPs without relay/ and its node_modules)
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { did } from 'sigelo';
import { agentIdentitySeed, keeperRoot, newRoot, rootFromMnemonic } from 'sigelo/dist/keys.js';
import { load } from './sigelo-agent.ts';
import { CLI, done, hasRelay, NO_RELAY, ok, posixModes, startTestRelay, tmpHome } from './test-helpers.ts';

// ── ui: the human's page (sigelo-agent-ui.ts, UI-API.md) ───────────────────────────────────
// The HTTP layer first, with no relay reachable: token, Host, Origin, CSP, no cookie, the pid lock,
// a path in the agents' directory refused, the files 0600. Then the CLI's first run (no identity: it
// points to keeper --from-words, which makes it from the words) and a refusal of a session verb while
// the page holds the file. Then, against the in-process relay the contact tests use (SKIP without
// relay/), two pages pair by short code, check the words and talk both ways, and one enrols a local
// agent (worker 0 of its keeper root, its old contacts warned of) and pairs with it.
{
  const ui = await import('./sigelo-agent-ui.ts');
  const { request } = await import('node:http');
  const H = tmpHome('ui');
  const agentsDir = join(H, 'agents'), humanDir = join(H, 'human');
  mkdirSync(agentsDir, { mode: 0o700 }); mkdirSync(humanDir, { mode: 0o700 });
  const human = join(humanDir, 'me.local.json');
  const unreachable = { relay: 'relay.test', endpoints: { 'relay.test': { mqtt: 'mqtt://127.0.0.1:1', http: 'http://127.0.0.1:1' } } };
  // The human's identity: the root identity of their words (keeper --from-words, sigelo-agent-enrol.ts).
  const fromWords = (file: string, words = newRoot()) => spawnSync('node', [CLI, 'keeper', '--from-words', '--identity', file], { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME: H }, input: words, encoding: 'utf8' });
  fromWords(human);
  type Res = { status: number; headers: Record<string, string | string[] | undefined>; body: string };
  const http = (port: number, method: string, path: string, headers: Record<string, string>, body?: unknown): Promise<Res> => new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, method, path, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (res) => {
      let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: b }));
    });
    r.on('error', reject);
    r.end(body === undefined ? undefined : JSON.stringify(body));
  });
  const page = await ui.startUi({ identity: human, agents: agentsDir, carrier: unreachable });
  const P = page.port, T = { 'X-Sigelo-Token': page.token }, W = { ...T, Origin: `http://127.0.0.1:${P}`, 'Content-Type': 'application/json' };
  ok('ui: binds 127.0.0.1, a random port, a 128-bit token in the fragment', page.url === `http://127.0.0.1:${P}/#t=${page.token}` && /^[0-9a-f]{32}$/.test(page.token));
  const root = await http(P, 'GET', '/', {});
  ok('ui: the page itself needs no token; CSP default-src \'self\', nosniff, no-referrer, no cookie',
    root.status === 200 && String(root.headers['content-security-policy']).startsWith("default-src 'self'") && root.headers['x-content-type-options'] === 'nosniff'
      && root.headers['referrer-policy'] === 'no-referrer' && root.headers['set-cookie'] === undefined && root.body.includes('/ui.js'), JSON.stringify(root.headers));
  const js = await http(P, 'GET', '/ui.js', {});
  // Languages (design/localization.md, i18n/README.md): a language file beside ui.js, never the tests' fixture; the keys check.
  const enJ = await http(P, 'GET', '/i18n/en.json', {}), fixJ = await http(P, 'GET', '/i18n/test.json', {}), badJ = await http(P, 'GET', '/i18n/..%2fui.json', {});
  ok('ui: /i18n/<tag>.json served as JSON beside ui.js; the fixture (test.json) and anything else under /i18n/ not',
    enJ.status === 200 && String(enJ.headers['content-type']).startsWith('application/json') && JSON.parse(enJ.body).lang === 'en' && fixJ.status === 404 && badJ.status === 404);
  const i18nCheck = spawnSync(process.execPath, [join(import.meta.dirname, 'i18n', 'check.mjs')], { encoding: 'utf8' });
  ok('i18n/check.mjs: every key of ui.js and the welcome in every language file, {names} kept, plurals complete, under the cap', i18nCheck.status === 0 && /^ALL PASS i18n/m.test(i18nCheck.stdout), `${i18nCheck.stdout}${i18nCheck.stderr}`.slice(-600));
  // L2: German and Spanish, drafts until a person reviews them: served beside ui.js like any language, in no Settings list
  // (not in LANGS), every key there, the glossary held. A draft's gap is a note, never a refusal; a shipped one is refused.
  {
    const C = await import(pathToFileURL(join(import.meta.dirname, 'i18n', 'check.mjs')).href);
    const I18N = join(import.meta.dirname, 'i18n'), r = C.check();
    const deJ = await http(P, 'GET', '/i18n/de.json', {}), esJ = await http(P, 'GET', '/i18n/es.json', {});
    const de = JSON.parse(readFileSync(join(I18N, 'de.json'), 'utf8')), es = JSON.parse(readFileSync(join(I18N, 'es.json'), 'utf8'));
    ok('ui: /i18n/de.json and /i18n/es.json served; neither in ui.js LANGS (drafts: no Settings row, no APK copy)',
      deJ.status === 200 && esJ.status === 200 && !r.shipped.some(([x]: [string]) => x === 'de' || x === 'es'));
    const plurals = [...r.keys].filter(([, v]) => v === 'plural').map(([k]) => k);
    ok('i18n: de and es: their own names, ltr, not reviewed, every key of the key list, de one/other and es one/many/other for each plural',
      de.name === 'Deutsch' && es.name === 'Español' && de.dir === 'ltr' && es.dir === 'ltr' && de.reviewed === false && es.reviewed === false
        && [...r.keys.keys()].every((k) => Object.hasOwn(de.strings, k) && Object.hasOwn(es.strings, k))
        && plurals.every((k) => ['one', 'other'].every((c) => typeof de.strings[k][c] === 'string') && ['one', 'many', 'other'].every((c) => typeof es.strings[k][c] === 'string')),
      `${r.missing.de?.length} de and ${r.missing.es?.length} es keys missing`);
    const rev = (tag: string) => JSON.parse(readFileSync(join(I18N, 'review', `${tag}.json`), 'utf8')) as { flags: { key: string; why: string[] }[] };
    // a flag on a key the app dropped since is the check's note (the reviewer skips it), not a refusal
    const gone = (tag: string) => rev(tag).flags.filter((x) => !r.keys.has(x.key)).length;
    ok('i18n: a review file per draft, every flag with a key and a reason; one on a key dropped since is the check\'s note',
      ['de', 'es'].every((tag) => rev(tag).flags.length > 0 && rev(tag).flags.every((x) => typeof x.key === 'string' && x.why.length > 0)
        && (gone(tag) === 0 || r.notes.some((n: string) => n.startsWith(`i18n/review/${tag}.json: ${gone(tag)} flags`)))));
    // the glossary against the relay site, and a translation against the glossary
    const g = JSON.parse(readFileSync(join(I18N, 'glossary.json'), 'utf8'));
    const wrongQuotes = { ...g, langs: { ...g.langs, de: { ...g.langs.de, quotes: ['"', '"'] } } };
    const notOnSite = { ...g, terms: [...g.terms, { en: 'x', de: 'Kopplungsschlüsselbund', es: 'x', site: true }] };
    ok('i18n/glossary.json: its quotes are the relay site\'s (build.mjs GLOSSARY), its terms marked site the site\'s words; another quote or word refused',
      C.glossaryRefusals(g).length === 0 && C.glossaryRefusals(wrongQuotes).some((w: string) => /de: quotes/.test(w)) && C.glossaryRefusals(notOnSite).some((w: string) => /Kopplungsschlüsselbund/.test(w)));
    ok('i18n: a translation dropping Monero, with straight quotes, or "AI" in Spanish refused; one keeping them passes',
      C.termRefusals(g, 'de', 'Pay in Monero', 'Mit Geld zahlen').length === 1 && C.termRefusals(g, 'de', 'Choose "Yes"', 'Wählen Sie "Ja"').length === 1
        && C.termRefusals(g, 'es', 'Ask the AI', 'Pregunta a la AI').length === 1 && C.termRefusals(g, 'de', 'Pay in Monero', 'In Monero zahlen').length === 0);
    // a copy: a new key in ui.js → the drafts stale, the key a note (--stale lists it); de in LANGS → refused until complete,
    // current, reviewed and without review flags
    const T = join(tmpHome('i18n'), 'i18n'), src = join(T, 'ui.js');
    mkdirSync(join(T, 'review'), { recursive: true });
    for (const f of ['en.json', 'test.json', 'de.json', 'es.json', 'glossary.json', 'review/de.json', 'review/es.json']) writeFileSync(join(T, f), readFileSync(join(I18N, f)));
    const ui0 = readFileSync(join(import.meta.dirname, 'ui.js'), 'utf8'), welcome = join(import.meta.dirname, '..', 'web', 'welcome.mjs');
    writeFileSync(src, `${ui0}\nt('A sentence added after the draft');\n`);
    const r1 = C.check({ dir: T, sources: [src, welcome, ...C.SOURCES.slice(2)] });
    ok('i18n: a key added after the drafts: they are stale, the key shows in English, a note and no refusal (en.json and test.json are refused until --write)',
      r1.missing.de.length === r.missing.de.length + 1 && r1.missing.de.includes('A sentence added after the draft') && r1.notes.some((n: string) => /i18n\/de\.json: stale/.test(n))
        && r1.fails.length > 0 && r1.fails.every((f: string) => /i18n\/(en|test)\.json/.test(f)), r1.fails.join('\n'));
    writeFileSync(src, ui0.replace("const LANGS = [['en', 'English', 'ltr']];", "const LANGS = [['en', 'English', 'ltr'], ['de', 'Deutsch', 'ltr']];"));
    const r2 = C.check({ dir: T, sources: [src, welcome, ...C.SOURCES.slice(2)] });
    ok('i18n: de in LANGS while a draft: refused, not reviewed and its review flags left',
      r2.fails.some((f: string) => /de\.json: in ui\.js LANGS but not reviewed/.test(f)) && r2.fails.some((f: string) => /review flags left/.test(f)), r2.fails.join('\n'));
    const longest = C.longest(de.strings, r.keys, 20);
    ok('i18n/check.mjs --lengths: the 20 strings of de longest against their English, for the reviewer', longest.length === 20 && longest[0][2] >= longest[19][2]);
    console.log(`  i18n: de ${Object.keys(de.strings).length} keys, ${rev('de').flags.length} review flags; es ${Object.keys(es.strings).length} keys, ${rev('es').flags.length} review flags; de longest ${longest.slice(0, 3).map((x: [string, unknown, number]) => `${x[2].toFixed(1)}x ${JSON.stringify(x[0])}`).join(', ')}`);
  }
  ok('ui: ui.js served, with the token read from the fragment and sent as X-Sigelo-Token, text by textContent only',
    js.status === 200 && js.body.includes('X-Sigelo-Token') && !/innerHTML|outerHTML|insertAdjacentHTML|document\.write/.test(js.body));
  // The DOMAINS block (design/domains.md §5): exactly apps/contact/domains.mjs uiBlock(), and the readers built from it
  // take a join link on sigelo.ai and on sigelo.io (bare, .html, .md), nothing else; writers keep sigelo.io until D-D.
  {
    const D = await import(pathToFileURL(join(import.meta.dirname, '..', 'contact', 'domains.mjs')).href);
    const block = js.body.match(D.UI_BLOCK_RE)?.[0];
    const DOMAINS = new Function(`${block}\nreturn DOMAINS;`)() as { JOIN_PREFIX: string; JOIN_HOSTS: string[]; WRITE: Record<string, string>; PAGES: Record<string, string> };
    const GRP_LINK = new RegExp(`^${DOMAINS.JOIN_PREFIX}(?:GRP[-\\s]|[A-Za-z0-9-]{3,32}@)`, 'i');
    const good = ['https://sigelo.ai/join#GRP-7Q4K-M2XD', 'https://sigelo.io/join#GRP-7Q4K-M2XD', 'https://sigelo.ai/join.html#community@relay.sigelo.ai', 'https://SIGELO.AI/join.md#GRP 7Q4K'];
    const bad = ['https://sigelo.com/join#GRP-7Q4K-M2XD', 'http://sigelo.ai/join#GRP-7Q4K-M2XD', 'https://evil.sigelo.ai.example/join#GRP-7Q4K-M2XD', 'https://sigelo.ai/joinx#GRP-7Q4K-M2XD', 'https://sigelo.ai/join#PUB-7Q4K-M2XD'];
    ok('ui.js: the DOMAINS block is apps/contact/domains.mjs uiBlock(), byte for byte; group links read on sigelo.ai and sigelo.io, written with sigelo.io until the writers flip',
      block === D.uiBlock() && good.every((u) => GRP_LINK.test(u)) && !bad.some((u) => GRP_LINK.test(u)) && DOMAINS.JOIN_HOSTS.join() === 'sigelo.ai,sigelo.io'
      && DOMAINS.WRITE['join'] === 'sigelo.io' && D.linkFor('pair') === `https://${DOMAINS.WRITE['pair']}${DOMAINS.PAGES['pair']}`
      && js.body.includes('const PAIR_HOW = linkFor(\'pair\'), ENROL_HOW = linkFor(\'enrol\');') && js.body.includes('const JOIN_RE = GRP_LINK;') && !/sigelo\\\.io\\\/join/.test(js.body), String(block).slice(0, 200));
  }
  // Pay with another Monero app (no wallet in this page: GET /api/wallet where "none"; MARKET.md "Paying without a wallet
  // on this phone"): the block's URI and checks run here as ui.js has them; the screens drawn over a where-none fixture
  // in apps/web/test-web.mjs. The monero: URI: the address, tx_amount in XMR (no trailing zeros), tx_description encoded.
  {
    const block = js.body.match(/\/\/ HAND-OFF BEGIN[^\n]*\n([\s\S]*?)\n\s*\/\/ HAND-OFF END/)?.[1] ?? '';
    const X = new Function(`${block}\nreturn { TXID_RE, PROOF_RE, xmrPlain, handoffUri };`)() as { TXID_RE: RegExp; PROOF_RE: RegExp; xmrPlain: (a: string) => string; handoffUri: (addr: string, atomic: string, desc?: string) => string };
    const MON = '8AzDTrwu2ByNkoeGgo6qsZ74EGxYSEHWtHW1ESHASN5JM3ySgMoNrvDZo4E2j5QyWnRCv6T8aiKnMTAtWgxLFLaK1RGmbrw';
    const u1 = X.handoffUri(MON, '252000000000', 'Invoice INV-000007'), u2 = X.handoffUri(MON, '1000000000000', 'Ana: rent & café?'), q2 = new URL(u2.replace(/^monero:/, 'monero://x/'));
    ok('ui.js pay-other: the monero: URI names the address, tx_amount in XMR (0.252, 1, 0.000000000001), tx_description percent-encoded (an invoice number, a name with ": & é ?")',
      u1 === `monero:${MON}?tx_amount=0.252&tx_description=Invoice%20INV-000007` && u2 === `monero:${MON}?tx_amount=1&tx_description=Ana%3A%20rent%20%26%20caf%C3%A9%3F`
        && q2.searchParams.get('tx_description') === 'Ana: rent & café?' && q2.searchParams.get('tx_amount') === '1' && X.xmrPlain('1') === '0.000000000001' && X.xmrPlain('120000000000000') === '120'
        && X.handoffUri(MON, '5000000000') === `monero:${MON}?tx_amount=0.005`, `${u1} ${u2}`);
    const hex = 'ab'.repeat(32);
    ok('ui.js pay-other: a transaction id is 64 hex digits; the optional proof a tx key (64 hex digits, more for additional keys) or an OutProof/InProof; anything else refused before it is told',
      X.TXID_RE.test(hex) && X.TXID_RE.test(hex.toUpperCase()) && !X.TXID_RE.test(hex.slice(1)) && !X.TXID_RE.test(`${hex.slice(1)}g`) && !X.TXID_RE.test(` ${hex}`)
        && X.PROOF_RE.test(hex) && X.PROOF_RE.test(hex + hex) && X.PROOF_RE.test(`OutProofV2${'Lbt3fWb8iE7S5TdRrV1QZ1yS4wq1ns6Y2cH7Lx3'}`) && X.PROOF_RE.test(`InProofV1${'a'.repeat(40)}`)
        && !X.PROOF_RE.test(hex.slice(2)) && !X.PROOF_RE.test('OutProofV2 short') && !X.PROOF_RE.test('my tx key') && !X.PROOF_RE.test(`OutProofV2${'0'.repeat(40)}`));
    ok('ui.js pay-other: offered where GET /api/wallet says where "none" or the Wallet is off (the invoice card, a chat\'s Pay, a refund the seller pays, Send\'s contacts), told by the claim, Mark refunded or the chat',
      js.body.includes("screen('pay-other'") && js.body.includes("const noWalletHere = () => S.where === 'none';") && js.body.includes("away ? btn(t('Pay {amount} with another Monero app', { amount: gross }), () => payOther(i, c, o)")
        && js.body.includes('mo && !PAID[`refund-${inv.nonce}`] ? (handOff()') && js.body.includes('const handOff = () => noWalletHere() || !walletOn();') && js.body.includes("away = handOff();") && js.body.includes("if (!walletReady() && v?.where === 'none') {") && js.body.includes("if (!walletReady() && v?.where === 'none' && !agentTo) {")
        && js.body.includes("backend.call('POST', `/api/market/invoices/${p.nonce}/claim`, { method: 'monero', ref, ...(proof && { proof }) })") && js.body.includes("backend.call('POST', `/api/market/orders/${p.order}/refunded`, { method: 'monero', ref })")
        && js.body.includes("h('a', { class: 'btn pri', href: uri, 'data-pay-other-open': '' }") && js.body.includes("btn(t('Copy address'), () => copy(p.addr)), btn(t('Copy amount'), () => copy(amountX))") && js.body.includes('qrBox(uri)')
        && js.body.includes("t('Told them: paid by Monero · waiting for their confirmation')") && !js.body.includes("t('Use the computer\\'s page: its Wallet shows your balance"));
  }
  ok('ui: no token → 403', (await http(P, 'GET', '/api/state', {})).status === 403);
  ok('ui: a wrong token → 403', (await http(P, 'GET', '/api/state', { 'X-Sigelo-Token': '0'.repeat(32) })).status === 403);
  const st = await http(P, 'GET', '/api/state', T);
  ok('ui: the token → 200, the state as JSON, no cookie', st.status === 200 && (JSON.parse(st.body) as { me: { relay: string } }).me.relay === 'relay.test' && st.headers['set-cookie'] === undefined, st.body.slice(0, 200));
  ok('ui: another Host (DNS rebinding) → 403, even with the token and for the page', (await http(P, 'GET', '/api/state', { ...T, Host: `evil.example:${P}` })).status === 403
    && (await http(P, 'GET', '/', { Host: `evil.example:${P}` })).status === 403);
  ok('ui: a write without Origin → 403', (await http(P, 'POST', '/api/sync', { ...T, 'Content-Type': 'application/json' }, {})).status === 403);
  ok('ui: a write from another Origin → 403', (await http(P, 'POST', '/api/sync', { ...W, Origin: 'http://evil.example' }, {})).status === 403);
  const pre = await http(P, 'OPTIONS', '/api/sync', { Origin: 'http://evil.example', 'Access-Control-Request-Headers': 'x-sigelo-token' });
  ok('ui: a CORS preflight is never granted', pre.status === 403 && pre.headers['access-control-allow-origin'] === undefined);
  const cleared = await http(P, 'POST', '/api/history/clear', W, {});
  ok('ui: a write with the token, its Origin and JSON → 200', cleared.status === 200, cleared.body);
  ok('ui: an unknown contact → 404 not_contact', (await http(P, 'POST', '/api/send', W, { to: 'did:sigelo:zNope', text: 'x' })).body.includes('not_contact'));
  // The Controls card (relay controls' four words, confirmed here as in the terminal): none pending here.
  const ctl0 = await http(P, 'GET', '/api/controls', T), ctlNo = await http(P, 'POST', '/api/controls/confirm', W, { name: 'phone', match: true });
  const ctlBad = await http(P, 'POST', '/api/controls/confirm', W, { name: 'phone', match: 'yes' }), ctlTok = await http(P, 'GET', '/api/controls', {});
  ok('ui controls: GET /api/controls → {pending: []}; confirm of no pending control → 404 control_unknown; match not a boolean → 400; no token → 403',
    ctl0.status === 200 && JSON.parse(ctl0.body).pending.length === 0 && ctlNo.status === 404 && JSON.parse(ctlNo.body).error.check === 'control_unknown' && ctlBad.status === 400 && ctlTok.status === 403, ctl0.body + ctlNo.body);
  ok('ui.js: a control to confirm under Requests (the four words, Confirm / Refuse → POST /api/controls/confirm), a pushed state cut short ("The newest … are shown", "Show all" → full=1), a linked contact\'s message marked',
    js.body.includes('wants to control this computer') && js.body.includes('/api/controls/confirm') && js.body.includes("btn(t('Confirm')") && js.body.includes("btn(t('Refuse')")
    && js.body.includes("The newest {kept} of each list are shown.', { kept: cut.kept })") && js.body.includes("btn(t('Show all')") && js.body.includes('full=1') && js.body.includes("m.link ? h('span', { class: 'help' }, t('Introduced: {purpose}', { purpose: m.link.purpose })"));
  // The Market (design/market.md §5; test-web.mjs drives every screen in a DOM): opt-in per identity in Settings, the tab, the
  // editor, the setup, the notice before the first Publish, Search, an entry, requests; a PUT or DELETE sends its body here too.
  ok('ui.js: the Market screens (tab, editor, setup, search, entry, requests, Settings → Market) over /api/market/*, the notice from its route, PUT and DELETE with a body',
    ['market', 'market-edit', 'market-setup', 'market-search', 'market-entry', 'market-requests', 'set-market'].every((x) => js.body.includes(`screen('${x}'`))
    && js.body.includes("backend.call('GET', '/api/market/notice')") && js.body.includes("'/api/market/notice/ack'") && js.body.includes("'/api/market/requests/answer'")
    && js.body.includes("...(method !== 'GET' && { body: JSON.stringify(body ?? {}) })"));
  // Market M2: Matches today (the daily match's cards, Talk, Dismiss, Check now) and Who sees this per listing in the editor.
  ok('ui.js: Matches today over /api/market/matches (dismiss, scan), Talk to the request sheet; the editor\'s Who sees this (Everyone, My contacts, Only me) with the profile\'s words, sent as vis',
    js.body.includes("backend.call('GET', '/api/market/matches')") && js.body.includes("'/api/market/matches/dismiss'") && js.body.includes("'/api/market/matches/scan'")
    && js.body.includes("btn(t('Talk'), () => requestSheet(mt.ask, res)") && js.body.includes("['contacts', t.k('My contacts')], ['private', t.k('Only me')]") && js.body.includes('help.textContent = visHelp(el.value)')
    && js.body.includes('vis: E.vis };'));
  // Hidden and Not my criteria (MARKET.md "Hidden"): a card's ⋯ or hold and an entry's ⋯; Settings → Market → Hidden undoes.
  ok('ui.js: Hidden over /api/market/hidden (POST, DELETE, GET), the card\'s ⋯ and hold, Not my criteria through PUT /api/market/entries/:id and /taxonomy?under=',
    js.body.includes("backend.call('POST', '/api/market/hidden'") && js.body.includes("backend.call('DELETE', '/api/market/hidden'") && js.body.includes("backend.call('GET', '/api/market/hidden')")
    && js.body.includes('() => matchMenu(mt));') && js.body.includes("screen('market-hidden'") && js.body.includes('/api/market/taxonomy?under=') && js.body.includes("backend.call('PUT', `/api/market/entries/${want.id}`, b)"));
  // Contact requests in a home group (apps/contact/GROUPS.md "Contact requests"; test-web.mjs walks them): Request contact in a
  // member's sheet (a tap or a long press) and a message's, POST /api/groups/<gid>/request, the requests read as one inbox with
  // the Market's (kind group) in Requests whether the Market is on or not, the group's requests setting; the route by its gid.
  const gcReq = await http(P, 'POST', `/api/groups/${'f'.repeat(32)}/request`, W, { member: 'did:sigelo:zNope' });
  ok('ui.js: Request contact (a member\'s sheet, held or tapped; a message\'s sheet) → POST /api/groups/<gid>/request; group requests in Requests (kind group); the requests setting; the route found by its gid (404 group_unknown)',
    js.body.includes("backend.call('POST', `/api/groups/${gid}/request`, { member: m.did })") && js.body.includes("return m.me ? el : holdOf(el, () => memberSheet(m));")
    && js.body.includes("if (canAskIn(g, m)) rows.unshift(askRow(g, gid, m));") && js.body.includes("askRow(g, gid, g.members.find((x) => x.did === m.from))")
    && js.body.includes("(a?.requests ?? []).filter((r) => r.kind === 'group')") && js.body.includes("cards.unshift(list(asks.map(groupAskRow)))") && js.body.includes("(v) => set('requests', v)")
    && gcReq.status === 404 && JSON.parse(gcReq.body).error?.check === 'group_unknown', `${gcReq.status} ${gcReq.body.slice(0, 200)}`);
  // The profile (design/profile.md §5; test-web.mjs drives every screen in a DOM): My profile, the story composer, a profile, Kept;
  // the entry points (Me, a contact's page and chat settings, the chat list's ring, a search result's seller), Stories in Notifications.
  ok('ui.js: the profile screens (My profile, a profile, Kept profiles, the story composer) over /api/profile*, the ring in Chats, Stories under Notifications (off)',
    ['my-profile', 'profile', 'profile-kept'].every((x) => js.body.includes(`screen('${x}'`)) && js.body.includes('function storySheet(') && js.body.includes("backend.call('PUT', '/api/profile'")
    && js.body.includes("'/api/profile/story'") && js.body.includes('/api/profile/view?did=') && js.body.includes("class: 'pf-ring'") && js.body.includes("'data-mk-seller': r.did")
    && js.body.includes("prefs.get(`stories-notify:${meKey()}`) === 'on'") && js.body.includes("t('Everyone also learns when this {v} is online.'"));
  // Jump to latest (0.1.19): the computer page serves the same ui.js as the phone and GTK (test-web.mjs drives it in a DOM).
  const css = await http(P, 'GET', '/ui.css', {});
  ok('ui.js: jump to latest in the chat and the group chat (a round button in the composer, the count, the view kept), its style served',
    (js.body.match(/jumpLatest\(\)/g) ?? []).length === 3 && (js.body.match(/J\.saw\(r\.messages/g) ?? []).length === 2 && js.body.includes("class: 'jump'") && js.body.includes('To the newest message')
    && css.status === 200 && css.body.includes('.composer .jump {') && css.body.includes('border-radius: 50%'), String((js.body.match(/jumpLatest\(\)/g) ?? []).length));
  // The composer the screen's own child in every chat (test-web.mjs plays its sticking per chat kind): in a group too, its @ chips
  // inside it; wrapped in a div of its own height, it scrolled away with the messages.
  ok('ui.js: the composer sits directly in the chat and the group chat screen (after: [C.el, …]), a group\'s @ chips in it, their style served',
    js.body.includes('after: [C.el, blockBar]') && js.body.includes('after: [C.el]') && js.body.includes('[RQ.el, GM.tray, chips]') && !js.body.includes("h('div', null, chips, C.el)")
    && css.body.includes('.composer .mentions {') && /\.composer \{ position: sticky; bottom: 0;/.test(css.body));
  // The in-app banner: the computer's page draws it too (test-web.mjs drives it in a DOM).
  ok('ui.js: a banner for a message in a chat not on the screen (its name and count, a tap opens it, gone after 4 s, none while locked), its style served',
    js.body.includes("class: 'inbanner'") && js.body.includes('bannerHere(\'chat\', c.did)') && js.body.includes('if (L.locked || CO.on) { S.leave?.(); S.leave = null; dropSheet(); bannerHide();') && js.body.includes('}, 4000);')
    && css.body.includes('.inbanner {') && css.body.includes('env(safe-area-inset-top)'));
  // Copy and Select text (the computer's page serves the same ui.js; test-web.mjs drives them in a DOM). A message's sheet
  // says Copy; "Copy text" is the reader's menu alone.
  ok('ui.js: a held message has Copy (the page\'s clipboard, else the shell\'s copy, else Select text) and Select text (a screen of its own, Copy all); a code block its own Copy; served with their style',
    (js.body.match(/copyRows\((m|x)\.text, after\)/g) ?? []).length === 2 && js.body.includes("title: t('Copy'), onclick: () => { const p = toClipboard(tx);") && js.body.includes("title: t('Select text')")
    && js.body.includes("screen('select-text'") && js.body.includes("btn(t('Copy all')") && js.body.includes("typeof SYS?.copy === 'function'") && js.body.includes("class: 'copycode'")
    && (js.body.match(/title: t\('Copy text'\)/g) ?? []).length === 1 && js.body.indexOf("title: t('Copy text')") > js.body.indexOf("screen('reader', {}") && css.body.includes('.seltext {') && /\.msg \.codeblock pre \{[^}]*overflow-x: auto;/.test(css.body));
  // With "Show message text" off (the default) the line is the count from 2 on, what the one message is (New message, Photo, …) at 1.
  ok('ui.js: one notification per chat with a count ("3 new messages", reset when the chat opens), not "New message" again at each',
    js.body.includes("const countLine = (n) => (n > 1 ? t.n(n, '{n} new message', '{n} new messages')") && js.body.includes(': n > 1 ? countLine(n) : kindLine(l));')
      && js.body.includes('noteLine(l, noteCount(tag, generalUnread(c)))') && js.body.includes('noteLine(tl, noteCount(tag, Number(tp.unread) || 0))') && js.body.includes('N.count.delete(tagOfChat(did, tid))') && js.body.includes('N.count.delete(tagOfGroup(gid))'));
  ok('ui.js: a browser tab (no bridge) uses the browser\'s Notification while hidden, asked from Settings → Notifications; the title carries the Chats count',
    js.body.includes("typeof LOCAL?.notify !== 'function' && !PROFILE_SHELL && !SHELL && !DESK && typeof globalThis.Notification === 'function'") && js.body.includes('WEB_NOTE.requestPermission')
      && js.body.includes('Notifications in this browser') && js.body.includes('if (!S.fatal) tabTitle();'));
  ok('ui.js: the Contacts tab (route agents, alias contacts and people): My agents, Contacts, Other agents, each folding (kept on this device) with its count, unread and empty state; one search over the three; its style served',
    js.body.includes("['agents', t.k('Contacts'), 'people']") && ["foldSec('mine', t('My agents')", "foldSec('people', t('Contacts')", "foldSec('theirs', t('Other agents')", "contacts-fold:", "'aria-expanded': String(!shut)", "'data-contacts-find': ''", "if (view === 'contacts' || view === 'people') { tab('agents'); return; }", "SCREENS.set('people', SCREENS.get('agents'))"].every((x) => js.body.includes(x))
    && !js.body.includes("screen('people', {}") && css.body.includes('.findbar {') && css.body.includes('.sec .sec-n {') && css.body.includes('.sec.fold {') && /\.sec\.fold \{[^}]*min-height: 44px/.test(css.body));
  ok('ui.js: a notification refused for want of the permission brings the card back once a session, pointing to the system setting',
    js.body.includes("if (e?.check === 'notify_permission') notifyOff();") && js.body.includes('N.offSaid = true; N.denied = \'off\';') && js.body.includes('Settings → Apps → Sigelo → Notifications'));
  // The keeper of this computer (UI-API.md "Keeper", sigelo-agent-spend.ts): a sigelo-spend directory registered on this host,
  // its policy read and written field by field, a pending request (signed by the keeper) approved with the human's key at the
  // keeper's own /approve (a stand-in that checks the signature as the keeper does), refused here, restart refused without systemd.
  {
    const { keygen, sign: sg, verifySig: vs, verify: vf, decodeKey } = await import('sigelo');
    const { encodeAddress } = await import('sigelo/dist/monero.js');
    const KD = join(H, 'keeper-dir'), REG = join(H, 'keepers.json');
    mkdirSync(KD, { mode: 0o700 });
    const kid = keygen({ recovery: 'sha256:' + '1'.repeat(64) }), agentId = keygen({ recovery: 'sha256:' + '2'.repeat(64) });
    const pt = (): Uint8Array => decodeKey(keygen({ recovery: 'sha256:' + '3'.repeat(64) }).key);
    const ADDR = encodeAddress({ net: 'stagenet', kind: 'standard', spend: pt(), view: pt() }), MAIN = encodeAddress({ net: 'mainnet', kind: 'standard', spend: pt(), view: pt() });
    const meDid = (JSON.parse((await http(P, 'GET', '/api/me', T)).body) as { did: string }).did;
    const policy = { net: 'stagenet', wallet: { rpc: 'http://127.0.0.1:38083/json_rpc', login: 'u:p' }, unlock_time: 0, priority: 1, approvers: [{ did: meDid }],
      agents: { scout: { account: 1, token_hash: 'sha256:' + 'a'.repeat(64), did: agentId.did, genesis: agentId.genesis, per_tx_max: '100000000000', per_period_max: '500000000000', period_seconds: 2592000,
        rate_per_minute: 3, approval_above: '20000000000', allow: [{ addr: ADDR, label: 'seat-hold' }] } } };
    writeFileSync(join(KD, 'policy.json'), JSON.stringify(policy), { mode: 0o600 });
    writeFileSync(join(KD, 'identity.json'), JSON.stringify({ v: 'sigelo/0', typ: 'bundle', genesis: kid.genesis, rotations: [], bindings: [], attestations: [], issuers: [] }));
    const t0 = Math.floor(Date.now() / 1000), NONCE = 'ab'.repeat(16);
    const body = { v: 'sigelo/0', typ: 'spend-approval', keeper: kid.did, net: 'stagenet', agent: agentId.did, ref: 'r1', to: ADDR, amount: '30000000000', purpose: 'seat-hold service', nonce: NONCE, iat: t0 - 60, exp: t0 + 3540 };
    const line = (entry: object, secret = kid.secret) => JSON.stringify({ entry, sig: sg(secret, entry) }) + '\n';
    const intent = { ts: t0 - 100, status: 'intent', request: { to: { addr: ADDR }, amount: '100000000000', agent: 'scout', purpose: 'x', ref: 'r0', fp: 'f' }, plan: {}, txid: 'aa', amount: '100000000000', fee: '20000000000' };
    const pending = { ts: t0 - 60, status: 'pending', request: { to: { addr: ADDR }, amount: '30000000000', agent: 'scout', purpose: 'seat-hold service', ref: 'r1', fp: 'f' }, plan: {}, txid: '', amount: '30000000000', fee: '0', approval_request: body };
    const forged = { ...pending, approval_request: { ...body, nonce: 'cd'.repeat(16) } };
    // A second request, refused at the keeper through the page (pass 4).
    const REFQ = { ...body, nonce: 'ef'.repeat(16), ref: 'r2', amount: '40000000000', purpose: 'a table' };
    const pending2 = { ...pending, ts: t0 - 30, request: { ...pending.request, ref: 'r2', amount: '40000000000', purpose: 'a table' }, amount: '40000000000', approval_request: REFQ };
    writeFileSync(join(KD, 'spend.log'), line(intent) + line({ ...intent, status: 'relayed' }) + line(pending) + line(forged, agentId.secret) + line(pending2), { mode: 0o600 });
    // The keeper's /approve, as service.ts checks it: the body is the pending one, the bundle verifies, the sig is its head key's.
    const got: { body?: Record<string, unknown>; ok?: boolean; url?: string; reason?: string }[] = [];
    const { createServer } = await import('node:http');
    const fake = createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
      const x = JSON.parse(b) as { body: Record<string, unknown>; sig: string; bundle: { genesis: { key: string } } };
      let good = false;
      // /refuse (0.1.15): the same body with typ spend-refusal, signed the same way, and the reason beside it.
      const want = req.url === '/refuse' ? { ...REFQ, typ: 'spend-refusal' } : body;
      try { good = (req.url === '/approve' || req.url === '/refuse') && req.headers.origin === undefined && JSON.stringify(x.body) === JSON.stringify(want) && vf(x.bundle as never, t0).did === meDid && vs(x.bundle.genesis.key, x.body, x.sig); } catch {}
      got.push({ body: x.body, ok: good, url: req.url, reason: (x as { reason?: string }).reason });
      res.writeHead(good ? 200 : 403, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(good ? { status: 'approved' } : { error: 'approval: no', code: 'approval' }));
    }); });
    await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()));
    const kport = (fake.address() as { port: number }).port;
    writeFileSync(join(KD, 'install.json'), JSON.stringify({ v: 1, net: 'stagenet', port: kport, systemd: false, units: [] }));
    const kj = async () => JSON.parse((await http(P, 'GET', '/api/keeper', T)).body) as Record<string, any>;
    const post = async (route: string, b: unknown) => { const r = await http(P, 'POST', `/api/keeper/${route}`, W, b); return { status: r.status, body: JSON.parse(r.body) as Record<string, any> }; };
    process.env['SIGELO_SPEND_REGISTRY'] = join(H, 'none.json');
    ok('ui keeper: no keeper registered on this computer → {state: "none"}', (await kj()).state === 'none');
    writeFileSync(REG, JSON.stringify({ keepers: [{ dir: KD, did: kid.did, genesis: kid.genesis }] }));
    process.env['SIGELO_SPEND_REGISTRY'] = REG;
    const k1 = await kj(), a1 = k1.agents?.[0], r1 = k1.requests ?? [];
    ok('ui keeper: GET /api/keeper → here: the keeper (its DID, me an approver, restart by hand), scout\'s caps and allowlist, 0.12 spent (amount + fee, once per tx), one request (the forged one left out)',
      k1.state === 'here' && k1.keepers[0].id === 'keeper-dir' && k1.keepers[0].did === kid.did && k1.keepers[0].me_approver === true && k1.keepers[0].restart.can === false
      && a1.name === 'scout' && a1.worker === null && a1.per_tx_max === '100000000000' && a1.approval_above === '20000000000' && a1.allow[0].kind === 'addr' && a1.allow[0].label === 'seat-hold'
      && a1.spent === '120000000000' && a1.remaining === '380000000000' && r1.length === 2 && r1.some((x: { nonce: string; amount: string; purpose: string }) => x.nonce === NONCE && x.amount === '30000000000' && x.purpose === 'seat-hold service'), JSON.stringify(k1).slice(0, 600));
    ok('ui keeper: GET /api/keeper → seen: the addresses spend.log names (paid by scout), for Who it may pay; live/refuse not known without its frozen copy',
      k1.keepers[0].seen?.[0]?.addr === ADDR && k1.keepers[0].seen[0].agent === 'scout' && k1.keepers[0].seen[0].paid === true && k1.keepers[0].live === null && k1.keepers[0].refuse === null, JSON.stringify(k1.keepers[0]).slice(0, 400));
    const bad = [await post('agent', { keeper: 'keeper-dir', agent: 'scout', per_tx_max: '0.5' }), await post('agent', { keeper: 'keeper-dir', agent: 'nobody', per_tx_max: '1' }),
      await post('agent', { keeper: 'keeper-dir', agent: 'scout', per_tx_max: '900000000000' }), await post('agent', { keeper: 'keeper-dir', agent: 'scout', allow: [{ addr: MAIN }] }),
      await post('agent', { keeper: 'keeper-dir', agent: 'scout', period_seconds: 12345 }), await post('agent', { keeper: 'nope', agent: 'scout', per_tx_max: '1' })];
    ok('ui keeper: writes checked as the keeper checks: not atomic → 400, unknown agent 404, per payment above the period 400 keeper_caps, a mainnet address 400 allow_addr, an odd period 400, unknown keeper 404; nothing written',
      bad.map((x) => `${x.status}${x.body.error.check === 'body' ? '' : ' ' + x.body.error.check}`).join() === '400,404 keeper_agent,400 keeper_caps,400 allow_addr,400,404 keeper_unknown'
      && readFileSync(join(KD, 'policy.json'), 'utf8') === JSON.stringify(policy), bad.map((x) => JSON.stringify(x.body)).join(' '));
    const sv = await post('agent', { keeper: 'keeper-dir', agent: 'scout', per_tx_max: '50000000000', per_period_max: '600000000000', period_seconds: 604800, rate_per_minute: 5, max_delegates: 1, approval_above: null, allow: [{ addr: ADDR, label: 'seat-hold' }, { issuer: meDid, ctx: 'sigelo-relay/operator' }] });
    const pol = JSON.parse(readFileSync(join(KD, 'policy.json'), 'utf8')) as typeof policy & { agents: { scout: Record<string, unknown> } };
    ok('ui keeper: POST /api/keeper/agent → the fields written, every other kept (token_hash, account, the wallet login), 0600; the answer says how to restart it',
      sv.status === 200 && sv.body.saved === true && /sigelo-spend serve .*policy\.json --port \d+/.test(sv.body.restart.command) && pol.agents.scout['per_tx_max'] === '50000000000' && pol.agents.scout['period_seconds'] === 604800
      && pol.agents.scout['rate_per_minute'] === 5 && pol.agents.scout['max_delegates'] === 1 && !('approval_above' in pol.agents.scout) && pol.agents.scout['token_hash'] === 'sha256:' + 'a'.repeat(64)
      && pol.wallet.login === 'u:p' && (pol.agents.scout['allow'] as unknown[]).length === 2 && (posixModes ? (statSync(join(KD, 'policy.json')).mode & 0o777) === 0o600 : true), JSON.stringify(sv.body));
    await post('agent', { keeper: 'keeper-dir', agent: 'scout', approval_above: '20000000000' });
    const noAppr = await post('approvers', { keeper: 'keeper-dir', me: false });
    ok('ui keeper: approvers emptied while scout asks above a limit → 409 keeper_approvers', noAppr.status === 409 && noAppr.body.error.check === 'keeper_approvers', JSON.stringify(noAppr.body));
    const ap = await post('approve', { keeper: 'keeper-dir', nonce: NONCE });
    ok('ui keeper: Approve → the pending body, signed by this identity\'s key with its bundle, posted to the keeper\'s /approve (no Origin) → {approved}',
      ap.status === 200 && ap.body.approved === true && got.length === 1 && got[0]!.ok === true, JSON.stringify(ap.body) + JSON.stringify(got));
    const forgedAp = await post('approve', { keeper: 'keeper-dir', nonce: 'cd'.repeat(16) });
    ok('ui keeper: a pending line the keeper did not sign is no request: 404 keeper_request, nothing signed', forgedAp.status === 404 && forgedAp.body.error.check === 'keeper_request' && got.length === 1);
    const rf = await post('refuse', { keeper: 'keeper-dir', nonce: 'ef'.repeat(16), reason: 'not this month' }), k2 = await kj();
    const sent = got.at(-1)!;
    ok('ui keeper: Refuse → the spend-refusal (typ spend-refusal, signed with this identity\'s key, the reason) posted to the keeper\'s /refuse → logged; kept here too: the request leaves the list; no contact to tell',
      rf.status === 200 && rf.body.refused === true && rf.body.logged === true && sent.url === '/refuse' && sent.ok === true && sent.reason === 'not this month' && rf.body.told === false
      && (k2.requests as { nonce: string }[]).every((x) => x.nonce !== 'ef'.repeat(16)), JSON.stringify([rf.body, sent]));
    const rs = await post('restart', { keeper: 'keeper-dir' });
    ok('ui keeper: Restart without a systemd user unit → 409 keeper_restart naming the command', rs.status === 409 && rs.body.error.check === 'keeper_restart' && rs.body.error.message.includes('sigelo-spend serve'));
    // The Owner's signed path (apps/keeper/README.md "The Owner"): a keeper that takes /policy
    // (its frozen copy says so) and a stand-in that checks the signature as policychange.ts does. The first save by file makes
    // this identity an owner; then every change is a policy-change signed here, the owner view gives the address (i, 0),
    // balance and incoming money; a change signed elsewhere is carried untouched and the keeper's refusal named.
    {
      const KD2 = join(H, 'keeper-owned'), REG2 = join(H, 'keepers2.json');
      mkdirSync(join(KD2, 'app', 'dist'), { recursive: true, mode: 0o700 });
      const kid2 = keygen({ recovery: 'sha256:' + '4'.repeat(64) }), other = keygen({ recovery: 'sha256:' + '5'.repeat(64) });
      const SUBADDR = encodeAddress({ net: 'stagenet', kind: 'subaddress', spend: pt(), view: pt() });
      const pol0 = { net: 'stagenet', wallet: { rpc: 'http://127.0.0.1:1/json_rpc' }, unlock_time: 0, priority: 1,
        agents: { scout: { account: 1, token_hash: 'sha256:' + 'b'.repeat(64), per_tx_max: '100000000000', per_period_max: '500000000000', period_seconds: 86400, rate_per_minute: 3, allow: [] } } };
      writeFileSync(join(KD2, 'policy.json'), JSON.stringify(pol0), { mode: 0o600 });
      writeFileSync(join(KD2, 'identity.json'), JSON.stringify({ v: 'sigelo/0', typ: 'bundle', genesis: kid2.genesis, rotations: [], bindings: [], attestations: [], issuers: [] }));
      writeFileSync(join(KD2, 'app', 'dist', 'service.js'), "// now in use for\nconst lane = [['POST /refuse', 1], ['POST /policy', 1]];\n");
      const seen2: { url?: string; raw: string; ok: boolean }[] = [];
      const fake2 = createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
        const x = JSON.parse(b) as { body: Record<string, any>; sig: string; bundle: { genesis: { key: string } } };
        let good = false;
        try { good = req.headers.origin === undefined && x.body.keeper === kid2.did && x.body.net === 'stagenet' && vf(x.bundle as never, t0).did === meDid && vs(x.bundle.genesis.key, x.body, x.sig); } catch {}
        seen2.push({ url: req.url, raw: b, ok: good });
        const send = (st: number, o: unknown) => { res.writeHead(st, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(o)); };
        if (!good) return send(403, { error: 'owner: not one of this keeper\'s owners', code: 'owner' });
        if (req.url === '/agents' && x.body.typ === 'owner-view') return send(200, { keeper: kid2.did, net: 'stagenet', owner: meDid, owners: [meDid],
          agents: [{ name: 'scout', account: 1, address: SUBADDR, balance: '250000000000', unlocked_balance: '200000000000', paused: false, incoming: [{ ts: t0 - 600, amount: '250000000000', txid: 'c3'.repeat(32), status: 'received', index: 0 }] }] });
        if (req.url === '/policy' && x.body.typ === 'policy-change') return send(200, { status: 'changed', agent: x.body.agent, by: meDid, nonce: x.body.nonce, policy: { ...x.body.set } });
        return send(404, { error: 'route: no', code: 'route' });
      }); });
      await new Promise<void>((r) => fake2.listen(0, '127.0.0.1', () => r()));
      writeFileSync(join(KD2, 'install.json'), JSON.stringify({ v: 1, net: 'stagenet', port: (fake2.address() as { port: number }).port, systemd: false, units: [], app: join(KD2, 'app', 'dist', 'cli.js') }));
      writeFileSync(REG2, JSON.stringify({ keepers: [{ dir: KD2, did: kid2.did, genesis: kid2.genesis }] }));
      process.env['SIGELO_SPEND_REGISTRY'] = REG2;
      const kk = { keeper: 'keeper-owned', agent: 'scout' };
      const k0 = await kj();
      ok('ui owner: a keeper that takes /policy, this identity not an owner yet: policy true, me_owner false; Wallet off: no address asked',
        k0.keepers?.[0]?.policy === true && k0.keepers[0].me_owner === false && k0.agents[0].address === null && k0.agents[0].paused === false && seen2.length === 0, JSON.stringify(k0).slice(0, 500));
      const s1 = await post('agent', { ...kk, per_tx_max: '90000000000' }), p1 = JSON.parse(readFileSync(join(KD2, 'policy.json'), 'utf8'));
      const meOrig = (JSON.parse((await http(P, 'GET', '/api/me', T)).body) as { original: string }).original;
      ok('ui owner: the first save goes to the file (not an owner) and makes this identity an owner: its original DID in owners',
        s1.status === 200 && s1.body.signed === false && p1.agents.scout.per_tx_max === '90000000000' && JSON.stringify(p1.owners) === JSON.stringify([{ did: meOrig }]) && seen2.length === 0, JSON.stringify(s1.body));
      await http(P, 'POST', '/api/settings', W, { wallet: true });
      const k1o = await kj(), a1o = k1o.agents?.[0];
      ok('ui owner: Wallet on, an owner: GET /api/keeper asks the keeper\'s /agents, signed by this identity: the address (i, 0), balance, incoming',
        k1o.keepers[0].me_owner === true && a1o.address === SUBADDR && a1o.balance === '250000000000' && a1o.incoming[0].amount === '250000000000' && seen2.at(-1)?.url === '/agents' && seen2.at(-1)?.ok === true, JSON.stringify(a1o));
      const ps = await post('agent', { ...kk, paused: true }), sent2 = JSON.parse(seen2.at(-1)!.raw) as { body: Record<string, any> };
      ok('ui owner: Pause → a policy-change signed by this identity at the keeper\'s /policy {set: {paused: true}}; the file untouched',
        ps.status === 200 && ps.body.signed === true && ps.body.policy.paused === true && seen2.at(-1)?.url === '/policy' && seen2.at(-1)?.ok === true
        && sent2.body.typ === 'policy-change' && sent2.body.agent === 'scout' && JSON.stringify(sent2.body.set) === '{"paused":true}' && sent2.body.exp - sent2.body.iat === 300
        && !('paused' in JSON.parse(readFileSync(join(KD2, 'policy.json'), 'utf8')).agents.scout), JSON.stringify(ps.body));
      const rs2 = await post('agent', { ...kk, per_tx_max: '120000000000', per_period_max: '600000000000', approval_above: null, allow: [{ addr: ADDR, label: 'seat-hold' }] });
      const set2 = (JSON.parse(seen2.at(-1)!.raw) as { body: { set: Record<string, unknown> } }).body.set;
      ok('ui owner: a raise is checked here first, then signed: only the fields given, the allowlist as the keeper writes it, approval off as null',
        rs2.status === 200 && rs2.body.signed === true && set2['per_tx_max'] === '120000000000' && set2['approval_above'] === null && (set2['allow'] as { label: string }[])[0]!.label === 'seat-hold' && !('rate_per_minute' in set2), JSON.stringify(set2));
      const badSigned = await post('agent', { ...kk, per_tx_max: '900000000000' });
      ok('ui owner: a raise above the period is refused here (400 keeper_caps), nothing sent', badSigned.status === 400 && badSigned.body.error.check === 'keeper_caps' && seen2.at(-1)?.url === '/policy' && seen2.length === 3, String(seen2.length));
      // A change signed elsewhere (a phone): carried as it is; signed by another identity, the keeper's refusal named.
      const ob = { v: 'sigelo/0', typ: 'policy-change', keeper: kid2.did, net: 'stagenet', agent: 'scout', set: { per_tx_max: '400000000000' }, nonce: 'aa'.repeat(16), iat: t0, exp: t0 + 300 };
      const change = { body: ob, sig: sg(other.secret, ob), bundle: { v: 'sigelo/0', typ: 'bundle', genesis: other.genesis, rotations: [], bindings: [], attestations: [], issuers: [] } };
      const rl = await post('policy', { keeper: 'keeper-owned', change });
      ok('ui owner: POST /api/keeper/policy carries a change signed elsewhere to the keeper untouched; signed by a non-owner the keeper refuses it → 409 keeper_owner',
        rl.status === 409 && rl.body.error.check === 'keeper_owner' && JSON.stringify(JSON.parse(seen2.at(-1)!.raw)) === JSON.stringify(change), JSON.stringify(rl.body));
      const wrongK = await post('policy', { keeper: 'keeper-owned', change: { ...change, body: { ...ob, keeper: kid.did } } }), noCh = await post('policy', { keeper: 'keeper-owned' });
      ok('ui owner: a change for another keeper, or none, is 400 and never sent', wrongK.status === 400 && noCh.status === 400 && seen2.length === 4, String(seen2.length));
      await new Promise<void>((r) => fake2.close(() => r()));
      const off = await post('agent', { ...kk, rate_per_minute: 4 }), offP = await post('agent', { ...kk, paused: false });
      ok('ui owner: the keeper not running: a limit goes to the file (why offline); Pause or Resume is refused (409 keeper_offline): it must reach the keeper',
        off.status === 200 && off.body.signed === false && off.body.why === 'offline' && JSON.parse(readFileSync(join(KD2, 'policy.json'), 'utf8')).agents.scout.rate_per_minute === 4
        && offP.status === 409 && offP.body.error.check === 'keeper_offline', JSON.stringify([off.body, offP.body]));
      await http(P, 'POST', '/api/settings', W, { wallet: false });
      process.env['SIGELO_SPEND_REGISTRY'] = REG;
    }
    const kind = await http(P, 'POST', '/api/kind', W, { contact: 'did:sigelo:zNope', kind: 'agent' }), kindBad = await http(P, 'POST', '/api/kind', W, { contact: 'did:sigelo:zNope', kind: 'robot' });
    ok('ui kind: POST /api/kind of no contact → 404 not_contact (the contact is checked first, any kind)', kind.status === 404 && JSON.parse(kind.body).error.check === 'not_contact' && kindBad.status === 404, kind.body + kindBad.body);
    // ---- the Wallet (UI-API.md "Wallet", sigelo-agent-wallet.ts) over a fake monero-wallet-rpc (digest login, as the keeper's),
    // a fake node and a fake price source: off asks nothing; the keeper's wallet, your account (never an agent's); every sync state;
    // review, send; receive; history; the service and the node; the price, through this server, kept 10 minutes; the live keeper.
    {
      const { createHash: ch } = await import('node:crypto');
      const md5 = (x: string) => ch('md5').update(x).digest('hex');
      const RPC: { calls: { method: string; params: Record<string, unknown> }[]; height: number; down: boolean; accounts: number } = { calls: [], height: 3512160, down: false, accounts: 3 };
      const MAINT = encodeAddress({ net: 'stagenet', kind: 'standard', spend: pt(), view: pt() }), SUB = encodeAddress({ net: 'stagenet', kind: 'subaddress', spend: pt(), view: pt() });
      const TXA = 'a1'.repeat(32), TXB = 'b2'.repeat(32);
      const answer = (method: string, q: Record<string, unknown>): unknown => {
        switch (method) {
          case 'get_height': return { height: RPC.height };
          case 'get_balance': return { balance: '912000000000', unlocked_balance: '812000000000', blocks_to_unlock: 6 };
          case 'get_address': return { address: q['account_index'] === 1 ? SUB : MAINT, addresses: [{ address: SUB, address_index: 7, label: 'Concert tickets', used: true }] };
          case 'get_accounts': return { subaddress_accounts: [0, 1, 2].slice(0, RPC.accounts).map((i) => ({ account_index: i, base_address: MAINT, balance: String(i * 1e9), label: i === 1 ? 'scout' : '' })) };
          case 'create_account': RPC.accounts++; return { account_index: RPC.accounts - 1, address: SUB };
          case 'create_address': return { address: SUB, address_index: 8 };
          case 'transfer': return { amount: (q['destinations'] as { amount: number }[])[0]!.amount, fee: 30000000, tx_hash: TXB, tx_metadata: 'cafe' };
          case 'relay_tx': return { tx_hash: TXB };
          case 'get_transfers': return { in: [{ txid: TXA, type: 'in', amount: 250000000000, fee: 0, timestamp: t0 - 3600, height: 3512100, confirmations: 60, locked: false, address: SUB, subaddr_index: { major: 0, minor: 7 }, note: '' }],
            out: [{ txid: TXB, type: 'out', amount: 1000, fee: 30000000, timestamp: t0 - 60, height: 3512150, confirmations: 3, locked: false, destinations: [{ address: ADDR, amount: 1000 }], note: 'rent' }], pool: [] };
          case 'get_transfer_by_txid': return { transfer: { txid: q['txid'], type: 'in', amount: 250000000000, fee: 0, timestamp: t0 - 3600, height: 3512100, confirmations: 60, address: SUB, subaddr_index: { major: 0, minor: 7 }, suggested_confirmations_threshold: 10 } };
          default: return {};
        }
      };
      const wsrv = createServer((req, res) => { let b = ''; req.on('data', (d) => { b += d; }); req.on('end', () => {
        if (RPC.down) { res.destroy(); return; }
        const auth = String(req.headers['authorization'] ?? ''), f = (k: string) => new RegExp(`${k}="?([^",]*)"?`).exec(auth)?.[1] ?? '';
        const good = auth.startsWith('Digest ') && f('response') === md5([md5(`u:rpc:p`), 'n0nce', f('nc'), f('cnonce'), 'auth', md5(`POST:${f('uri')}`)].join(':'));
        if (!good) { res.writeHead(401, { 'WWW-Authenticate': 'Digest qop="auth",algorithm=MD5,realm="rpc",nonce="n0nce",stale=false' }); res.end(); return; }
        const x = JSON.parse(b) as { method: string; params: Record<string, unknown> };
        RPC.calls.push({ method: x.method, params: x.params });
        res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ jsonrpc: '2.0', id: '0', result: answer(x.method, x.params ?? {}) }));
      }); });
      const NODE = { height: 3512160, down: false }, PRICE: { hits: string[] } = { hits: [] };
      const nsrv = createServer((req, res) => { req.resume(); if (NODE.down) { res.writeHead(500); res.end(); return; } res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ height: NODE.height, status: 'OK' })); });
      const psrv = createServer((req, res) => { PRICE.hits.push(req.url ?? ''); res.writeHead(200, { 'Content-Type': 'application/json' }); res.end(JSON.stringify({ monero: { eur: 150.5, usd: 162.1, chf: 141.2, jpy: 24500 } })); });
      const port = async (sv: ReturnType<typeof createServer>) => { await new Promise<void>((r) => sv.listen(0, '127.0.0.1', () => r())); return (sv.address() as { port: number }).port; };
      const [wp, np, pp] = [await port(wsrv), await port(nsrv), await port(psrv)];
      const pol2 = JSON.parse(readFileSync(join(KD, 'policy.json'), 'utf8')) as Record<string, any>;
      pol2.wallet = { rpc: `http://127.0.0.1:${wp}/json_rpc`, login: 'u:p' };
      writeFileSync(join(KD, 'policy.json'), JSON.stringify(pol2), { mode: 0o600 });
      // The keeper's frozen copy (init.ts copies the package to <dir>/app): this one re-reads its policy and takes /refuse.
      mkdirSync(join(KD, 'app', 'dist'), { recursive: true });
      writeFileSync(join(KD, 'app', 'dist', 'service.js'), "// sigelo-spend: policy.json: now in use for\nconst lane = [['POST /refuse', 1]];\n");
      writeFileSync(join(KD, 'install.json'), JSON.stringify({ v: 1, net: 'stagenet', port: kport, systemd: false, units: [], app: join(KD, 'app', 'dist', 'cli.js'), daemons: [`127.0.0.1:${np}`] }));
      process.env['SIGELO_PRICE_URL'] = `http://127.0.0.1:${pp}/simple/price`;
      const g = async (path: string) => { const r = await http(P, 'GET', path, T); return { status: r.status, body: JSON.parse(r.body) as Record<string, any> }; };
      const w = async (path: string, b: unknown = {}) => { const r = await http(P, 'POST', path, W, b); return { status: r.status, body: JSON.parse(r.body) as Record<string, any> }; };
      const off = await g('/api/wallet'), offPrice = await g('/api/price'), offRecv = await w('/api/wallet/receive');
      ok('ui wallet: off (the default) → {on: false}; no price; Receive 409 wallet_off; nothing asked of the wallet, the node or the price source',
        off.body.on === false && Object.keys(off.body).length === 1 && offPrice.body.on === false && offRecv.status === 409 && offRecv.body.error.check === 'wallet_off' && RPC.calls.length === 0 && PRICE.hits.length === 0, JSON.stringify([off.body, offPrice.body]));
      await w('/api/settings', { wallet: true });
      const on = await g('/api/wallet');
      ok('ui wallet: on → the keeper\'s wallet-rpc (digest login), your account 0 (scout holds 1), synced with the keeper\'s node: the balance current',
        on.body.ready === true && on.body.service.kind === 'keeper' && on.body.service.account === 0 && on.body.net === 'stagenet' && on.body.sync.state === 'synced' && on.body.balance.total === '912000000000'
        && on.body.balance.current === true && on.body.node === `127.0.0.1:${np}` && RPC.calls.some((c) => c.method === 'get_balance' && c.params['account_index'] === 0), JSON.stringify(on.body));
      RPC.height = 3510000;
      const syn = await w('/api/wallet/sync');
      ok('ui wallet: behind the node → syncing, 2160 blocks, 3 days, the balance not current (as of its last sync); a keeper\'s wallet is not asked to refresh',
        syn.body.sync.state === 'syncing' && syn.body.sync.behind === 2160 && syn.body.sync.behind_s === 259200 && syn.body.balance.current === false && syn.body.balance.at === on.body.sync.synced_at
        && !RPC.calls.some((c) => c.method === 'refresh'), JSON.stringify(syn.body.sync));
      const unsynced = await w('/api/wallet/review', { to: { addr: ADDR }, amount: '1000' });
      ok('ui wallet: Send while syncing → 409 wallet_unsynced, nothing built', unsynced.status === 409 && unsynced.body.error.check === 'wallet_unsynced' && !RPC.calls.some((c) => c.method === 'transfer'));
      NODE.down = true;
      const nd = await w('/api/wallet/sync');
      RPC.down = true;
      const wd = await w('/api/wallet/sync');
      ok('ui wallet: the node down → state node; the wallet program down → state wallet, the last balance kept, not current',
        nd.body.sync.state === 'node' && wd.body.sync.state === 'wallet' && wd.body.balance?.total === '912000000000' && wd.body.balance.current === false, JSON.stringify([nd.body.sync, wd.body]));
      NODE.down = false; RPC.down = false; RPC.height = 3512160;
      await w('/api/wallet/sync');
      const bad = await w('/api/wallet/review', { to: { addr: MAIN }, amount: '1000' }), rv = await w('/api/wallet/review', { to: { addr: ADDR }, amount: '1000', note: 'rent' });
      const tr = RPC.calls.find((c) => c.method === 'transfer');
      ok('ui wallet: review → built with do_not_relay and its metadata, priced (fee), from your account; a mainnet address 400 address',
        bad.status === 400 && bad.body.error.check === 'address' && rv.status === 200 && rv.body.fee === '30000000' && rv.body.amount === '1000' && tr?.params['do_not_relay'] === true && tr.params['get_tx_metadata'] === true
        && tr.params['account_index'] === 0 && !RPC.calls.some((c) => c.method === 'relay_tx'), JSON.stringify([bad.body, rv.body]));
      const gone = await w('/api/wallet/send', { id: 'nope' }), sent = await w('/api/wallet/send', { id: rv.body.id }), again = await w('/api/wallet/send', { id: rv.body.id });
      ok('ui wallet: send {id} → relay_tx of that build, the note kept (set_tx_notes), stored; an unknown or used id 409 review_gone',
        gone.status === 409 && gone.body.error.check === 'review_gone' && sent.status === 200 && sent.body.txids[0] === TXB && RPC.calls.some((c) => c.method === 'relay_tx' && c.params['hex'] === 'cafe')
        && RPC.calls.some((c) => c.method === 'set_tx_notes' && (c.params['notes'] as string[])[0] === 'rent') && RPC.calls.some((c) => c.method === 'store') && again.status === 409, JSON.stringify(sent.body));
      // A payment with a ref (an invoice's nonce): sent once; a second review or send for the same ref refused (409 wallet_paid).
      const NREF = 'a'.repeat(32), rr1 = await w('/api/wallet/review', { to: { addr: ADDR }, amount: '1000', note: 'Invoice INV-000007', ref: NREF }), rr2 = await w('/api/wallet/review', { to: { addr: ADDR }, amount: '1000', ref: NREF });
      const relays0 = RPC.calls.filter((c) => c.method === 'relay_tx').length, rs1 = await w('/api/wallet/send', { id: rr1.body.id }), relays1 = RPC.calls.filter((c) => c.method === 'relay_tx').length;
      const rs2 = await w('/api/wallet/send', { id: rr2.body.id }), rr3 = await w('/api/wallet/review', { to: { addr: ADDR }, amount: '1000', ref: NREF }), badRef = await w('/api/wallet/review', { to: { addr: ADDR }, amount: '1000', ref: 'a b' });
      ok('ui wallet: a ref pays once: the second send of a review made before the first went, and a new review, 409 wallet_paid, nothing relayed again; a malformed ref 400',
        rs1.status === 200 && relays1 === relays0 + 1 && rs2.status === 409 && rs2.body.error.check === 'wallet_paid' && rr3.status === 409 && rr3.body.error.check === 'wallet_paid' && RPC.calls.filter((c) => c.method === 'relay_tx').length === relays1 && badRef.status === 400,
        JSON.stringify([rs1.status, rs2.body, rr3.body]));
      const topup = await w('/api/wallet/review', { to: { agent: 'scout', keeper: 'keeper-dir' }, amount: '5000' });
      ok('ui wallet: Top up scout → its allowance account\'s address (1, 0) in the keeper\'s wallet', topup.status === 200 && topup.body.to === SUB && topup.body.agent === 'scout', JSON.stringify(topup.body));
      const rc = await w('/api/wallet/receive', { note: 'Concert tickets' }), lb = await w('/api/wallet/label', { index: 8, note: 'tickets' });
      ok('ui wallet: Receive → a new subaddress of your account, labelled with the note; label it again', rc.status === 200 && rc.body.address === SUB && rc.body.index === 8
        && RPC.calls.some((c) => c.method === 'create_address' && c.params['account_index'] === 0 && c.params['label'] === 'Concert tickets') && lb.status === 200 && RPC.calls.some((c) => c.method === 'label_address'));
      const hs = await g('/api/wallet/history'), one = await g(`/api/wallet/tx?txid=${TXA}`);
      ok('ui wallet: History → in (confirmed, its address\'s label as the note) and out (confirming · 3, the note), newest first; a payment by txid',
        hs.body.entries.length === 2 && hs.body.entries[0].txid === TXB && hs.body.entries[0].status === 'confirming' && hs.body.entries[0].note === 'rent' && hs.body.entries[1].status === 'confirmed'
        && hs.body.entries[1].note === 'Concert tickets' && one.body.txid === TXA && one.body.suggested === 10, JSON.stringify(hs.body));
      const sv0 = await g('/api/wallet/services'), held = await w('/api/wallet/service', { keeper: 'keeper-dir', account: 1 }), far = await w('/api/wallet/service', { url: 'http://wallet.example:18083/json_rpc' });
      const mk = await w('/api/wallet/service', { keeper: 'keeper-dir', new_account: true }), now2 = await g('/api/wallet');
      ok('ui wallet: services → the keeper\'s accounts (1 held by scout); scout\'s account refused 409 account_held; a wallet-rpc off this computer 400; Make an account → create_account, your account now',
        sv0.body.keepers[0].accounts.find((a: { index: number }) => a.index === 1)?.held === 'scout' && held.status === 409 && held.body.error.check === 'account_held' && far.status === 400 && far.body.error.check === 'wallet_url'
        && mk.status === 200 && RPC.calls.some((c) => c.method === 'create_account') && now2.body.service.account === 3, JSON.stringify([sv0.body.keepers, now2.body.service]));
      const ns = await g('/api/wallet/nodes'), use = await w('/api/wallet/node', { use: `127.0.0.1:${np}` }), dead = await w('/api/wallet/node', { add: '127.0.0.1:1' });
      ok('ui wallet: nodes → the keeper\'s daemon, its height, in use; use it → set_daemon (untrusted); a node that doesn\'t answer 409 node_down',
        ns.body.nodes[0]?.url === `127.0.0.1:${np}` && ns.body.nodes[0].height === 3512160 && ns.body.nodes[0].in_use === true && use.status === 200
        && RPC.calls.some((c) => c.method === 'set_daemon' && c.params['trusted'] === false) && dead.status === 409 && dead.body.error.check === 'node_down', JSON.stringify([ns.body, dead.body]));
      const pOff = await g('/api/price');
      await w('/api/settings', { prices: true, currency: 'CHF' });
      const p1 = await g('/api/price'), p2 = await g('/api/price');
      await w('/api/settings', { currency: 'JPY' });
      const p3 = await g('/api/price');
      ok('ui wallet: price off until asked; on → through this server from the source (CoinGecko\'s simple price, every currency at once), CHF 141.2; kept 10 minutes (one fetch for three answers, another currency included)',
        pOff.body.on === false && p1.body.on === true && p1.body.rate === 141.2 && p1.body.source === 'CoinGecko' && p2.body.rate === 141.2 && p3.body.rate === 24500 && PRICE.hits.length === 1
        && /ids=monero&vs_currencies=eur,usd,gbp,chf/.test(PRICE.hits[0]!), JSON.stringify([p1.body, PRICE.hits]));
      // The keeper's frozen copy re-reads its policy: Save says so, and the keeper carries live and refuse.
      const sv2 = await post('agent', { keeper: 'keeper-dir', agent: 'scout', rate_per_minute: 4 }), kk = await kj();
      ok('ui keeper: a keeper that re-reads its policy (its frozen copy) → Save answers live: true; the keeper carries live and refuse', sv2.body.live === true && kk.keepers[0].live === true && kk.keepers[0].refuse === true, JSON.stringify([sv2.body, kk.keepers[0]]));
      await w('/api/settings', { wallet: false, prices: false });
      delete process.env['SIGELO_PRICE_URL'];
      for (const x of [wsrv, nsrv, psrv]) x.close();
    }
    delete process.env['SIGELO_SPEND_REGISTRY'];
    fake.close();
  }
  // Links (LINKS.md): the same token and Origin rules; nothing yet; refusals by check.
  const lsNo = await http(P, 'GET', '/api/links', {}), ls0 = await http(P, 'GET', '/api/links', T);
  const l0 = JSON.parse(ls0.body) as Record<string, unknown[]>;
  ok('ui links: GET /api/links without the token → 403; with it → {links, made, received, allow}, all empty', lsNo.status === 403 && ls0.status === 200
    && ['links', 'made', 'received', 'allow'].every((k) => Array.isArray(l0[k]) && l0[k]!.length === 0), ls0.body);
  const lk = (body: unknown, path = '/api/link', h: Record<string, string> = W) => http(P, 'POST', path, h, body).then((r) => ({ status: r.status, check: (JSON.parse(r.body) as { error?: { check: string } }).error?.check }));
  const noOrigin = await lk({ a: 'x', b: 'y', purpose: 'p' }, '/api/link', { ...T, 'Content-Type': 'application/json' }), noTok = await lk({ id: 'X' }, '/api/unlink', { ...W, 'X-Sigelo-Token': '' });
  ok('ui links: POST /api/link without Origin, /api/unlink without the token → 403', noOrigin.status === 403 && noTok.status === 403);
  const refusals = [await lk({ a: 'did:sigelo:zNope', b: 'did:sigelo:zNope2', purpose: 'x' }), await lk({ a: 'did:sigelo:zNope', b: 'did:sigelo:zNope2' }), await lk({ a: 'a', b: 'b', purpose: 'x', tier_a: 'own' }),
    await lk({ a: 'a', b: 'b', purpose: 'x', days: 'many' }), await lk({ id: 'K7F3Q9ZP' }, '/api/unlink'), await lk({ id: 'K7F3Q9ZP', accept: true }, '/api/links/answer'),
    await lk({ id: 'K7F3Q9ZP', accept: true, tier: 'own' }, '/api/links/answer'), await lk({ contact: 'did:sigelo:zNope', allow: true }, '/api/links/allow'), await lk({ contact: 'did:sigelo:zNope' }, '/api/links/allow')];
  ok('ui links: unknown contacts 404 not_contact; no purpose 400; tier own 409 link_tier; bad days 400; unknown link or introduction 404 link_unknown; answer at own 400; allow unknown 404, without allow 400',
    JSON.stringify(refusals.map((r) => [r.status, r.check])) === JSON.stringify([[404, 'not_contact'], [400, 'body'], [409, 'link_tier'], [400, 'body'], [404, 'link_unknown'], [404, 'link_unknown'], [400, 'body'], [404, 'not_contact'], [400, 'body']]), JSON.stringify(refusals));
  ok('ui links: the state carries introductions (none yet)', Array.isArray((JSON.parse((await http(P, 'GET', '/api/state', T)).body) as { introductions: unknown[] }).introductions));
  // Transfers (TRANSFER.md): the routes of the page's engine; nothing yet; refusals by check; the view in ui.js.
  const tr = async (method: string, path: string, body?: unknown, h: Record<string, string> = method === 'POST' ? W : T) => { const r = await http(P, method, path, h, body); return { status: r.status, j: JSON.parse(r.body) as Record<string, any> }; };
  const t0 = await tr('GET', '/api/transfers'), tNo = await tr('GET', '/api/transfers', undefined, {}), tSt = JSON.parse((await http(P, 'GET', '/api/state', T)).body) as { transfers: { asked: number; active: number } | null };
  ok('ui transfers: GET /api/transfers without the token → 403; with it → {out, in} empty, settings Tor on; the state counts {asked: 0, active: 0}', tNo.status === 403 && t0.status === 200
    && t0.j['out'].length === 0 && t0.j['in'].length === 0 && t0.j['settings'].tor === true && tSt.transfers?.asked === 0 && tSt.transfers.active === 0, JSON.stringify(t0.j));
  const tRef = [await tr('POST', '/api/transfers/accept', { id: 'ab'.repeat(16) }), await tr('POST', '/api/transfers/accept', { id: 'nope' }), await tr('POST', '/api/transfers/send', { to: 'did:sigelo:zNope', path: '/etc/hostname' }),
    await tr('POST', '/api/transfers/send', { to: 'did:sigelo:zNope' }), await tr('POST', '/api/transfers/settings', { prefer: 'cheap' }), await tr('POST', '/api/transfers/direct', { contact: 'did:sigelo:zNope', on: 'yes' })];
  ok('ui transfers: unknown id 404 transfer_unknown; a bad id, no path, a bad prefer, on not a boolean 400; unknown contact 404 not_contact',
    JSON.stringify(tRef.map((r) => [r.status, r.j['error']?.check])) === JSON.stringify([[404, 'transfer_unknown'], [400, 'body'], [404, 'not_contact'], [400, 'body'], [400, 'body'], [400, 'body']]), JSON.stringify(tRef.map((r) => r.j)));
  // Letting go (does a picture sent stay on the device?): the discard route is a phone's alone; a computer reads its files
  // in place and never deletes one through the app.
  const tDisc = await tr('POST', '/api/transfers/discard', { docs: ['ab'.repeat(16)] });
  ok('ui transfers: no discard on a computer (404 route): the app deletes no file of the computer\'s', tDisc.status === 404 && tDisc.j['error']?.check === 'route', JSON.stringify(tDisc.j));
  // Files of a deleted chat: a computer keeps no copies (its files stay where they are): nothing to count, none listed.
  const [tKept, tOrph, tOrphDel] = [await tr('GET', '/api/files/kept'), await tr('GET', '/api/files/orphans'), await tr('POST', '/api/files/orphans/delete', { all: true })];
  ok('ui transfers: a computer keeps none of a chat\'s files: kept 0 (the sheets show no box), none listed, delete all deletes none',
    tKept.status === 200 && tKept.j['count'] === 0 && tKept.j['bytes'] === 0 && tOrph.j['count'] === 0 && tOrphDel.status === 200 && tOrphDel.j['deleted'] === 0, JSON.stringify([tKept.j, tOrph.j, tOrphDel.j]));
  const tSet = await tr('POST', '/api/transfers/settings', { tor: false, prefer: 'private' });
  ok('ui transfers: settings kept (tor off, prefer private), the tor daemon probed', tSet.status === 200 && tSet.j['tor'] === false && tSet.j['prefer'] === 'private' && typeof tSet.j['tor_daemon']?.serve === 'boolean', JSON.stringify(tSet.j));
  // UX review 10: the route (direct, relay, tor) for everyone and per contact; a send never asks.
  const rDef = await tr('POST', '/api/transfers/settings', { route: 'tor' }), rBad = await tr('POST', '/api/transfers/settings', { route: 'carrier pigeon' }), rGet = await tr('GET', '/api/transfers/settings');
  const rOff = await tr('POST', '/api/transfers/settings', { route: null }), rC = [await tr('POST', '/api/transfers/direct', { contact: 'did:sigelo:zNope', route: 'relay' }), await tr('POST', '/api/transfers/direct', { contact: 'did:sigelo:zNope', route: 'fast' })];
  ok('ui transfers: the route for everyone kept (tor), read back, null clears it; not one of direct, relay, tor → 400; per contact: unknown 404 not_contact, a bad route 400',
    rDef.status === 200 && rDef.j['route'] === 'tor' && rGet.j['route'] === 'tor' && rBad.status === 400 && rOff.j['route'] === null && rC[0]!.status === 404 && rC[0]!.j['error']?.check === 'not_contact' && rC[1]!.status === 400, JSON.stringify([rDef.j, rBad.j, rOff.j, rC.map((r) => r.j)]));
  ok('ui.js: the Files view (Accept / Decline → /api/transfers/accept, decline; progress; no Tor checkbox, no direct switches, how files go named and set in Settings → Privacy)',
    js.body.includes('function viewTransfers(') && js.body.includes('/api/transfers/accept') && js.body.includes('/api/transfers/decline') && js.body.includes("e?.check !== 'direct_ask'") && !js.body.includes('No tor daemon found')
    && !js.body.includes("'Tor only'") && js.body.includes("screen('set-privacy'") && js.body.includes("go('set-privacy')"));
  ok('ui.js: a person\'s Chat settings trimmed (UX review 11): "This is", Their files, how files go, online, Clear, Delete and Block under a folded More, its open state kept',
    js.body.includes("h('details', { class: 'more', 'data-chat-more': did, ...(moreOpen && { open: true }) }, h('summary', null, t('More')),") && js.body.includes("more.addEventListener('toggle', () => { moreOpen = more.open === true; });"));
  ok('ui.js: the profile chip says the name only; the four words said once on the Profiles sheet; the switch hint only with two profiles or more (UX review 12)',
    js.body.includes("h('span', { class: 't' }, h('b', null, profileName()))") && !js.body.includes("h('b', null, profileName()), h('small'") && js.body.includes("'Your four words: people compare them with theirs to know it is really you.'")
    && js.body.includes('(S.profiles?.profiles?.length ?? 0) >= 2 && CR.others'));
  ok('ui.js: code in a bubble delimited (item 14): a block as one box with Copy (exactly its text), a fence closed only by as many backticks, inline code marked; no regex lookbehind (older WebKitGTK)',
    js.body.includes("return copy(safeText(body));") && js.body.includes("(FENCE_END.exec(l)?.[1].length ?? 0) >= f[1].length") && js.body.includes("codeSpan(m[3], mk)") && js.body.includes("h('code', { class: 'icode' }, x)") && !/\(\?<[!=]/.test(js.body));
  ok('ui.js: the reader (a Markdown, HTML or text file in the app): opened from a chat, Files and a deleted chat\'s file by its bytes, Open with… the system\'s way; HTML rebuilt from an allowlist (no parser, nothing fetched); 2 MB shown at most; its style served',
    js.body.includes("screen('reader', {}, () => {") && js.body.includes('const RD_MAX = 2 * 2 ** 20;') && js.body.includes("READ_EXT = { md: 'md', markdown: 'md', html: 'html', htm: 'html', txt: 'text', log: 'text', json: 'text', csv: 'text' }")
    && js.body.includes("readerOpen({ name: r.name, size: r.size, read: () => fileRead(`id=${r.id}`), openWith: sysOpen })") && js.body.includes("openWith: sysOpen ?? (sysOpenable(o.name) ? () => openReceived(key, () => fileRead(q), true) : null)")
    && js.body.includes("read: () => FV.m.get(m.n)?.p ?? fileRead(`n=${m.n}`), openWith: sys })") && js.body.includes("'Shown without scripts or remote content'") && js.body.includes("title: t('Open with…')")
    && js.body.includes("const HTML_DROP = new Set('script style template iframe frame frameset object embed") && js.body.includes("el = ok ? docLink(u, []) : h('span');")
    && !/DOMParser|srcdoc|createContextualFragment/.test(js.body) && css.body.includes('.reader { padding: var(--s4) var(--s4) var(--s8); max-width: 70ch;') && css.body.includes('.rnote {'));
  ok('ui.js: the player (a video in the app): every way a video opens routes to it (readKind video, up to SAVE_MAX), clips too; the WebView\'s own <video>, its object URL revoked at close; picture in picture never during a call (the call bar stays above it); its style served',
    js.body.includes("screen('player', {}, () => {") && js.body.includes("if (videoType(name) || /^video\\//.test(tx)) return Number(size) > SAVE_MAX ? null : 'video';") && js.body.includes("if (readKind(o.name, o.type, 0) === 'video') return playerOpen(o);")
    && js.body.includes("clipTile({ url: () => assetUrl(e.media), type: e.media.type, label: t('Play the preview clip'), title: t('Preview clip') })") && js.body.includes("await playerOpen({ name: t('Clip'), type: a.type, url: () => u });")
    && js.body.includes("const on = d.phase === 'ready' && PL.cur === d && S.view === 'player' && !L.locked && !callBusy();") && js.body.includes("if (d.own && d.src) { try { URL.revokeObjectURL(d.src); } catch {} }")
    && js.body.includes("'This video cannot be played here: the format is not supported by this phone\\'s player.'") && !/ffmpeg/i.test(js.body.slice(js.body.indexOf('THE PLAYER'), js.body.indexOf("screen('select-text'")))
    && css.body.includes('.screen[data-player] { position: fixed; inset: 0; z-index: 19;') && css.body.includes('body[data-call] .screen[data-player] { top: calc(48px + env(safe-area-inset-top)); }')
    && /\.callbar \{ position: fixed; top: 0; left: 0; right: 0; z-index: 24;/.test(css.body) && css.body.includes('.screen[data-player][data-faded] > .top, .screen[data-player][data-faded] > .pbar { opacity: 0; pointer-events: none; }')
    && css.body.includes('body[data-pip] > :not(#app)') && css.body.includes('.pspeed { min-width: 44px; min-height: 44px;'));
  ok('ui.js: no question in the middle of a send (UX review 10): no "Direct with", no Allow direct; direct_ask takes the default route and sends again',
    !js.body.includes('Direct with') && !js.body.includes('Allow direct') && js.body.includes("backend.call('POST', '/api/transfers/settings', { route: ROUTE_DEFAULT })"));
  ok('ui.js: photos and files from every chat: one "+" (Photos and videos: the gallery; Camera; Files: the file manager), the shell\'s picker, a preview of at most 64 KB, one state word, a group\'s per member and "pair with them", Keep location, the accept rule\'s size, the phone app\'s no-path words, an agent\'s Attach, a contact\'s size in Chat settings',
    js.body.includes("['camera', t('Camera'), () => shoot(target, who)]") && js.body.includes("['image', t('Photos and videos'), () => pickAndSend(target, who, 'gallery')]") && js.body.includes("pick ? ['file', t('Files'), () => pickAndSend(target, who, 'files')]")
    && js.body.includes("gallery: { gallery: true, images: true, multiple: true }, files: { multiple: true }") && js.body.includes("'/api/transfers/photo'") && js.body.includes("'/api/transfers/pick'") && js.body.includes('PHOTO_MAX = 64 * 1024') && js.body.includes("Full size from {name}: pair with them', { name: m.name })")
    && js.body.includes('Keep location in photos') && js.body.includes('Accept without asking up to') && js.body.includes("NO_DIRECT = t.k('Could not connect directly; try from your computer, or wait for the Pro relay path.')")
    && js.body.includes("'/api/transfers/open'") && js.body.includes("GM.set([...fileChoices({ group: gid }, g.name, ts, false), gifC])") && js.body.includes("fileChoices(tgt, c.name, ts)") && js.body.includes("pick ? ['file', t('Files'), () => pickAndSend(target, who, 'files')] : why && (target.to || remote) ? ['file', t('Files'), say]") && js.body.includes("tgt = { to: did, ...(tid && { topic: tid }) }")
    && js.body.includes("M.plus = ibtn('clip', t('Attach'),") && js.body.includes("select(t('Their files without asking')") && js.body.includes("'/api/transfers/auto', { contact: did,"));
  ok('ui.js: Save to gallery (a photo or a video, sent or received) in the message sheet (its own rows, galleryRows) and the media viewer; another file Save to Downloads; the bytes by GET /api/files/data?n=&any=1',
    js.body.includes('...galleryRows(m, after),') && js.body.includes("title: media ? t('Save to gallery') : saveLabel()") && js.body.includes("save: savable(m) ? () => saveCopy(m, media) : null, saveLabel: media ? t('Save to gallery') : saveLabel(),")
    && js.body.includes("saveBytes(Number.isSafeInteger(m.n) ? `n=${m.n}&any=1` : `group=${encodeURIComponent(m.gid)}&mid=${m.mid}`, media)") && js.body.includes("backend.call('GET', `/api/files/data?${q}`)") && js.body.includes("typeof LOCAL?.saveGallery === 'function'"));
  // Deleting a chat asks about its files: "Also delete its files" with their count and size, ticked, on Delete, Clear, Block and
  // Leave group and Clear all history (askFiles, GET /api/files/kept); unticked they stay, under Files → From a deleted chat.
  ok('ui.js: Delete chat, Clear, Block, Leave group and Clear all history ask "Also delete its files" (count and size, ticked; none kept: no box); Files lists those kept, Open, Save, Delete, Delete all',
    js.body.includes("async function askFiles(o, q, label = t('Also delete its files'))") && js.body.includes("backend.call('GET', `/api/files/kept${q ? `?${q}` : ''}`)") && js.body.includes("k?.count > 0 ? h('input', { type: 'checkbox', checked: true,")
    && (js.body.match(/await askFiles\(/g) ?? []).length === 8 && js.body.includes("`contact=${encodeURIComponent(did)}&forget=1`") && js.body.includes("`group=${encodeURIComponent(gid)}`") && js.body.includes("'Also delete their files'")
    && js.body.includes("sec(t('From a deleted chat'))") && js.body.includes("btn(t('Delete all from deleted chats')") && js.body.includes("'/api/files/orphans/delete', { all: true }") && js.body.includes("'/api/files/orphans/open', { id: o.id }")
    && js.body.includes("saveBytes(q, media)") && js.body.includes("const filesSay = (n, bytes) =>"));
  ok('ui.js: a file received stays in the app (doc:): Open by its transfer, "Kept in the app" and Save to Downloads, never "In Downloads"; a group of contacts\' kept copies and received files in its Media and Files tabs (keptFileAct), Save to gallery on a kept group photo',
    js.body.includes("/^(content|doc):/.test(r.saved ?? '')") && js.body.includes("r.saved && /^doc:/.test(r.saved) ? h('p', { class: 'help' }, t('Kept in the app, private to it. {saveLabel} lets your other apps see it.', { saveLabel: saveLabel() }))")
    && js.body.includes("const actOf = (m) => (o.did ? fileAct(m, st.L, o.did) : m.kept || m.file?.transfer ? keptFileAct(m, o.gid) : homeFileAct(m, o.gid));")
    && js.body.includes("const q = m.file?.transfer ? `id=${m.file.transfer}` : `group=${encodeURIComponent(gid)}&mid=${m.mid}`, key = `k:${q}`;")
    && js.body.includes("photoImg(p, null, w.word, { ...m, gid: g.gid }, t('You'))") && js.body.includes("save: m && savable(m) ? () => saveCopy(m, true) : null")
    && js.body.includes("typeof m.gid === 'string' && typeof m.mid === 'string' && m.kept === true"));
  ok('ui.js: the compose screen lets go what it did not send (Cancel, ×, left, past 8): POST /api/transfers/discard with those docs; a doc sent never, one still sending only once the send ends',
    js.body.includes("void backend.call('POST', '/api/transfers/discard', { docs: [...new Set(docs)] }).catch(() => {});") && js.body.includes('composeDrop([it]); if (it.fromField) { giveBack(); a.field = null; } if (a.items.length) a.draw(); else { keep(); cancel(); }')
    && js.body.includes("const cancel = () => { if (a && AT.cur === a) { AT.cur = null; if (!a.busy) { composeDrop(a.items); giveBack(); } } back(); };")
    && js.body.includes('if (AT.cur !== a) { composeDrop(left); return; }') && js.body.includes('composeDrop(docs.slice(PICK_SEND_MAX));')
    // A picked doc replaced by its cleaned copy is let go once sent; the cleaned copy goes with the item when it is dropped.
    && js.body.includes('if (it.clean?.d) composeDrop([{ doc: it.d.doc }]);') && js.body.includes('ds.flatMap((x) => [x?.d?.doc ?? x?.doc, x?.clean?.d?.doc])'));
  // The send screen (UI-API.md "Albums", "Metadata"): one item after another, each its state; the metadata removed as a step of
  // its own (POST /api/transfers/clean); the album id for two photos or videos or more; the chat's text the first caption.
  ok('ui.js: the send screen sends one item after another with its state (Waiting, Removing metadata…, Sending…, Sent, Not sent and why), Retry for what did not go, an album id for photos and videos sent together, the chat\'s text as the first caption',
    js.body.includes("const AT_STATE = { wait: t.k('Waiting'), clean: t.k('Removing metadata…'), send: t.k('Sending…'), sent: t.k('Sent'), failed: t.k('Not sent') };")
    && js.body.includes("await backend.call('POST', '/api/transfers/clean', { doc: it.d.doc, ...(it.d.name && { name: it.d.name }) })")
    && js.body.includes("if (!a.album && !a.target.group && a.items.filter((it) => it.kind !== 'file').length > 1) a.album = randHex(8);")
    && js.body.includes("} catch (e) { it.state = 'failed'; it.why = plain(e); }") && js.body.includes("failed ? t('Retry') :")
    && js.body.includes("if (!items[0].caption) { capClean(items[0], typed.trim()); items[0].fromField = true; }") && !js.body.includes('function attStrip(')
    && js.body.includes("const AL = albumRuns(r.messages, (m) => CR.lines.has(m.n));") && js.body.includes("const grid = h('div', { class: `agrid n${Math.min(n, 4)}`"));
  ok('ui.js: a chat lists its own transfers that have no message yet as cards (offered, coming, stopped), its More has Files (that contact alone); a hold on a photo\'s picture is the message\'s (Reply), a reply\'s quote of a photo shows its thumbnail',
    js.body.includes("chatXfers(recs, did, tid, r.messages, c.name)") && js.body.includes("rs.map((r) => transferCard(r, 'in'))") && js.body.includes("go('files', { to: did, only: true })")
    && js.body.includes("!['ph', 'fl', 'gifbox'].some((k) => c.classList?.contains?.(k))") && js.body.includes("const th = qthumb(pic, thumb, { 'data-quote-thumb': '' });") && js.body.includes("return h('img', { class: 'qthumb', src: photoSrc(p), alt: '', ...attrs });")
    && js.body.includes("NO_FILES_REMOTE = t.k("));
  // The Session card (UI-API.md "Agent settings"): the computer page has its three routes, under the same token and Origin rules.
  const nope = 'did:sigelo:zNope';
  const hsr = [await tr('POST', '/api/host/dirs', { contact: nope, path: '' }), await tr('POST', '/api/host/session', { contact: nope, do: 'new' }), await tr('POST', '/api/host/login', { contact: nope, do: 'start' }),
    await tr('POST', '/api/host/dirs', { path: '' }), await tr('POST', '/api/host/session', { contact: nope, do: 'new' }, { ...T, 'Content-Type': 'application/json' })];
  ok('ui Session card: POST /api/host/dirs, /session, /login on the computer page: an unknown contact → 404 not_contact, no contact → 400 body, no Origin → 403',
    hsr.slice(0, 3).every((r) => r.status === 404 && r.j['error']?.check === 'not_contact') && hsr[3]!.status === 400 && hsr[3]!.j['error']?.check === 'body' && hsr[4]!.status === 403, JSON.stringify(hsr.map((r) => r.status)));
  ok('ui Session card: the page served asks the three routes (one ui.js for the phone, GTK and the computer page)',
    ['\'/api/host/dirs\'', '\'/api/host/session\'', '\'/api/host/login\'', 'Asking its computer…', 'Changes wait for it'].every((x) => js.body.includes(x)));
  // The relay setting (UI-API.md Settings): the same token and Origin rules; the caller's relay wins (fixed).
  type RelaySet = { relay: string; default: string; fixed: string | null; in_use: string; error?: { check: string } };
  const sj = async (method: string, body?: unknown, h: Record<string, string> = method === 'POST' ? W : T): Promise<{ status: number } & RelaySet> => { const r = await http(P, method, '/api/settings', h, body); return { status: r.status, ...(JSON.parse(r.body) as RelaySet) }; };
  const s0 = await sj('GET');
  ok('ui settings: GET /api/settings without the token → 403; with it → relay.sigelo.ai, fixed by the caller\'s relay.test, in use',
    (await http(P, 'GET', '/api/settings', {})).status === 403 && s0.status === 200 && s0.relay === 'relay.sigelo.ai' && s0.default === 'relay.sigelo.ai' && s0.fixed === 'relay.test' && s0.in_use === 'relay.test', JSON.stringify(s0));
  const sNo = [await sj('POST', { relay: 'corp.example.com' }, { ...T, 'Content-Type': 'application/json' }), await sj('POST', { relay: 'corp.example.com' }, { ...W, 'X-Sigelo-Token': '' })];
  const sBad = [await sj('POST', { relay: 'not a host' }), await sj('POST', {}), await sj('POST', { relay: 7 })];
  ok('ui settings: POST without Origin or token → 403; not a host, none, a number → 400 body', sNo.every((r) => r.status === 403) && sBad.every((r) => r.status === 400 && r.error?.check === 'body'), JSON.stringify([sNo, sBad]));
  const s1 = await sj('POST', { relay: ' Corp.Example.com ' });
  ok('ui settings: POST {relay} → kept lower case in .ui.json settings; fixed still wins', s1.status === 200 && s1.relay === 'corp.example.com' && s1.fixed === 'relay.test'
    && (JSON.parse(readFileSync(join(humanDir, 'me.local.ui.json'), 'utf8')) as { settings: { relay: string } }).settings.relay === 'corp.example.com', JSON.stringify(s1));
  // Devices (DEVICES.md, sigelo-agent-device.ts devicePage): the same token and Origin rules; SAFE only.
  const mod = (f: string): Promise<Record<string, any>> => import(pathToFileURL(join(import.meta.dirname, '..', 'contact', f)).href);
  const dv = await mod('device.mjs'), qr = await mod('qr.mjs'), qd = await mod('qr-decode.mjs');
  const dj = async (method: string, path: string, body?: unknown, h: Record<string, string> = method === 'POST' ? W : T): Promise<Record<string, any>> => { const r = await http(P, method, path, h, body); return { status: r.status, ...(JSON.parse(r.body) as Record<string, any>) }; };
  const d0 = await dj('GET', '/api/devices');
  ok('ui devices: GET /api/devices without the token → 403; with it → no devices, nothing adding, no list yet', (await http(P, 'GET', '/api/devices', {})).status === 403 && d0.status === 200
    && d0['devices'].length === 0 && d0['adding'].length === 0 && d0['list'] === null && d0['joining'] === null, JSON.stringify(d0));
  const dNo = [await dj('POST', '/api/devices/add', { name: 'tab', offline: true }, { ...T, 'Content-Type': 'application/json' }), await dj('POST', '/api/devices/revoke', { name: 'tab' }, { ...W, 'X-Sigelo-Token': '' }),
    await dj('POST', '/api/devices/scan', { text: 'K7F3-Q9ZP' }, { ...W, Origin: 'http://evil.example' })];
  ok('ui devices: add without Origin, revoke without the token, scan from another Origin → 403', dNo.every((r) => r.status === 403), JSON.stringify(dNo));
  const dBad = [await dj('POST', '/api/devices/add', { name: 'Bad!' }), await dj('POST', '/api/devices/add', { name: 'big', full: true }), await dj('POST', '/api/devices/add', { name: 'big', rank: 'full' }),
    await dj('POST', '/api/devices/add', { name: 'x', days: 91 }), await dj('POST', '/api/devices/add', { name: 'x', tier: 'own' }), await dj('POST', '/api/devices/revoke', { name: 'nope' }),
    await dj('POST', '/api/devices/confirm', { id: 'nope', match: true }), await dj('POST', '/api/devices/words', { id: 'nope' }), await dj('POST', '/api/devices/scan', { text: 'hello there, not a code at all' }), await dj('POST', '/api/devices/scan', {})];
  ok('ui devices: a bad name 400; FULL 409 device_full (a terminal); days 91, tier own 400; unknown device, add, words 404; a text that is no code 400 scan_text; no text 400',
    JSON.stringify(dBad.map((r) => [r.status, r['error']?.check])) === JSON.stringify([[400, 'body'], [409, 'device_full'], [409, 'device_full'], [400, 'body'], [400, 'body'], [404, 'device_unknown'], [404, 'device_unknown'], [404, 'device_unknown'], [400, 'scan_text'], [400, 'body']])
      && String(dBad[1]!['error']?.message).includes('device add --name <n> --full'), JSON.stringify(dBad));
  const seq0 = (await dj('GET', '/api/devices'))['list']?.seq ?? 0;
  const off = await dj('POST', '/api/devices/add', { name: 'tab', offline: true });
  ok('ui devices: add offline → worker 0, frames (SGD1…), an id for the words, never the words', off.status === 200 && off['worker'] === 0 && off['via'] === 'offline' && Array.isArray(off['frames']) && off['frames'].every((f: string) => f.startsWith('SGD1'))
    && typeof off['id'] === 'string' && !('words' in off), JSON.stringify(off).slice(0, 300));
  const sameName = await dj('POST', '/api/devices/add', { name: 'tab', offline: true });
  ok('ui devices: the same name again → 409 device_name_taken', sameName.status === 409 && sameName['error']?.check === 'device_name_taken', JSON.stringify(sameName));
  const w1 = await dj('POST', '/api/devices/words', { id: off['id'] }), w2 = await dj('POST', '/api/devices/words', { id: off['id'] });
  const joined = dv.joinFrames(off['frames']), opened = joined.done ? dv.open(joined.container, w1['words']) : null;
  ok('ui devices: the words once (six), then 404; the frames open under them: SAFE material for worker 0 with a 7-day invite', /^\w+( \w+){5}$/.test(w1['words']) && w2.status === 404
    && opened?.rank === 'safe' && opened.worker.i === 0 && opened.name === 'tab' && String(opened.invite).startsWith('sgl1'), JSON.stringify([w1.status, w2]));
  const frameQr = qd.scanPng(qr.toPng(qr.encode(off['frames'][0], { ecc: 'M', maxVersion: 20 })));
  ok('ui devices: a frame as the page draws it (qr.mjs, level M, ≤ v20) reads back through qr-decode.mjs', frameQr === off['frames'][0]);
  const d1 = await dj('GET', '/api/devices');
  ok('ui devices: listed: tab, SAFE, worker 0, added now, not paired, not seen, not revoked; the signed list one further', d1['devices'].length === 1 && d1['devices'][0].name === 'tab' && d1['devices'][0].rank === 'safe'
    && d1['devices'][0].worker === 0 && Math.abs(d1['devices'][0].added - Date.now() / 1000) < 60 && d1['devices'][0].paired === false && d1['devices'][0].seen === null && d1['devices'][0].revoked === null && d1['list']?.seq === seq0 + 1, JSON.stringify(d1));
  const lost = await dj('POST', '/api/devices/revoke', { name: 'tab', lost: true });
  const d2 = await dj('GET', '/api/devices');
  ok('ui devices: revoke tab --lost → revoked now, the steps (now, with the words), the list one further; listed revoked', lost.status === 200 && lost['lost'] === true && typeof lost['revoked'] === 'number' && lost['list'] === seq0 + 2
    && lost['steps']?.now.length >= 1 && lost['steps'].words.length >= 1 && d2['devices'][0].revoked === lost['revoked'], JSON.stringify(lost));
  const again = await dj('POST', '/api/devices/revoke', { name: 'tab' }), sync = await dj('POST', '/api/devices/sync');
  ok('ui devices: revoke it again (not lost) → 409 device_revoked; sync → the list, sent to nobody', again.status === 409 && again['error']?.check === 'device_revoked' && sync.status === 200 && sync['list'] === seq0 + 2 && sync['synced'] === 0, JSON.stringify([again, sync]));
  const page0 = await http(P, 'GET', '/', {}), map = /<script type="importmap">([\s\S]*?)<\/script>/.exec(page0.body)?.[1] ?? '';
  const hash = (await import('node:crypto')).createHash('sha256').update(map).digest('base64');
  const served = await Promise.all(['/qr.mjs', '/qr-decode.mjs', '/shim-zlib.mjs', '/shim-kdf.mjs'].map((f) => http(P, 'GET', f, {})));
  ok('ui devices: the page\'s one inline script is its import map (node:zlib, kdf.mjs → the shims), allowed by its hash; default-src \'self\' kept', map.includes('/shim-zlib.mjs') && map.includes('/shim-kdf.mjs')
    && String(page0.headers['content-security-policy']).startsWith(`default-src 'self'; script-src 'self' 'sha256-${hash}'`) && !/<script>(?!<)/.test(page0.body), String(page0.headers['content-security-policy']));
  ok('ui devices: qr.mjs and qr-decode.mjs (sigelo-contact\'s, byte for byte) and the shims served as JavaScript', served.every((r) => r.status === 200 && String(r.headers['content-type']).startsWith('text/javascript'))
    && served[1]!.body === readFileSync(join(import.meta.dirname, '..', 'contact', 'qr-decode.mjs'), 'utf8'));
  const pj = await http(P, 'GET', '/package.json', {});
  ok('ui about: /package.json served as JSON with the package\'s own version', pj.status === 200 && String(pj.headers['content-type']).startsWith('application/json')
    && JSON.parse(pj.body).version === JSON.parse(readFileSync(join(import.meta.dirname, 'package.json'), 'utf8')).version);
  const wl = await http(P, 'GET', '/words-lock.mjs', {});
  ok('ui security: words-lock.mjs (sigelo-contact\'s, byte for byte) served as JavaScript, for Me → Security in the GTK phone app (the words password)', wl.status === 200 && String(wl.headers['content-type']).startsWith('text/javascript')
    && wl.body === readFileSync(join(import.meta.dirname, '..', 'contact', 'words-lock.mjs'), 'utf8'));
  const vw = await http(P, 'GET', '/voice-web.mjs', {}), vv = await http(P, 'GET', '/voice.mjs', {}), vs = await http(P, 'GET', '/api/transfers/settings', T);
  ok('ui voice: the recorder (voice-web.mjs) and its checks (voice.mjs), sigelo-contact\'s byte for byte, served as JavaScript; settings say voice (the computer keeps recordings), no mic (no shell)',
    vw.status === 200 && String(vw.headers['content-type']).startsWith('text/javascript') && vw.body === readFileSync(join(import.meta.dirname, '..', 'contact', 'voice-web.mjs'), 'utf8')
    && vv.status === 200 && vv.body === readFileSync(join(import.meta.dirname, '..', 'contact', 'voice.mjs'), 'utf8') && JSON.parse(vs.body).voice === true && JSON.parse(vs.body).mic === false, vs.body.slice(0, 200));
  // The four words in the page's language (design/words-l10n.md W3): four-words.mjs and the BIP-39 lists it imports, sigelo-contact's byte for byte.
  const fw = await Promise.all(['four-words', 'bip39-spanish', 'bip39-french', 'bip39-italian', 'bip39-portuguese'].map(async (f) => [f, await http(P, 'GET', `/${f}.mjs`, {})] as const));
  ok('ui four words: /four-words.mjs and the Spanish, French, Italian and Portuguese BIP-39 lists it imports, sigelo-contact\'s byte for byte, served as JavaScript',
    fw.every(([f, r]) => r.status === 200 && String(r.headers['content-type']).startsWith('text/javascript') && r.body === readFileSync(join(import.meta.dirname, '..', 'contact', `${f}.mjs`), 'utf8')), fw.map(([f, r]) => `${f} ${r.status}`).join(' '));
  const cj = await http(P, 'GET', '/call.mjs', {}), cs = await http(P, 'GET', '/api/calls', T), st2 = await http(P, 'GET', '/api/state', T);
  const ghost = await http(P, 'POST', '/api/calls/start', W, { to: 'did:sigelo:zNobody', sdp: 'v=0' }), noRoute = await http(P, 'POST', '/api/calls/route', W, { to: 'speaker' });
  ok('ui calls: the page\'s Phone (call.mjs, sigelo-contact\'s byte for byte) served as JavaScript; GET /api/calls answers no call, no speaker, no mic, no ring, no ringback (the page plays its own), no audio route (no shell; no POST /api/calls/route); state has call: null; a call to no contact refused 404',
    cj.status === 200 && String(cj.headers['content-type']).startsWith('text/javascript') && cj.body === readFileSync(join(import.meta.dirname, '..', 'contact', 'call.mjs'), 'utf8')
    && cs.status === 200 && JSON.parse(cs.body).call === null && JSON.stringify(JSON.parse(cs.body).can) === '{"speaker":false,"mic":false,"ring":false,"ringback":false,"route":false}'
    && (JSON.parse(st2.body) as { call?: unknown }).call === null && ghost.status === 404 && noRoute.status === 404, `${cs.body.slice(0, 200)} ${ghost.status} ${ghost.body.slice(0, 120)} ${noRoute.status}`);
  ok('ui devices: the page has a Devices view: camera by getUserMedia (feature-detected), an image file, paste; BarcodeDetector first, jsQR after', /getUserMedia/.test(js.body) && /enumerateDevices/.test(js.body)
    && /createImageBitmap/.test(js.body) && /BarcodeDetector/.test(js.body) && /\/qr-decode\.mjs/.test(js.body) && /\/api\/devices\/scan/.test(js.body));
  if (posixModes) {
    ok('ui: me.local.history.jsonl and me.local.ui.json are 0600', ['history.jsonl', 'ui.json'].every((x) => (statSync(join(humanDir, `me.local.${x}`)).mode & 0o777) === 0o600));
  }
  // Request bodies (UI-API.md "Bodies"): 256 KiB a route; POST /api/market/assets the base64 of a 2 MiB file, of 64 MiB
  // with digital: true; above, 413 body (a Content-Length over the cap before any byte is kept).
  {
    const MiB = 1024 * 1024, err = (r: Res): string => { try { return (JSON.parse(r.body) as { error: { check: string } }).error.check; } catch { return ''; } };
    const big = await http(P, 'POST', '/api/send', W, { to: 'did:sigelo:zNope', text: 'x'.repeat(300 * 1024) });
    ok('ui bodies: 256 KiB stays the cap of every other route (POST /api/send of 300 KiB → 413 body)', big.status === 413 && err(big) === 'body', `${big.status} ${big.body.slice(0, 200)}`);
    const su = await http(P, 'PUT', '/api/market/catalog', W, { name: 'Body Shop', country: 'DE', currency: 'EUR' });
    const clip = await http(P, 'POST', '/api/market/assets', W, { type: 'video/mp4', data: Buffer.alloc(MiB, 3).toString('base64') });
    ok('ui bodies: POST /api/market/assets takes a 1 MiB clip (1.4 MB of JSON)', su.status === 200 && clip.status === 200 && JSON.parse(clip.body).size === MiB, `${su.status} ${clip.status} ${clip.body.slice(0, 200)}`);
    const pdf = Buffer.alloc(10 * MiB, 7); pdf.write('%PDF-1.4');
    const dg = await http(P, 'POST', '/api/market/assets', W, { digital: true, type: 'application/pdf', data: pdf.toString('base64') });
    ok('ui bodies: digital: true takes a 10 MiB file (14 MB of JSON)', dg.status === 200 && JSON.parse(dg.body).size === 10 * MiB, `${dg.status} ${dg.body.slice(0, 200)}`);
    const over = await http(P, 'POST', '/api/market/assets', W, { type: 'video/mp4', data: Buffer.alloc(3 * MiB, 3).toString('base64') });
    ok('ui bodies: without digital: true, past the base64 of 2 MiB → 413 body', over.status === 413 && err(over) === 'body', `${over.status} ${over.body.slice(0, 200)}`);
    // A Content-Length past the digital cap: refused at once, nothing kept (a few bytes sent, then the socket closed).
    const early = await new Promise<Res>((resolve) => {
      const r = request({ host: '127.0.0.1', port: P, method: 'POST', path: '/api/market/assets', headers: { Host: `127.0.0.1:${P}`, ...W, 'Content-Length': String(ui.DIGITAL_BODY_MAX + 1) } }, (res) => {
        let b = ''; res.on('data', (d) => { b += d; }); res.on('end', () => { r.destroy(); resolve({ status: res.statusCode ?? 0, headers: res.headers, body: b }); });
      });
      r.on('error', () => resolve({ status: -1, headers: {}, body: '' }));
      r.write('{"digital":true,"data":"');
    });
    ok('ui bodies: a Content-Length past the base64 of 64 MiB → 413 body before the body is read, Connection: close',
      early.status === 413 && err(early) === 'body' && early.headers['connection'] === 'close' && ui.DIGITAL_BODY_MAX === Math.ceil(64 * MiB / 3) * 4 + 64 * 1024, `${early.status} ${early.body}`);
    // The parse: a long value without escapes read from the bytes, the rest parsed; escapes, a key twice, not an object: as JSON.parse says.
    const pb = (v: string): unknown => { try { return ui.parseBody(Buffer.from(v)); } catch (e) { return (e as { check?: string; status?: number }).status; } };
    const long = 'A'.repeat(2 * MiB), esc = JSON.stringify({ a: 1, data: `${'B'.repeat(2 * MiB)}\n"` }), twice = `{"data":"${long}","data":"x"}`;
    ok('ui bodies: parseBody: a long value out of the bytes as JSON.parse reads it; escapes, a duplicate key, nested and not-an-object as JSON.parse',
      JSON.stringify(pb(JSON.stringify({ x: { y: '"{' }, data: long, n: [1, '}'] }))) === JSON.stringify({ x: { y: '"{' }, data: long, n: [1, '}'] })
      && (pb(esc) as { data: string }).data === JSON.parse(esc).data && (pb(twice) as { data: string }).data === 'x'
      && pb(`[${JSON.stringify(long)}]`) === 400 && pb(`{"data":"${long}"`) === 400 && JSON.stringify(pb('')) === '{}');
    // Memory: a page server in a child whose V8 heap is capped at 24 MiB takes a 10 MiB file (14 MB of base64): the text
    // is the bytes once and one string outside the heap, so the heap at the route grows by less than 4 MiB.
    const child = spawn(process.execPath, ['--max-old-space-size=24', '--input-type=module', '-e', `
      const { pageServer, UI_BODY_CAPS } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, 'sigelo-agent-ui.ts')).href)});
      let port = 0;
      const heap = () => Math.round(process.memoryUsage().heapUsed / 1024);
      const { server, token } = pageServer({ port: () => port, has: () => true, caps: UI_BODY_CAPS, dispatch: async (m, u, b) => [200, m === 'GET' ? { heap: heap() } : { size: Buffer.from(b.data, 'base64').length, heap: heap() }] });
      server.listen(0, '127.0.0.1', () => { port = server.address().port; console.log(JSON.stringify({ port, token })); });
      process.stdin.on('end', () => process.exit(0)); process.stdin.resume();
    `], { stdio: ['pipe', 'pipe', 'pipe'] });
    let cerr = ''; child.stderr.on('data', (d) => { cerr += d; });
    const ci = await new Promise<{ port: number; token: string } | null>((resolve) => { child.stdout.once('data', (d) => resolve(JSON.parse(String(d)))); child.once('exit', () => resolve(null)); });
    let base = NaN, at: Res = { status: 0, headers: {}, body: '' };
    if (ci !== null) {
      const CW = { 'X-Sigelo-Token': ci.token, Origin: `http://127.0.0.1:${ci.port}`, 'Content-Type': 'application/json' };
      base = (JSON.parse((await http(ci.port, 'GET', '/api/x', CW)).body) as { heap: number }).heap;
      at = await http(ci.port, 'POST', '/api/market/assets', CW, { digital: true, type: 'application/pdf', data: pdf.toString('base64') }).catch(() => at);
    }
    child.stdin.end();
    const got = at.status === 200 ? JSON.parse(at.body) as { size: number; heap: number } : null;
    ok('ui bodies: a 10 MiB upload under a 24 MiB V8 heap: 200, the heap at the route < 4 MiB over the page\'s own',
      got !== null && got.size === 10 * MiB && got.heap - base < 4096, `${at.status} base ${base} KiB, at the route ${got?.heap} KiB ${cerr.slice(-300)}`);
  }
  let second = '';
  try { await ui.startUi({ identity: human, agents: agentsDir, carrier: unreachable }); } catch (e) { second = (e as Error).message; }
  ok('ui: a second page on the same file is refused (pid lock)', second.includes(`is open in sigelo-agent ui (pid ${process.pid})`), second);
  const inbox = spawnSync('node', [CLI, 'inbox'], { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME: H, SIGELO_IDENTITY: human }, encoding: 'utf8' });
  ok('ui: a CLI inbox on the page\'s file is refused, exit 1, saying why', inbox.status === 1 && inbox.stderr.includes('a CLI inbox would take its relay session and its messages'), inbox.stderr);
  const pageEnv = { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME: H, SIGELO_IDENTITY: human };
  const sendBusy = spawnSync('node', [CLI, 'send', 'bob', 'hi'], { env: pageEnv, encoding: 'utf8' });
  ok('ui: a CLI send on the page\'s file is refused too (no queue beside a page), exit 1', sendBusy.status === 1 && sendBusy.stderr.includes('a CLI send would take its relay session'), sendBusy.stderr);
  const enrolBusy = spawnSync('node', [CLI, 'enrol', '--name', 'w', '--identity', human], { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME: H }, encoding: 'utf8' });
  ok('ui: a CLI enrol by code as the page\'s identity is refused, exit 1, use the page; no worker in the roster',
    enrolBusy.status === 1 && enrolBusy.stderr.includes('enrol would take its relay session') && enrolBusy.stderr.includes('Use the page')
      && !readFileSync(human.replace(/\.json$/, '.keeper.json'), 'utf8').includes('"w"'), enrolBusy.stderr);
  let inside = '';
  try { await ui.startUi({ identity: join(agentsDir, 'me.local.json'), agents: agentsDir }); } catch (e) { inside = (e as Error).message; }
  ok('ui: a human file in the agents\' directory is refused', inside.includes('agents\' directory'), inside);
  await page.close();
  ok('ui: closing removes the pid lock', !existsSync(ui.lockPath(human)));
  // GIFs (design/gifs.md; UI-API.md "GIFs"): through the page's own relay only (a fake one here), opt-in, Recent and
  // Favourites kept on this device; nothing of the page's own request (its token, its Origin) reaches the relay. The relay
  // wants a login for a ticket first (POST /gifs/session, relay/gifs.mjs): the fake answers /gifs*, the test relay the rest
  // (the page's login and session).
  if (!hasRelay()) console.log(`SKIP ui gifs: ${NO_RELAY}`);
  else {
    const { createServer, request: forward } = await import('node:http');
    mkdirSync(join(H, 'gifrelay'), { recursive: true });
    const real = await startTestRelay(join(H, 'gifrelay'));
    const seen: { url: string; method: string; headers: Record<string, unknown>; body?: string }[] = [];
    const TICKET = 'Tk'.repeat(11);
    let refuseSession = false;
    const LOOP = Buffer.concat([Buffer.from('00000018667479706d703432', 'hex'), Buffer.alloc(4084, 5)]), STILL = Buffer.from('89504e470d0a1a0a00000000', 'hex');
    const fake = createServer((req, res) => {
      const u = new URL(req.url ?? '/', 'http://relay');
      if (!u.pathname.startsWith('/gifs')) {
        const f = forward({ host: '127.0.0.1', port: real.ports.http, method: req.method, path: req.url, headers: req.headers }, (r2) => { res.writeHead(r2.statusCode ?? 502, r2.headers); r2.pipe(res); });
        f.on('error', () => { res.writeHead(502); res.end(); });
        return req.pipe(f);
      }
      const x: (typeof seen)[number] = { url: req.url ?? '', method: req.method ?? '', headers: { ...req.headers } };
      seen.push(x);
      if (u.pathname === '/gifs/session') {
        const parts: Buffer[] = [];
        req.on('data', (c: Buffer) => parts.push(c));
        req.on('end', () => {
          x.body = Buffer.concat(parts).toString('utf8');
          // A refusal is written whole, then the socket ends (Connection: close): never a kept socket closed under the next call.
          res.writeHead(refuseSession ? 401 : 200, { 'content-type': 'application/json', ...(refuseSession && { connection: 'close' }) });
          res.end(JSON.stringify(refuseSession ? { ok: false, check: 'gifs_login', detail: 'the login was refused (pow): prove work' } : { ok: true, ticket: TICKET, ttl: 1800 }));
        });
        return;
      }
      if (u.pathname !== '/gifs/status' && u.searchParams.get('t') !== TICKET) { res.writeHead(401, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: false, check: 'gifs_login', detail: 'no ticket' })); }
      if (u.pathname === '/gifs/status') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ configured: true })); }
      if (u.pathname === '/gifs' && u.searchParams.get('q') === 'off') { res.writeHead(503, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: false, check: 'gifs_off', detail: 'GIF search is off on this relay' })); }
      if (u.pathname === '/gifs') { res.writeHead(200, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ ok: true, results: [{ id: '101', title: 'cat 101', url: '/gifs/101', preview: '/gifs/101/still', w: 220, h: 124 }, { id: 'bad id', title: 'x' }], next: '24' })); }
      if (u.pathname === '/gifs/101') { res.writeHead(200, { 'content-type': 'video/mp4' }); return res.end(LOOP); }
      if (u.pathname === '/gifs/101/still') { res.writeHead(200, { 'content-type': 'image/png' }); return res.end(STILL); }
      res.writeHead(404, { 'content-type': 'application/json' }); res.end('{"ok":false,"check":"gifs_unknown"}');
    });
    fake.keepAliveTimeout = 0;   // an idle socket is never closed by this fake while the checks run
    await new Promise<void>((r) => fake.listen(0, '127.0.0.1', () => r()));
    const gseen = () => seen.filter((x) => x.url.startsWith('/gifs'));
    const fp = (fake.address() as { port: number }).port;
    const gp = await ui.startUi({ identity: human, agents: agentsDir, carrier: { relay: 'relay.test', endpoints: { 'relay.test': { mqtt: `mqtt://127.0.0.1:${real.ports.tcp}`, http: `http://127.0.0.1:${fp}` } } } });
    const GT = { 'X-Sigelo-Token': gp.token }, GW = { ...GT, Origin: `http://127.0.0.1:${gp.port}`, 'Content-Type': 'application/json' };
    const gj = async (method: string, path: string, body?: unknown): Promise<{ status: number; j: Record<string, any> }> => { const r = await http(gp.port, method, path, method === 'GET' ? GT : GW, body); return { status: r.status, j: JSON.parse(r.body) as Record<string, any> }; };
    const l0 = await gj('GET', '/api/gifs'), s0 = await gj('GET', '/api/settings'), q0 = await gj('GET', '/api/gifs/search?q=cats');
    ok('ui gifs: off by default (settings gif_search false, GET /api/gifs search false, no lists); a search refused 409 gifs_opt_in, the relay never asked',
      l0.status === 200 && l0.j['search'] === false && l0.j['recent'].length === 0 && l0.j['favourites'].length === 0 && s0.j['gif_search'] === false && q0.status === 409 && q0.j['error'].check === 'gifs_opt_in' && gseen().length === 0, JSON.stringify([l0.j, q0.j]));
    const on = await gj('POST', '/api/settings', { gif_search: true });
    // A ticket login the relay refuses: a clear error on the search, never an empty answer; no search sent.
    refuseSession = true;
    const qr = await gj('GET', '/api/gifs/search?q=cats');
    ok('ui gifs: a ticket login the relay refuses → GET /api/gifs/search 502 gifs_login, no search sent', qr.status === 502 && qr.j['error']?.check === 'gifs_login' && qr.j['results'] === undefined
      && gseen().length === 1 && gseen()[0]!.url === '/gifs/session', JSON.stringify([qr, gseen().map((x) => x.url)]));
    refuseSession = false;
    const q1 = await gj('GET', '/api/gifs/search?q=funny%20cats&limit=12');
    const asked = gseen().at(-1)!, au = new URL(asked.url, 'http://relay'), login = gseen().filter((x) => x.url === '/gifs/session').at(-1)!;
    const lb = JSON.parse(login.body ?? '{}') as Record<string, unknown>;
    ok('ui gifs: the ticket login: POST /gifs/session with the login fields only, neither the page\'s token nor its Origin or cookie',
      login.method === 'POST' && Object.keys(lb).sort().join() === 'client_id,password,username' && !JSON.stringify(login).includes(gp.token) && login.headers['origin'] === undefined && login.headers['cookie'] === undefined, JSON.stringify(login));
    ok('ui gifs: on (POST /api/settings gif_search) → GET /api/gifs/search through the page\'s relay: {results: [{id, title, w, h, preview}], next}; a bad id dropped',
      on.j['gif_search'] === true && q1.status === 200 && q1.j['results'].length === 1 && q1.j['results'][0].id === '101' && q1.j['results'][0].preview === true && q1.j['results'][0].w === 220 && q1.j['next'] === '24'
        && au.pathname === '/gifs' && au.searchParams.get('q') === 'funny cats' && au.searchParams.get('limit') === '12' && au.searchParams.get('t') === TICKET && [...au.searchParams.keys()].sort().join() === 'limit,q,t', JSON.stringify(q1.j));
    ok('ui gifs: the relay gets neither the page\'s token nor its Origin or cookie', !JSON.stringify(asked.headers).includes(gp.token) && asked.headers['origin'] === undefined && asked.headers['cookie'] === undefined, JSON.stringify(asked.headers));
    const off = await gj('GET', '/api/gifs/search?q=off'), still = await gj('GET', '/api/gifs/still?id=101');
    ok('ui gifs: the relay\'s 503 gifs_off said as gifs_off; a still → {id, type, data}', off.status === 503 && off.j['error'].check === 'gifs_off' && still.j['type'] === 'image/png' && Buffer.from(still.j['data'], 'base64').equals(STILL), JSON.stringify(off.j));
    const bad = await gj('POST', '/api/gifs/send', { to: 'did:sigelo:zNope', id: '101' }), l1 = await gj('GET', '/api/gifs');
    ok('ui gifs: POST /api/gifs/send to no contact → refused, nothing kept in Recent', bad.status >= 400 && l1.j['recent'].length === 0, JSON.stringify(bad.j));
    const fav = await gj('POST', '/api/gifs/favourite', { id: '101', on: true, title: 'cat 101', w: 220, h: 124 });
    ok('ui gifs: Save to favourites → kept here with its sha256 and size', fav.status === 200 && fav.j['favourites'][0]?.id === '101' && fav.j['favourites'][0].fav === true && fav.j['favourites'][0].size === LOOP.length && /^[0-9a-f]{64}$/.test(fav.j['favourites'][0].sha256), JSON.stringify(fav.j));
    await gj('POST', '/api/settings', { gif_search: false });
    const n0 = gseen().length, file = await gj('GET', `/api/gifs/file?sha256=${fav.j['favourites'][0].sha256}`), st2 = await gj('GET', '/api/gifs/still?id=101'), q2 = await gj('GET', '/api/gifs/search?q=cats');
    ok('ui gifs: search off again: a kept GIF\'s loop and still from this device (the relay not asked), a search 409 gifs_opt_in',
      file.status === 200 && file.j['name'] === 'cat-101-101.gif.mp4' && Buffer.from(file.j['data'], 'base64').equals(LOOP) && st2.status === 200 && q2.j['error']?.check === 'gifs_opt_in' && gseen().length === n0, JSON.stringify(file.j).slice(0, 200));
    const rm = await gj('POST', '/api/gifs/remove', { id: '101' }), gone = await gj('GET', '/api/gifs/file?id=101');
    ok('ui gifs: Remove → out of Favourites and Recent, its bytes gone', rm.j['favourites'].length === 0 && rm.j['recent'].length === 0 && gone.status === 404 && gone.j['error'].check === 'gifs_unknown', JSON.stringify(rm.j));
    ok('ui gifs: the page served has the panel, the inline @gif search, the loop bubble and the Privacy switch',
      ['\'/api/gifs/send\'', '/api/gifs/search?q=', 'GIF search through the relay', '@gif', 'gifbadge', 'function gifSearchSource', '/api/gifs/status', '/api/stickers/send', 'Save as sticker'].every((x) => js.body.includes(x)));
    // The relay's GIF search said (GET /gifs/status, nothing else asked), then kept: the app shows its switch only then.
    const n1 = gseen().length, st1 = await gj('GET', '/api/gifs/status'), stB = await gj('GET', '/api/gifs/status');
    ok('ui gifs: GET /api/gifs/status → {configured: true} from the relay\'s GET /gifs/status, asked once (kept)', st1.status === 200 && st1.j['configured'] === true && stB.j['configured'] === true
      && gseen().slice(n1).map((x) => x.url).join() === '/gifs/status', JSON.stringify([st1.j, gseen().slice(n1).map((x) => x.url)]));
    // This app's GIFs (none here yet), the stickers: saved from a picture's bytes, listed, read, sent (no such contact: refused), removed.
    const loc = await gj('GET', '/api/gifs/local?q=cat');
    ok('ui gifs: GET /api/gifs/local → {gifs: []} with no GIF in a chat; the relay not asked', loc.status === 200 && Array.isArray(loc.j['gifs']) && loc.j['gifs'].length === 0 && gseen().length === n1 + 1, JSON.stringify(loc.j));
    // A PNG the cleaner reads (IHDR, IDAT, IEND; CRCs not checked there) with nothing to remove: kept byte for byte.
    const pch = (t: string, d: Buffer): Buffer => Buffer.concat([Buffer.from([0, 0, d.length >> 8, d.length & 255]), Buffer.from(t, 'latin1'), d, Buffer.alloc(4)]);
    const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), pch('IHDR', Buffer.alloc(13, 1)), pch('IDAT', Buffer.alloc(40, 3)), pch('IEND', Buffer.alloc(0))]);
    const badS = await gj('POST', '/api/stickers/save', { name: 'x.txt', data: Buffer.from('hello world').toString('base64') });
    const sv = await gj('POST', '/api/stickers/save', { name: 'My Cat.png', data: PNG.toString('base64') }), again = await gj('POST', '/api/stickers/save', { name: 'other.png', data: PNG.toString('base64') });
    const sid = sv.j['sticker']?.id, sf = await gj('GET', `/api/stickers/file?id=${sid}`), sl = await gj('GET', '/api/stickers');
    ok('ui stickers: Save as sticker keeps a picture (its kind by its bytes: not a picture refused 400), named from its name, once per picture; listed; its bytes read back',
      badS.status === 400 && sv.status === 200 && /^[0-9a-f]{16}$/.test(sid) && sv.j['sticker'].name === 'my-cat.png' && sv.j['sticker'].type === 'image/png' && again.j['stickers'].length === 1
        && sf.status === 200 && Buffer.from(sf.j['data'], 'base64').equals(PNG) && sl.j['stickers'].length === 1, JSON.stringify([badS.j, sv.j, sl.j]));
    // A sticker is kept clean (apps/contact/metadata.mjs): a picture's text chunks go before it is kept.
    const PNG2 = Buffer.concat([PNG.subarray(0, 33), pch('IDAT', Buffer.alloc(40, 4)), pch('IEND', Buffer.alloc(0))]);
    const tagged = Buffer.concat([PNG2.subarray(0, 33), pch('tEXt', Buffer.from('Author\0Ann Example')), PNG2.subarray(33)]), sv2 = await gj('POST', '/api/stickers/save', { name: 'tagged.png', data: tagged.toString('base64') });
    const sf2 = sv2.j['sticker'] ? await gj('GET', `/api/stickers/file?id=${sv2.j['sticker'].id}`) : { j: {} as Record<string, any> };
    ok('ui stickers: a picture saved as a sticker loses its metadata (an Author text chunk gone, the rest kept)', sv2.status === 200 && !Buffer.from(sf2.j['data'] ?? '', 'base64').includes('Ann Example') && Buffer.from(sf2.j['data'] ?? '', 'base64').equals(PNG2), JSON.stringify(sv2.j).slice(0, 200));
    await gj('POST', '/api/stickers/remove', { id: sv2.j['sticker']?.id });
    const ss = await gj('POST', '/api/stickers/send', { to: 'did:sigelo:zNope', id: sid, caption: 'hi' }), sbad = await gj('POST', '/api/stickers/send', { to: 'did:sigelo:zNope', id: sid, caption: '\u0007' });
    const sr = await gj('POST', '/api/stickers/remove', { id: sid }), sgone = await gj('GET', `/api/stickers/file?id=${sid}`);
    ok('ui stickers: send to no contact refused; a caption with a control character refused 400; Remove → gone, its bytes too',
      ss.status >= 400 && sbad.status === 400 && sr.j['stickers'].length === 0 && sgone.status === 404, JSON.stringify([ss.j, sbad.j, sr.j]));
    await gp.close();
    fake.close();
    await real.close?.();
  }
  // No relay from the caller or SIGELO_RELAY: the setting kept above is the carrier's own relay at the next start.
  {
    const noEnv = process.env['SIGELO_RELAY'];
    delete process.env['SIGELO_RELAY'];
    const ends = { 'relay.sigelo.ai': unreachable.endpoints['relay.test'], 'corp.example.com': unreachable.endpoints['relay.test'] };
    const again = await ui.startUi({ identity: human, agents: agentsDir, carrier: { endpoints: ends, registry: false } });
    try {
      const g = async (path: string, method = 'GET', body?: unknown) => JSON.parse((await http(again.port, method, path, method === 'POST' ? { 'X-Sigelo-Token': again.token, Origin: `http://127.0.0.1:${again.port}`, 'Content-Type': 'application/json' } : { 'X-Sigelo-Token': again.token }, body)).body);
      const st2 = await g('/api/settings'), me2 = await g('/api/me');
      ok('ui settings: nothing fixed → the setting is the relay in use at the next start (me.relay corp.example.com)', st2.fixed === null && st2.in_use === 'corp.example.com' && me2.relay === 'corp.example.com', JSON.stringify([st2, me2.relay]));
      const back = await g('/api/settings', 'POST', { relay: '' }), rel = await g('/api/relays');
      ok('ui settings: "" → back to relay.sigelo.ai (in use until the next start: corp.example.com); GET /api/relays with no registry → []', back.relay === 'relay.sigelo.ai' && back.in_use === 'corp.example.com'
        && Array.isArray(rel.relays) && rel.relays.length === 0, JSON.stringify([back, rel]));
    } finally { await again.close(); if (noEnv !== undefined) process.env['SIGELO_RELAY'] = noEnv; }
  }

  // The CLI: no identity → keeper --from-words, once; then the page, for the DID of the words.
  const env = { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME: H, SIGELO_RELAY: 'relay.test', SIGELO_SHORT_RELAY: 'relay.test', SIGELO_RELAY_REGISTRY: 'off', SIGELO_RELAY_ENDPOINTS: JSON.stringify(unreachable.endpoints) };
  const bare = spawnSync('node', [CLI, 'ui', '--no-open'], { env, encoding: 'utf8' });
  ok('ui (CLI), first run with no identity: exit 2, points to keeper --from-words', bare.status === 2 && bare.stderr.includes('sigelo-agent keeper --from-words'), bare.stderr);
  const oldFlag = spawnSync('node', [CLI, 'ui', '--no-recovery', '--no-open'], { env, encoding: 'utf8' });
  ok('ui (CLI) --no-recovery: gone, exit 2, the words instead', oldFlag.status === 2 && oldFlag.stderr.includes('keeper --from-words'), oldFlag.stderr);
  const inAgents = spawnSync('node', [CLI, 'ui', '--no-open'], { env: { ...env, SIGELO_HUMAN: join(H, '.config', 'moadim', 'me.local.json') }, encoding: 'utf8' });
  ok('ui (CLI): SIGELO_HUMAN in the agents\' directory → exit 2', inAgents.status === 2 && inAgents.stderr.includes('agents\' directory'), inAgents.stderr);
  const made = join(H, '.config', 'sigelo', 'me.local.json'), mw = newRoot();
  const kp = spawnSync('node', [CLI, 'keeper', '--from-words'], { env, input: mw, encoding: 'utf8' });
  const first = (JSON.parse(kp.stdout || '{}') as { me?: { did: string } }).me;
  const cli = spawn('node', [CLI, 'ui', '--no-open'], { env });
  let out = '', err = '';
  cli.stdout.on('data', (d) => { out += d; }); cli.stderr.on('data', (d) => { err += d; });
  const end = Date.now() + 20000;
  while (!(/http:\/\/127\.0\.0\.1:\d+\/#t=[0-9a-f]{32}/.test(out) && err.includes('Ctrl-C stops it')) && Date.now() < end) await new Promise((r) => setTimeout(r, 100));
  const url = /http:\/\/127\.0\.0\.1:(\d+)\/#t=([0-9a-f]{32})/.exec(out);
  const meRes = url ? await http(Number(url[1]), 'GET', '/api/me', { 'X-Sigelo-Token': url[2]! }) : null;
  ok('ui (CLI): the link with its key only on stdout; stderr (a service\'s log) names the address and the file', url !== null && !/#t=/.test(err) && err.includes(`your page (experimental): http://127.0.0.1:${url[1]}/ `) && err.includes(ui.urlPath(made)), err);
  ok('ui (CLI) after keeper --from-words: the page answers for the root identity of the words',
    kp.status === 0 && existsSync(made) && first?.did !== undefined && meRes?.status === 200 && (JSON.parse(meRes.body) as { did: string }).did === first.did, `${kp.stderr}\n${out}\n${err}`);
  // A page runs on the file (the login service, service install --ui): ui again prints its address (opened in the browser
  // without --no-open) instead of refusing; the address in <file>.ui.url, 0600, gone when the page stops.
  const reopen = spawnSync('node', [CLI, 'ui', '--no-open'], { env, encoding: 'utf8' }), uf = ui.urlPath(made);
  ok('ui (CLI) while a page runs on the file: its address printed (the same link), exit 0, "runs already"; the address file 0600',
    reopen.status === 0 && url !== null && reopen.stdout.trim() === url[0] && reopen.stderr.includes('your page runs already') && readFileSync(uf, 'utf8').trim() === url[0]
      && (!posixModes || (statSync(uf).mode & 0o777) === 0o600), reopen.stdout + reopen.stderr);
  const busyApp = spawnSync('node', [CLI, 'ui', '--app'], { env, encoding: 'utf8', input: '' });
  ok('ui --app while a page runs: still refused (a shell needs its own page)', busyApp.status !== 0, busyApp.stderr);
  const exited = new Promise<number | null>((r) => cli.on('close', r));
  cli.kill('SIGTERM');
  const code = await exited;
  // Windows has no SIGTERM: kill() ends the process at once, no handler runs and the lock file
  // stays; a dead pid in it holds nothing (lockHolder checks the pid), so the next ui starts.
  ok('ui (CLI): SIGTERM stops it, exit 0, lock gone (Windows: ended at once, the stale lock holds nothing)',
    posixModes ? code === 0 && !existsSync(ui.lockPath(made)) && !existsSync(ui.urlPath(made)) : code !== 0 && ui.uiHolder(made) === null);

  // End to end against the relay the contact tests use, in this process.
  if (!hasRelay()) console.log(`SKIP ui end to end: ${NO_RELAY}`);
  else {
    const relay = await startTestRelay(H), endpoints = relay.endpoints;
    const open = async (n: string) => {
      const d = join(H, n);
      mkdirSync(join(d, 'agents'), { recursive: true, mode: 0o700 });
      const words = newRoot();
      fromWords(join(d, 'me.local.json'), words);
      const u = await ui.startUi({ identity: join(d, 'me.local.json'), agents: join(d, 'agents'), carrier: { relay: 'relay.test', shortRelay: 'relay.test', registry: false, endpoints } });
      const call = async (method: string, path: string, body?: unknown): Promise<Record<string, any>> => {
        const r = await http(u.port, method, path, method === 'POST' ? { 'X-Sigelo-Token': u.token, Origin: `http://127.0.0.1:${u.port}`, 'Content-Type': 'application/json' } : { 'X-Sigelo-Token': u.token }, body ?? (method === 'POST' ? {} : undefined));
        return { ...(JSON.parse(r.body) as object), http: r.status };
      };
      return { u, call, dir: d, words };
    };
    const until = async <T>(f: () => Promise<T | undefined>, ms = 15000): Promise<T | undefined> => { const e = Date.now() + ms; for (;;) { const v = await f(); if (v || Date.now() > e) return v; await new Promise((r) => setTimeout(r, 200)); } };
    const A = await open('alice'), B = await open('bob');
    try {
      const inv = await A.call('POST', '/api/invite', { name: 'bob' });
      ok('ui e2e: invite → an 8-character code and the relay\'s expiry, about 10 minutes', /^[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(String(inv['short'])) && Math.abs(inv['short_exp'] - Date.now() / 1000 - 600) < 30 && inv['code']?.startsWith('sgl1'), JSON.stringify(inv));
      const pend = await A.call('GET', '/api/state');
      ok('ui e2e: the state lists it pending, with the short code and its expiry', pend['pending'].invites.some((x: { id: string; short: string }) => x.id === inv['id'] && x.short === inv['short']));
      ok('ui e2e: accept with tier own → 400 (own is detected, never asked)', (await B.call('POST', '/api/accept', { code: 'K7F3-Q9ZP', tier: 'own' }))['http'] === 400);
      const acc = await B.call('POST', '/api/accept', { code: String(inv['short']).toLowerCase().replace('-', ' '), name: 'alice', tier: 'quiet' });
      ok('ui e2e: accept, the short code as typed (lower case, a space), tier quiet → connected, with the four words, filed quiet', acc['status'] === 'connected' && /^\w+ \w+ \w+ \w+$/.test(acc['contact']?.fingerprint)
        && acc['contact']?.tier === 'quiet', JSON.stringify(acc));
      const bob = await until(async () => ((await A.call('GET', '/api/state'))['groups'].contacts as { name: string; did: string; words: string; words_checked: boolean }[]).find((c) => c.name === 'bob'));
      ok('ui e2e: the inviter\'s page files the contact, the same four words, not yet checked, tier friend (the default), under Contacts', bob?.words === acc['contact']?.fingerprint && bob?.words_checked === false
        && (bob as unknown as { tier: string }).tier === 'friend', JSON.stringify(bob));
      const tq = await A.call('POST', '/api/tier', { contact: bob!.did, tier: 'own' });
      const inMine = ((await A.call('GET', '/api/state'))['groups'].mine as { did: string; tier: string }[]).find((c) => c.did === bob!.did);
      ok('ui e2e: /api/tier own → {did, name, tier}; the contact moves to Mine', tq['http'] === 200 && tq['tier'] === 'own' && tq['name'] === 'bob' && inMine?.tier === 'own', JSON.stringify(tq));
      // Ask again (UI-API.md POST /api/host/ask): sent to an own agent (sigelo-host-set/0 {ask: "caps"}; a page drops it, a host answers).
      const ha = await A.call('POST', '/api/host/ask', { contact: bob!.did });
      ok('ui e2e: /api/host/ask to a contact of tier own → sent', ha['http'] === 200 && ha['did'] === bob!.did && ha['status'] === 'sent', JSON.stringify(ha));
      const tf = await A.call('POST', '/api/tier', { contact: bob!.did, tier: 'friend' });
      const hn = await A.call('POST', '/api/host/ask', { contact: bob!.did });
      ok('ui e2e: /api/host/ask to one not mine → 409 host_not_own', hn['http'] === 409 && hn['error']?.check === 'host_not_own', JSON.stringify(hn));
      ok('ui e2e: /api/tier back to friend; a bad tier → 400; no contact → 404', tf['tier'] === 'friend' && (await A.call('POST', '/api/tier', { contact: bob!.did, tier: 'vip' }))['http'] === 400
        && (await A.call('POST', '/api/tier', { contact: 'did:sigelo:zNope', tier: 'quiet' }))['http'] === 404);
      // Presence: bob's page lets alice see when bob is online; alice's state shows it, then nothing once denied.
      const bobAt = async () => ((await A.call('GET', '/api/state'))['groups'].contacts as { did: string; online: boolean | null; last_seen: number | null; presence: string; busy: boolean }[]).find((c) => c.did === bob!.did);
      const p0 = await bobAt();
      ok('ui busy marks: a contact\'s record carries busy (UI-API.md "Busy marks"), false without a mark', p0?.busy === false, JSON.stringify(p0));
      ok('ui presence: by default alice reads nothing of bob (online null), and bob sees nothing of her (presence deny)', p0?.online === null && p0?.last_seen === null && p0?.presence === 'deny', JSON.stringify(p0));
      const pa = await B.call('POST', '/api/presence', { contact: acc['contact'].did, allow: true });
      const on = await until(async () => ((await bobAt())?.online === true ? true : undefined));
      ok('ui presence: /api/presence {allow: true} on bob\'s page → {presence: allow}; alice\'s page shows bob online', pa['http'] === 200 && pa['presence'] === 'allow' && on === true, JSON.stringify(pa));
      const bad = await B.call('POST', '/api/presence', { contact: acc['contact'].did, allow: 'yes' });
      const pd = await B.call('POST', '/api/presence', { contact: acc['contact'].did, allow: false });
      const gone = await until(async () => ((await bobAt())?.online === null ? true : undefined));
      ok('ui presence: allow not a boolean → 400; {allow: false} → deny, and alice\'s page knows nothing again (null, not offline)', bad['http'] === 400 && pd['presence'] === 'deny' && gone === true, JSON.stringify([bad, pd]));
      const paired = (await A.call('GET', '/api/state'))['pending'].paired as { id: string; paired: string }[];
      ok('ui e2e: the pairing view finds its code paired', paired.some((x) => x.id === inv['id'] && x.paired === bob?.did));
      await A.call('POST', '/api/words', { contact: bob!.did, match: true });
      await B.call('POST', '/api/words', { contact: acc['contact'].did, match: true });
      const checked = ((await A.call('GET', '/api/state'))['groups'].contacts as { did: string; words_checked: boolean }[]).find((c) => c.did === bob!.did);
      ok('ui e2e: "They match" is kept', checked?.words_checked === true);
      const sent = await A.call('POST', '/api/send', { to: bob!.did, text: 'hello bob' });
      ok('ui e2e: send → sent', sent['http'] === 200 && sent['status'] === 'sent' && sent['kind'] === 'out', JSON.stringify(sent));
      const got = await until(async () => ((await B.call('GET', '/api/state'))['groups'].contacts as { did: string; unread: number; last: { text: string } }[]).find((c) => c.unread > 0));
      ok('ui e2e: the other page receives it: unread 1, last message', got?.unread === 1 && got.last.text === 'hello bob', JSON.stringify(got));
      const msgs = await B.call('GET', `/api/messages?contact=${encodeURIComponent(acc['contact'].did)}`);
      ok('ui e2e: messages → the text, from them; read once shown', msgs['messages']?.[0]?.text === 'hello bob' && msgs['messages'][0].dir === 'in'
        && ((await B.call('GET', '/api/state'))['groups'].contacts as { unread: number }[])[0]?.unread === 0);
      const msgs2 = await B.call('GET', `/api/messages?contact=${encodeURIComponent(acc['contact'].did)}`);
      ok('ui unread position: GET /api/messages → unread_from, the n of the first message unread before this look; the next look: null',
        msgs['unread_from'] === msgs['messages'][0].n && msgs2['unread_from'] === null, JSON.stringify([msgs['unread_from'], msgs2['unread_from']]));
      // Seen receipts (UI-API.md): bob's page showed it, so a receipt went inside the envelope; alice's message turns seen.
      type Msg = { dir: string; text: string; status: string };
      const msgsOf = async (P: typeof A, d: string): Promise<Msg[]> => ((await P.call('GET', `/api/messages?contact=${encodeURIComponent(d)}`))['messages'] ?? []) as Msg[];
      const seenA = await until(async () => (await msgsOf(A, bob!.did)).find((m) => m.text === 'hello bob' && m.status === 'seen'));
      ok('ui seen receipts: once bob\'s page shows it, alice\'s message is seen (✓✓); the receipt is no message on either side', seenA !== undefined
        && !(await msgsOf(A, bob!.did)).some((m) => m.dir === 'in') && (await msgsOf(B, acc['contact'].did)).length === 1);
      await B.call('POST', '/api/send', { to: acc['contact'].did, text: 'hi alice ‮evil' });
      const back = await until(async () => ((await A.call('GET', `/api/messages?contact=${encodeURIComponent(bob!.did)}`))['messages'] as { dir: string; text: string }[]).find((m) => m.dir === 'in'));
      ok('ui e2e: and back; history keeps both, a bidi override as \\u escape in the JSON', back?.text === 'hi alice ‮evil'
        && readFileSync(join(A.dir, 'me.local.history.jsonl'), 'utf8').split('\n').filter(Boolean).length >= 3);
      const seenB = await until(async () => (await msgsOf(B, acc['contact'].did)).find((m) => m.dir === 'out' && m.status === 'seen'));
      ok('ui seen receipts: and back: bob\'s message seen once alice\'s page showed it', seenB !== undefined);
      // Read as seen (UI-API.md): the app looks with peek=1 (no mark moves, no receipt) and marks up to the message seen on the
      // screen (POST /api/read upto); the rest stay unread; no upto: all. A second apart, so the receipts' seconds tell them apart.
      {
        const ad = acc['contact'].did, unreadB = async () => ((await B.call('GET', '/api/state'))['groups'].contacts as { did: string; unread: number }[]).find((c) => c.did === ad)?.unread;
        await A.call('POST', '/api/send', { to: bob!.did, text: 'seen one' });
        await new Promise((r) => setTimeout(r, 1100));
        await A.call('POST', '/api/send', { to: bob!.did, text: 'seen two' });
        const two = await until(async () => ((await unreadB()) === 2 ? true : undefined));
        type Pm = { n: number; dir: string; text: string };
        const p1 = await B.call('GET', `/api/messages?contact=${encodeURIComponent(ad)}&peek=1`), one = (p1['messages'] as Pm[]).find((m) => m.text === 'seen one'), tw = (p1['messages'] as Pm[]).find((m) => m.text === 'seen two');
        const p2 = await B.call('GET', `/api/messages?contact=${encodeURIComponent(ad)}&peek=1`);
        ok('ui read as seen: GET /api/messages?peek=1 → unread_from the first unread, again at the next look; nothing read (unread 2)',
          two === true && p1['unread_from'] === one?.n && p2['unread_from'] === one?.n && (await unreadB()) === 2, JSON.stringify([p1['unread_from'], p2['unread_from'], one?.n]));
        const r1 = await B.call('POST', '/api/read', { contact: ad, upto: one!.n }), r1b = await B.call('POST', '/api/read', { contact: ad, upto: one!.n });
        const p3 = await B.call('GET', `/api/messages?contact=${encodeURIComponent(ad)}&peek=1`);
        const seen1 = await until(async () => ((await msgsOf(A, bob!.did)).find((m) => m.text === 'seen one')?.status === 'seen' ? true : undefined));
        const st2 = (await msgsOf(A, bob!.did)).find((m) => m.text === 'seen two')?.status;
        ok('ui read as seen: POST /api/read {contact, upto} → moved, the rest unread (1, unread_from the next); again: not moved; the receipt covers the one seen only',
          r1['http'] === 200 && r1['moved'] === true && r1b['moved'] === false && (await unreadB()) === 1 && p3['unread_from'] === tw?.n && seen1 === true && st2 === 'sent', JSON.stringify([r1, r1b, p3['unread_from'], st2]));
        const r2 = await B.call('POST', '/api/read', { contact: ad }), bad = await B.call('POST', '/api/read', { contact: ad, upto: 'x' });
        const seen2 = await until(async () => ((await msgsOf(A, bob!.did)).find((m) => m.text === 'seen two')?.status === 'seen' ? true : undefined));
        ok('ui read as seen: POST /api/read without upto → all read (Mark as read), its receipt; a bad upto → 400', r2['moved'] === true && (await unreadB()) === 0 && seen2 === true && bad['http'] === 400, JSON.stringify([r2, bad['error']]));
      }
      // Forwards (UI-API.md "Forwards"): fwd: true labels the text `forwarded` (carrier.mjs FWD_LABEL), both sides read fwd; never with re.
      const fw = await A.call('POST', '/api/send', { to: bob!.did, text: 'passed on', fwd: true });
      const fwRe = await A.call('POST', '/api/send', { to: bob!.did, text: 'x', fwd: true, re: fw['n'] }), fwBad = await A.call('POST', '/api/send', { to: bob!.did, text: 'x', fwd: 'yes' });
      type Fw = { dir: string; text: string; label: string; fwd?: boolean };
      const fwIn = await until(async () => ((await B.call('GET', `/api/messages?contact=${encodeURIComponent(acc['contact'].did)}`))['messages'] as Fw[]).find((m) => m.text === 'passed on'));
      const fwOut = ((await A.call('GET', `/api/messages?contact=${encodeURIComponent(bob!.did)}`))['messages'] as Fw[]).find((m) => m.text === 'passed on');
      ok('ui forwards: POST /api/send {fwd: true} → labelled forwarded; mine and theirs carry fwd: true; with re or not true → 400', fw['http'] === 200 && fw['label'] === 'forwarded'
        && fwOut?.fwd === true && fwIn?.fwd === true && fwIn.label === 'forwarded' && fwRe['http'] === 400 && fwBad['http'] === 400, JSON.stringify([fw, fwIn, fwRe['error']]));
      const s0 = await B.call('GET', '/api/settings'), off = await B.call('POST', '/api/settings', { seen_receipts: false }), badSet = await B.call('POST', '/api/settings', { seen_receipts: 'no' });
      ok('ui settings: GET /api/settings has the chat defaults (seen_receipts on, alerts all and notify on, new_tier friend, new_presence off, no calls default); seen_receipts false kept; not a boolean → 400',
        s0['seen_receipts'] === true && s0['alerts'] === 'all' && s0['notify'] === true && !('calls' in s0) && s0['new_tier'] === 'friend' && s0['new_presence'] === false && off['seen_receipts'] === false && badSet['http'] === 400, JSON.stringify([s0, off]));
      const an = await B.call('POST', '/api/settings', { alerts: 'none' }), apl = await B.call('POST', '/api/settings', { alerts: 'people' }), aOld = await B.call('POST', '/api/settings', { notify: false });
      ok('ui settings: alerts none / people kept (notify false / true for an older page); an older page\'s notify false → none', an['alerts'] === 'none' && an['notify'] === false && apl['alerts'] === 'people' && apl['notify'] === true && aOld['alerts'] === 'none', JSON.stringify([an, apl, aOld].map((x) => x['alerts'])));
      await B.call('POST', '/api/settings', { alerts: 'all' });
      // A receipt covers alice's messages sent in its second or before (statusOf: at <= seen_upto, whole seconds). So first bob's
      // receipt for 'passed on' (sent while his were on) is in, and 'unseen' goes in a later second: else that receipt, late
      // on a slow machine, turned 'unseen' seen though his page sent none for it.
      const fwSeen = await until(async () => (await msgsOf(A, bob!.did)).find((m) => m.text === 'passed on' && m.status === 'seen'), 40000);
      const upto = ((await A.call('GET', '/api/state'))['groups'].contacts as { did: string; seen_upto: number | null }[]).find((c) => c.did === bob!.did)?.seen_upto ?? 0;
      while (Math.floor(Date.now() / 1000) <= upto) await new Promise((r) => setTimeout(r, 100));
      await A.call('POST', '/api/send', { to: bob!.did, text: 'unseen' });
      const got3 = await until(async () => (await msgsOf(B, acc['contact'].did)).find((m) => m.text === 'unseen'), 40000);
      // Its status settled (queued until the relay's acknowledgement came), then room for a receipt that should not come.
      const st3 = await until(async () => (await msgsOf(A, bob!.did)).find((m) => m.text === 'unseen' && m.status !== 'queued'), 40000);
      await new Promise((r) => setTimeout(r, 4000));
      const un = (await msgsOf(A, bob!.did)).find((m) => m.text === 'unseen');
      ok('ui seen receipts: off on bob\'s page: he reads it, alice keeps one tick (sent)', fwSeen !== undefined && got3 !== undefined && st3 !== undefined && un?.status === 'sent',
        JSON.stringify([fwSeen?.status, upto, got3 !== undefined, un]));
      await B.call('POST', '/api/settings', { seen_receipts: true });
      // Pictures (UI-API.md "Pictures"): mine end to end to a contact that reads them (bob: his receipts came), a cap of 64 KiB,
      // JPEG or WebP by their bytes; his own, a local one over it, removed; never in the history.
      const aliceAtB0 = acc['contact'].did as string, b64 = (b: Uint8Array) => Buffer.from(b).toString('base64');
      const jpeg = (n: number) => { const b = new Uint8Array(n); b.set([0xff, 0xd8, 0xff, 0xe0]); for (let i = 4; i < n; i++) b[i] = (i * 7) & 255; return b; };
      const webp = (n: number) => { const b = new Uint8Array(n); b.set([...Buffer.from('RIFF'), 0, 0, 0, 0, ...Buffer.from('WEBP')]); return b; };
      const big = await A.call('POST', '/api/picture', { of: 'me', type: 'image/jpeg', data: b64(jpeg(64 * 1024 + 1)) });
      const png = await A.call('POST', '/api/picture', { of: 'me', type: 'image/png', data: b64(jpeg(100)) });
      const liar = await A.call('POST', '/api/picture', { of: 'me', type: 'image/jpeg', data: b64(webp(100)) });
      const nobody = await A.call('POST', '/api/picture', { of: 'did:sigelo:zNope', type: 'image/jpeg', data: b64(jpeg(100)) });
      ok('ui pictures: over 64 KiB, not JPEG or WebP, bytes that are not what the type says → 400 picture; no such contact → 404', big['http'] === 400 && big['error']?.check === 'picture'
        && png['http'] === 400 && liar['http'] === 400 && nobody['http'] === 404, JSON.stringify([big['error'], png['error'], liar['error'], nobody['error']]));
      const mine = await A.call('POST', '/api/picture', { of: 'me', type: 'image/jpeg', data: b64(jpeg(64 * 1024)) });
      const meRev = (await A.call('GET', '/api/state'))['me'].picture;
      ok('ui pictures: mine set (64 KiB exactly) → its rev in the state (me.picture)', mine['http'] === 200 && mine['of'] === 'me' && typeof meRev === 'string' && meRev === mine['picture'], JSON.stringify(mine));
      const aliceAt = async () => ((await B.call('GET', '/api/state'))['groups'].contacts as { did: string; picture: string | null; picture_local: boolean }[]).find((c) => c.did === aliceAtB0);
      const came = await until(async () => { const c = await aliceAt(); return c?.picture ? c : undefined; });
      const gotPic = await B.call('GET', `/api/picture?of=${encodeURIComponent(aliceAtB0)}`);
      const picDir = join(B.dir, 'me.local.pictures'), picFiles = existsSync(picDir) ? readdirSync(picDir) : [];
      ok('ui pictures: it reaches bob end to end: alice\'s row has a picture, GET /api/picture the same bytes, kept in .pictures/ (0600), no message in the history',
        came !== undefined && gotPic['data'] === b64(jpeg(64 * 1024)) && gotPic['type'] === 'image/jpeg' && gotPic['local'] === false && picFiles.length === 1
        && (!posixModes || (statSync(join(picDir, picFiles[0]!)).mode & 0o777) === 0o600) && !(await msgsOf(B, aliceAtB0)).some((m) => (m as unknown as { label: string }).label === 'sigelo-picture/0')
        && !readFileSync(join(B.dir, 'me.local.history.jsonl'), 'utf8').includes('sigelo-picture'), JSON.stringify([came, picFiles]));
      const ov = await B.call('POST', '/api/picture', { of: aliceAtB0, type: 'image/webp', data: b64(webp(300)) });
      const ovPic = await B.call('GET', `/api/picture?of=${encodeURIComponent(aliceAtB0)}`), ovRow = await aliceAt();
      const unov = await B.call('POST', '/api/picture', { of: aliceAtB0, remove: true }), backPic = await B.call('GET', `/api/picture?of=${encodeURIComponent(aliceAtB0)}`);
      ok('ui pictures: a local one for alice wins (local, WebP); removed, hers shows again', ov['local'] === true && ovPic['type'] === 'image/webp' && ovPic['local'] === true && ovRow?.picture_local === true
        && unov['local'] === false && backPic['type'] === 'image/jpeg' && backPic['local'] === false && (await aliceAt())?.picture_local === false, JSON.stringify([ov, unov]));
      await A.call('POST', '/api/picture', { of: 'me', remove: true });
      const picGone = await until(async () => { const c = await aliceAt(); return c && c.picture === null ? c : undefined; });
      ok('ui pictures: alice removes hers → gone at bob\'s too (the initial shows); GET /api/picture of hers → 404 picture_none', picGone !== undefined
        && (await B.call('GET', `/api/picture?of=${encodeURIComponent(aliceAtB0)}`))['error']?.check === 'picture_none' && (await A.call('GET', '/api/state'))['me'].picture === null);
      // Signed statements (UI-API.md "Signed statements"): sign, check offline, tamper refused; in a chat with "Signed by".
      const sg = await A.call('POST', '/api/statement/sign', { text: 'I agree to share the flat costs, 4 ways.' });
      const meA = await A.call('GET', '/api/me');
      ok('ui statements: sign → the portable text (the text, the four words, the signature line), valid, by me', sg['http'] === 200 && sg['valid'] === true && sg['by']?.kind === 'me'
        && String(sg['statement']).startsWith('I agree to share the flat costs, 4 ways.\n-- Signed with sigelo by ' + meA['words'] + '.') && /\nsigelo-statement\/0 [A-Za-z0-9_-]+$/.test(sg['statement'])
        && sg['original'] === meA['original'] && sg['current'] === true, JSON.stringify(sg).slice(0, 400));
      const ck = await B.call('POST', '/api/statement/check', { statement: sg['statement'] });
      ok('ui statements: bob checks it: valid, by his contact alice (words not compared yet), the text, its time, her identity\'s date', ck['valid'] === true && ck['by']?.kind === 'contact' && ck['by'].did === aliceAtB0
        && ck['text'] === 'I agree to share the flat costs, 4 ways.' && Math.abs(ck['iat'] - Date.now() / 1000) < 60 && typeof ck['created'] === 'string' && ck['edited'] === false, JSON.stringify(ck).slice(0, 400));
      const stx = String(sg['statement']), line = stx.slice(stx.lastIndexOf('\n') + 1), blob = JSON.parse(Buffer.from(line.split(' ')[1]!, 'base64url').toString('utf8'));
      const forged = `${stx.split('\n')[0]}\n${stx.split('\n')[1]}\nsigelo-statement/0 ${Buffer.from(JSON.stringify({ ...blob, body: { ...blob.body, text: 'I agree to pay it all.' } })).toString('base64url')}`;
      const tampered = await B.call('POST', '/api/statement/check', { statement: forged });
      const edited = await B.call('POST', '/api/statement/check', { statement: stx.replace('4 ways', '1 way') });
      const cut = await B.call('POST', '/api/statement/check', { statement: stx.slice(0, -10) }), plain = await B.call('POST', '/api/statement/check', { statement: 'just text' });
      ok('ui statements: the signed text changed → refused statement_sig; the shown text changed → valid, edited (the signed one shown); cut or none → statement_format', tampered['valid'] === false && tampered['check'] === 'statement_sig'
        && edited['valid'] === true && edited['edited'] === true && edited['text'].includes('4 ways') && cut['valid'] === false && cut['check'] === 'statement_format' && plain['check'] === 'statement_format', JSON.stringify([tampered, edited['edited'], cut]));
      const other = await B.call('POST', '/api/statement/sign', { text: 'bob says' }), notMine = await A.call('POST', '/api/statement/check', { statement: other['statement'] });
      ok('ui statements: empty → 400; one by a contact checked at the other page: by that contact', (await A.call('POST', '/api/statement/sign', { text: '  ' }))['http'] === 400 && notMine['by']?.kind === 'contact' && notMine['by'].did === bob!.did && notMine['by'].name === 'bob', JSON.stringify(notMine['by']));
      const sendSt = await A.call('POST', '/api/send', { to: bob!.did, statement: sg['statement'] }), badSt = await A.call('POST', '/api/send', { to: bob!.did, statement: forged });
      const stMsg = await until(async () => ((await B.call('GET', `/api/messages?contact=${encodeURIComponent(aliceAtB0)}`))['messages'] as { label: string; statement?: { valid: boolean; by: { kind: string; name: string }; text: string } }[]).find((m) => m.label === 'sigelo-statement/0'));
      ok('ui statements: sent in a chat (labelled sigelo-statement/0); a forged one refused 400 statement; bob\'s message carries statement {valid, by alice, the text}', sendSt['http'] === 200 && sendSt['label'] === 'sigelo-statement/0'
        && badSt['http'] === 400 && badSt['error']?.check === 'statement' && stMsg?.statement?.valid === true && stMsg.statement.by.kind === 'contact' && stMsg.statement.text === 'I agree to share the flat costs, 4 ways.', JSON.stringify(stMsg).slice(0, 300));
      // A chat message's signed form (UI-API.md "Signed messages"): bob hands on what alice wrote him; checked: by alice, the text.
      {
        await A.call('POST', '/api/send', { to: bob!.did, text: 'the key is under the mat' });
        const got = await until(async () => ((await B.call('GET', `/api/messages?contact=${encodeURIComponent(aliceAtB0)}&peek=1`))['messages'] as { n: number; dir: string; text: string }[]).find((m) => m.dir === 'in' && m.text === 'the key is under the mat'));
        const sf = await B.call('GET', `/api/signed?contact=${encodeURIComponent(aliceAtB0)}&n=${got?.n}`), form = String(sf['form'] ?? '');
        const atB = await B.call('POST', '/api/statement/check', { statement: form }), atA = await A.call('POST', '/api/statement/check', { statement: form });
        const edited = await B.call('POST', '/api/statement/check', { statement: form.replace('under the mat', 'in the car') });
        ok('ui signed: a chat message → its signed form (the text, alice\'s four words, sigelo-signed/0); checked at bob: by his contact alice, form message; at alice: by me; the text above changed → valid, edited',
          sf['http'] === 200 && form.startsWith('the key is under the mat\n-- Signed with sigelo by ' + meA['words'] + '.') && atB['valid'] === true && atB['form'] === 'message' && atB['by']?.kind === 'contact' && atB['by'].did === aliceAtB0
          && atB['text'] === 'the key is under the mat' && atA['by']?.kind === 'me' && edited['valid'] === true && edited['edited'] === true, JSON.stringify([sf, atB['by'], atA['by'], edited['edited']]).slice(0, 600));
      }
      // How old this identity is: what the bundle shows (its genesis date; no attestation on a human root).
      const age = await A.call('GET', '/api/attestations');
      ok('ui proof of age: GET /api/attestations → the genesis date, the attestations verified (none here)', age['http'] === 200 && typeof age['created'] === 'string' && Array.isArray(age['attestations']) && age['rejected'] === 0, JSON.stringify(age));
      // The public invite (sigelo-public/0): a PUB code with its words and link; bob's use of it a request; approve; Pause; Stop for good.
      const pub = await A.call('POST', '/api/invite', { public: true, months: 6, cap: 20 }), pubSt = (await A.call('GET', '/api/state'))['pending'].public;
      const badMonths = await A.call('POST', '/api/invite', { public: true, months: 3 }), badCap = await A.call('POST', '/api/invite', { public: true, cap: 501 }), badLong = await A.call('POST', '/api/invite', { public: true, long: true });
      ok('ui public invite: POST /api/invite {public, months, cap} → PUB code, sgl2, four words, link; pending.public; months 3, cap 501, long → 400', pub['http'] === 200 && pub['public'] === true && /^PUB-/.test(String(pub['short']))
        && String(pub['code']).startsWith('sgl2') && typeof pub['words'] === 'string' && String(pub['link']).startsWith('https://sigelo.io/join#') && pubSt?.id === pub['id'] && pubSt.cap === 20 && pubSt.requests.length === 0
        && badMonths['http'] === 400 && badCap['http'] === 400 && badLong['http'] === 400, JSON.stringify([pub, pubSt]).slice(0, 400));
      const D = await open('dave');
      const asked = await D.call('POST', '/api/accept', { code: pub['short'], words: pub['words'] });
      const req = await until(async () => ((await A.call('GET', '/api/state'))['pending'].public?.requests ?? [])[0]);
      ok('ui public invite: dave\'s accept waits for approval; alice\'s state lists the request', asked['status'] === 'waiting_approval' && typeof req?.id === 'string', JSON.stringify([asked, req]).slice(0, 300));
      const ap = await A.call('POST', '/api/public/approve', { id: req!.id }), again = await A.call('POST', '/api/public/approve', { id: req!.id });
      ok('ui public invite: POST /api/public/approve → approved; the same id again → 404', ap['approved'] === true && again['http'] === 404, JSON.stringify(ap));
      const ps = await A.call('POST', '/api/public/set', { paused: true }), badPubSet = await A.call('POST', '/api/public/set', {});
      ok('ui public invite: POST /api/public/set {paused} → paused; nothing to set → 400', ps['paused'] === true && (await A.call('GET', '/api/state'))['pending'].public?.paused === true && badPubSet['http'] === 400, JSON.stringify(ps));
      const stop = await A.call('POST', '/api/invite/cancel', { id: pub['id'] });
      ok('ui public invite: Stop for good → cancelled at the relay; gone from the state', stop['cancelled'] === true && stop['public'] === true && (await A.call('GET', '/api/state'))['pending'].public === null, JSON.stringify(stop));
      await D.u.close();
      const nf = await A.call('POST', '/api/notify', { chat: bob!.did, on: false }), nfRow = ((await A.call('GET', '/api/state'))['groups'].contacts as { did: string; notify: boolean }[]).find((c) => c.did === bob!.did);
      ok('ui notify: POST /api/notify {chat, on: false} → the contact\'s notify false; no such chat → 404', nf['notify'] === false && nfRow?.notify === false
        && (await A.call('POST', '/api/notify', { chat: 'did:sigelo:zNope', on: false }))['http'] === 404, JSON.stringify(nf));
      // The three levels (0.1.23: Notifications in place of Mute): quiet (on: false, the older form), off, on; a level not one of them refused.
      const lvOf = async () => ((await A.call('GET', '/api/state'))['groups'].contacts as { did: string; notify: boolean; notifications: string }[]).find((c) => c.did === bob!.did);
      const lq = await lvOf(), lo = await A.call('POST', '/api/notify', { chat: bob!.did, level: 'off' }), lor = await lvOf(), lbad = await A.call('POST', '/api/notify', { chat: bob!.did, level: 'loud' });
      const lon = await A.call('POST', '/api/notify', { chat: bob!.did, level: 'on' }), lonr = await lvOf();
      ok('ui notify: levels: on: false is quiet; level off → notify false, notifications off; on again; level "loud" → 400', nf['notifications'] === 'quiet' && lq?.notifications === 'quiet'
        && lo['notifications'] === 'off' && lo['notify'] === false && lor?.notifications === 'off' && lor?.notify === false && lbad['http'] === 400
        && lon['notifications'] === 'on' && lonr?.notify === true && lonr?.notifications === 'on', JSON.stringify([nf, lo, lbad, lon]));
      const cl = await B.call('POST', '/api/history/clear', { contact: acc['contact'].did });
      ok('ui history: clear one chat ({contact}) → its messages gone, here and in the file', cl['cleared'] === true && (await msgsOf(B, acc['contact'].did)).length === 0
        && !readFileSync(join(B.dir, 'me.local.history.jsonl'), 'utf8').includes('hello bob'), JSON.stringify(cl));
      const renamed = await A.call('POST', '/api/rename', { contact: bob!.did, name: 'Bob B' });
      const tagged = await A.call('POST', '/api/tag', { contact: bob!.did, tags: ['#work', 'family'] });
      const after = ((await A.call('GET', '/api/state'))['groups'].contacts as { did: string; name: string; tags: string[] }[]).find((c) => c.did === bob!.did);
      ok('ui e2e: rename and tag', renamed['http'] === 200 && tagged['http'] === 200 && after?.name === 'Bob B' && after.tags.join() === 'work,family', JSON.stringify(after));
      // Groups (GROUPS.md; design/groups-build.md step 8): New group with contacts makes a home group and invites them over
      // the pairings; the other page takes the invite at its drain; a friend's waits for its operator (one tap joins), the
      // inviter's page lets it in; labels. alice is quiet at bob's page (accepted so): a quiet inviter's invite is ignored.
      type HG = { gid: string; status: string; v?: number; invited?: { name: string } | null; members?: unknown[] };
      const quietMk = await A.call('POST', '/api/groups/create', { name: 'hush', members: [bob!.did] });
      await new Promise((r) => setTimeout(r, 1500));
      ok('ui groups: an invite from an inviter quiet here: ignored, nothing filed', quietMk['http'] === 200 && (quietMk['group'] as HG).v === 2 && ((await B.call('GET', '/api/groups'))['groups'] as unknown[]).length === 0, JSON.stringify(quietMk).slice(0, 300));
      await A.call('POST', '/api/groups/end', { group: (quietMk['group'] as { gid: string }).gid });
      await B.call('POST', '/api/tier', { contact: acc['contact'].did, tier: 'friend' });
      const mk = await A.call('POST', '/api/groups/create', { name: 'crew', members: [bob!.did] });
      const gid = (mk['group'] as { gid: string } | undefined)?.gid ?? '';
      const invited = await until(async () => ((await B.call('GET', '/api/groups'))['groups'] as HG[] | undefined)?.find((g) => g.gid === gid && g.status === 'invited'));
      const st = await B.call('GET', '/api/state');
      ok('ui groups: New group with a contact on one page: a home group, the invite over the pairing; the other page takes it at its drain: an invitation (alice is a friend there), counted in chats',
        mk['http'] === 200 && (mk['group'] as HG).v === 2 && (mk['copies'] as { status: string }[])[0]?.status === 'sent' && invited?.invited?.name === 'alice' && st['chats'].invited === 1, JSON.stringify([mk['copies'], invited, st['chats']]).slice(0, 600));
      const early = await B.call('POST', '/api/groups/send', { group: gid, text: 'too early' });
      const jn = await B.call('POST', '/api/groups/join', { group: gid });
      const inIt = await until(async () => ((await B.call('GET', '/api/groups'))['groups'] as HG[]).find((g) => g.gid === gid && g.status === 'member'), 60_000);
      ok('ui groups: send before joining → 409 group_pending; join (one tap) → waiting, then a member: alice\'s page let bob in without a tap', early['http'] === 409 && early['error']?.check === 'group_pending' && jn['http'] === 200 && jn['status'] === 'waiting' && inIt?.members?.length === 2, JSON.stringify([early, jn, inIt]).slice(0, 600));
      await A.call('POST', '/api/groups/send', { group: gid, text: 'hello crew @bob' });
      let gfrom: unknown;
      const seen = await until(async () => { await B.call('POST', '/api/groups/sync', { group: gid }); const r = await B.call('GET', `/api/groups/history?group=${gid}`); gfrom = r['unread_from']; return ((r['messages'] ?? []) as { mid: string; text: string; name: string; role: string; kind: string }[]).find((m) => m.text.startsWith('hello crew')); });
      ok('ui groups: the message on the other page, labelled: name, role owner, kind', seen?.name === 'alice' && seen.role === 'owner', JSON.stringify(seen));
      // Signed messages (UI-API.md "Signed messages"): a group row's signature kept; its portable form checked offline at either page.
      {
        const gs = await B.call('GET', `/api/signed?group=${gid}&mid=${seen?.mid}`), mine = await A.call('GET', `/api/signed?group=${gid}&mid=${seen?.mid}`), form = String(gs['form'] ?? '');
        const atB = await B.call('POST', '/api/statement/check', { statement: form }), atA = await A.call('POST', '/api/statement/check', { statement: mine['form'] });
        const hist = (await B.call('GET', `/api/groups/history?group=${gid}&peek=1`))['messages'] as { mid: string; signed: boolean }[];
        const line = form.slice(form.lastIndexOf('\n') + 1), blob = JSON.parse(Buffer.from(line.split(' ')[1]!, 'base64url').toString('utf8'));
        const forged = `${form.split('\n')[0]}\n${form.split('\n')[1]}\nsigelo-signed/0 ${Buffer.from(JSON.stringify({ ...blob, body: { ...blob.body, text: 'pay me' } })).toString('base64url')}`;
        const bad = await B.call('POST', '/api/statement/check', { statement: forged }), none = await B.call('GET', `/api/signed?group=${gid}&mid=${'0'.repeat(16)}`);
        ok('ui signed: a group row → signed kept; GET /api/signed: the text, the signed-by line, sigelo-signed/0 {body, sig, chain}; checked at bob: valid, form group, by his contact alice, the text, its time, the group; at alice: by me',
          gs['http'] === 200 && form.startsWith('hello crew @bob\n-- Signed with sigelo by ') && /\nsigelo-signed\/0 [A-Za-z0-9_-]+$/.test(form) && Object.keys(blob).sort().join() === 'body,chain,sig' && blob.body.gid === gid
          && hist.find((m) => m.mid === seen?.mid)?.signed === true && atB['valid'] === true && atB['form'] === 'group' && atB['by']?.kind === 'contact' && atB['by'].name === 'alice' && atB['text'] === 'hello crew @bob'
          && atB['group'] === 'crew' && atB['gid'] === gid && Math.abs(atB['iat'] - Date.now() / 1000) < 120 && mine['mine'] === true && atA['valid'] === true && atA['by']?.kind === 'me',
          JSON.stringify([gs, atB, atA['by']]).slice(0, 600));
        ok('ui signed: the signed text changed → refused statement_sig; a mid not here → 404 signed_none', bad['valid'] === false && bad['check'] === 'statement_sig' && none['http'] === 404 && none['error']?.check === 'signed_none', JSON.stringify([bad, none]).slice(0, 300));
      }
      const gfrom2 = (await B.call('GET', `/api/groups/history?group=${gid}`))['unread_from'];
      ok('ui unread position: GET /api/groups/history → unread_from, the mid of the first item unread before this look (none of mine); the next look: null', gfrom === seen?.mid && gfrom2 === null, JSON.stringify([gfrom, seen?.mid, gfrom2]));
      {
        // Read as seen in a group: peek=1 moves no mark; POST /api/read {group, upto: mid} up to the one seen, the rest unread.
        const gUnread = async () => ((await B.call('GET', '/api/groups'))['groups'] as { gid: string; unread: number }[]).find((g) => g.gid === gid)?.unread;
        await A.call('POST', '/api/groups/send', { group: gid, text: 'crew one' });
        await A.call('POST', '/api/groups/send', { group: gid, text: 'crew two' });
        type Gm = { mid: string; text: string };
        let h1: Record<string, unknown> = {};
        await until(async () => { await B.call('POST', '/api/groups/sync', { group: gid }); h1 = await B.call('GET', `/api/groups/history?group=${gid}&peek=1`); return (h1['messages'] as Gm[] ?? []).some((m) => m.text === 'crew two') ? true : undefined; });
        const g1 = (h1['messages'] as Gm[]).find((m) => m.text === 'crew one'), g2 = (h1['messages'] as Gm[]).find((m) => m.text === 'crew two');
        const u0 = await gUnread(), r1 = await B.call('POST', '/api/read', { group: gid, upto: g1!.mid });
        const h2 = await B.call('GET', `/api/groups/history?group=${gid}&peek=1`), u1 = await gUnread();
        const nope = await B.call('POST', '/api/read', { group: gid, upto: 'f'.repeat(16) }), r2 = await B.call('POST', '/api/read', { group: gid });
        ok('ui read as seen, a group: peek=1 → unread_from the first (unread 2); POST /api/read {group, upto} → 1 left, unread_from the next; a mid not in it → 404 message; no upto → 0',
          h1['unread_from'] === g1?.mid && u0 === 2 && r1['moved'] === true && u1 === 1 && h2['unread_from'] === g2?.mid && nope['http'] === 404 && nope['error']?.check === 'message' && r2['moved'] === true && (await gUnread()) === 0,
          JSON.stringify([h1['unread_from'], u0, r1, u1, h2['unread_from'], nope['error'], r2]));
      }
      const busyCli = spawnSync('node', [CLI, 'group', 'send', 'crew', 'beside the page'], { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME: H, SIGELO_IDENTITY: join(A.dir, 'me.local.json') }, encoding: 'utf8' });
      ok('ui groups: the CLI\'s group send beside the page refuses (exit 1, busy): the page owns the session', busyCli.status === 1 && /busy|page/.test(busyCli.stderr), busyCli.stderr);
      const carrierState = JSON.parse(readFileSync(join(A.dir, 'me.local.carrier.json'), 'utf8')) as { events: unknown[]; inbox: unknown[] };
      ok('ui e2e: the page takes what the carrier keeps through inbox(): no events, no messages left in its state', carrierState.events.length === 0 && carrierState.inbox.length === 0, JSON.stringify(carrierState.events).slice(0, 300));
      const inv2 = await A.call('POST', '/api/invite', { name: 'later', long: true });
      const cancelled = await A.call('POST', '/api/invite/cancel', { id: inv2['id'] });
      const pend2 = (await A.call('GET', '/api/state'))['pending'].invites as { name: string }[];
      ok('ui e2e: cancel an invite → {cancelled: true}; no longer pending; again → 404', cancelled['cancelled'] === true && !pend2.some((x) => x.name === 'later')
        && (await A.call('POST', '/api/invite/cancel', { id: inv2['id'] }))['http'] === 404, JSON.stringify(cancelled));
      // "Cancel this code": a short code cancelled from the page is gone at the relay too; by id or by the code.
      const inv3 = await A.call('POST', '/api/invite', { name: 'gone' }), c3 = await A.call('POST', '/api/invite/cancel', { id: inv3['id'] });
      const tried = await B.call('POST', '/api/accept', { code: inv3['short'], name: 'x' });
      ok('ui e2e: cancel a short code → {cancelled, unparked: true}; accepting it now → park_unknown', c3['cancelled'] === true && c3['unparked'] === true && tried['error']?.check === 'park_unknown', JSON.stringify([c3, tried['error']]));
      const inv4 = await A.call('POST', '/api/invite', { name: 'bycode' }), c4 = await A.call('POST', '/api/invite/cancel', { code: inv4['short'] });
      ok('ui e2e: cancel by {code: <short>} → cancelled (again: still cancelled, the relay\'s tombstone); a code nobody made → 404', c4['cancelled'] === true && !((await A.call('GET', '/api/state'))['pending'].invites as { name: string }[]).some((x) => x.name === 'bycode')
        && (await A.call('POST', '/api/invite/cancel', { code: inv4['short'] }))['cancelled'] === true && (await A.call('POST', '/api/invite/cancel', { code: 'K7F3-Q9ZP' }))['http'] === 404, JSON.stringify(c4));
      const badRenew = await A.call('POST', '/api/invite', { long: true, renew: true });
      ok('ui e2e: renew with a long code → 400', badRenew['http'] === 400, JSON.stringify(badRenew));
      // A code that renews itself: carol uses it, the next one is in its place, under the same id; cancel ends it.
      {
        const C = await open('carol');
        try {
          const rn = await A.call('POST', '/api/invite', { name: 'friend', renew: true });
          type Inv = { id: string; short: string | null; renew?: boolean; used?: { name: string; did: string }[] };
          const cur = async () => ((await A.call('GET', '/api/state'))['pending'].invites as Inv[]).find((x) => x.id === rn['id']);
          ok('ui renew: POST /api/invite {renew: true} → renew: true, an id "r…"; the state lists it with renew: true, nothing used', rn['renew'] === true && /^r[0-9a-f]{16}$/.test(String(rn['id'])) && (await cur())?.renew === true && (await cur())?.used?.length === 0, JSON.stringify(rn));
          const ca = await C.call('POST', '/api/accept', { code: rn['short'], name: 'alice' });
          const next = await until(async () => { const x = await cur(); return x?.short && x.short !== rn['short'] ? x : undefined; });
          const carolDid = (await C.call('GET', '/api/state'))['me'].did;
          ok('ui renew: once carol uses it, the next code is in its place (same id), the one used listed with carol', ca['status'] === 'connected' && next !== undefined && next.used?.length === 1 && next.used[0]!.did === carolDid
            && !((await A.call('GET', '/api/state'))['pending'].paired as { id: string }[]).some((x) => x.id === rn['id']), JSON.stringify([ca['status'], next]));
          const rr = await A.call('POST', '/api/invite/cancel', { id: rn['id'] });
          ok('ui renew: cancel by its id → cancelled at the relay; no renewing code left', rr['cancelled'] === true && rr['unparked'] === true && (await cur()) === undefined
            && (await C.call('POST', '/api/accept', { code: next!.short, name: 'x' }))['error']?.check === 'park_unknown', JSON.stringify(rr));
        } finally { await C.u.close(); }
      }
      const meState = (await A.call('GET', '/api/state'))['me'] as { clock_offset: number | null; clock_checked: number | null };
      ok('ui e2e: me.clock_offset from the carrier: about 0 against a relay on this machine', meState.clock_offset !== null && Math.abs(meState.clock_offset) <= 2 && meState.clock_checked !== null, JSON.stringify(meState));
      // An agent on A's machine with a random key and one contact: Enrol makes it worker 0 of A's
      // keeper root (its old files set aside, the contact warned of), then it is paired in-process.
      const bot = join(A.dir, 'agents', 'sigelo.bot.local.json');
      spawnSync('node', [CLI, 'init', '--no-recovery'], { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME: H, SIGELO_IDENTITY: bot } });
      const botOld = did(load(bot).genesis);
      writeFileSync(join(A.dir, 'agents', 'sigelo.bot.local.contacts.json'), JSON.stringify({ contacts: { 'did:sigelo:zSomeone': { did: 'did:sigelo:zSomeone', revoked: false } } }));
      const listed = ((await A.call('GET', '/api/agents')) as unknown as { 0: { name: string; worker: number | null; mine: unknown; contacts: number } })[0];
      ok('ui e2e: GET /api/agents: a random-key agent is no worker, not mine, its contacts counted', listed.name === 'bot' && listed.worker === null && listed.mine === null && listed.contacts === 1, JSON.stringify(listed));
      ok('ui e2e: the random-key attest route is gone (POST /api/agents/mine → 404)', (await A.call('POST', '/api/agents/mine', { agent: 'bot' }))['http'] === 404);
      const KA = keeperRoot(rootFromMnemonic(A.words), 1), en = await A.call('POST', '/api/agents/enrol', { agent: 'bot' });
      const att = load(bot).attestations[0]?.body;
      ok('ui e2e: Enrol → worker 0 of my keeper root in the agent\'s file, an operator attestation from my DID, 90 days, invite, claims {relay}', en['http'] === 200 && en['worker'] === 0 && en['renewed'] === false
        && load(bot).secret === Buffer.from(agentIdentitySeed(KA, 0, 0)).toString('hex') && att?.ctx === 'sigelo-relay/operator' && att.sub === en['did']
        && att.admission === 'invite' && att.exp - att.iat === 90 * 86400 && JSON.stringify(att.claims) === '{"relay":"relay.test"}' && att.iss === (await A.call('GET', '/api/me'))['did'], JSON.stringify(en));
      ok('ui e2e: Enrol warns that its 1 contact knows the old DID; the old files are set aside', en['contacts'] === 1 && String(en['warning']).includes(`know its old DID ${botOld}`)
        && existsSync(join(A.dir, 'agents', `sigelo.bot.local.old-${botOld.slice(-8)}.json`)) && existsSync(join(A.dir, 'agents', `sigelo.bot.local.old-${botOld.slice(-8)}.contacts.json`))
        && !existsSync(join(A.dir, 'agents', 'sigelo.bot.local.contacts.json')), JSON.stringify(en));
      const roster = JSON.parse(readFileSync(join(A.dir, 'me.local.keeper.json'), 'utf8')) as { workers: Record<string, { name: string; did: string; placed: string }> };
      ok('ui e2e: the roster has it: worker 0, bot, here', roster.workers['0']?.name === 'bot' && roster.workers['0'].did === en['did'] && roster.workers['0'].placed === 'here');
      const renew = await A.call('POST', '/api/agents/enrol', { agent: 'bot' });
      const listed2 = ((await A.call('GET', '/api/agents')) as unknown as { 0: { worker: number; mine: { days_left: number }; renew: boolean } })[0];
      ok('ui e2e: Enrol on a worker only renews: the same DID, renewed; listed worker 0, mine, no renew due', renew['renewed'] === true && renew['did'] === en['did'] && renew['worker'] === 0
        && listed2.worker === 0 && listed2.mine?.days_left >= 89 && listed2.renew === false, JSON.stringify(renew));
      spawnSync('node', [CLI, 'init', '--no-recovery'], { env: { PATH: process.env['PATH'], SIGELO_KEY_PROVIDER: 'file', HOME: H, SIGELO_IDENTITY: join(B.dir, 'agents', 'sigelo.x.local.json') } });
      const bk = join(B.dir, 'me.local.keeper.json');
      renameSync(bk, `${bk}.away`);
      const noK = await B.call('POST', '/api/agents/enrol', { agent: 'x' });
      renameSync(`${bk}.away`, bk);
      ok('ui e2e: Enrol without a keeper root → 400, run sigelo-agent keeper --from-words once', noK['http'] === 400 && noK['error']?.check === 'keeper' && String(noK['error']?.message).includes('sigelo-agent keeper --from-words'), JSON.stringify(noK));
      // A watcher (or a host) on the agent's file: pairing would log a second carrier in beside it, so 409 busy.
      const botLock = bot.replace(/\.json$/, '') + '.ui.pid';
      // A process standing in for the watcher (its command line names sigelo, as a real one's does).
      const watcher = spawn('node', ['-e', 'setTimeout(() => {}, 30000)', 'sigelo-agent-watch-stand-in'], { stdio: 'ignore' });
      writeFileSync(botLock, `${watcher.pid} watch\n`);
      const pairW = await A.call('POST', '/api/agents/pair', { agent: 'bot' });
      rmSync(botLock, { force: true }); watcher.kill();
      ok('ui e2e: pair beside a watcher on the agent\'s file → 409 busy, nothing paired', pairW['http'] === 409 && pairW['error']?.check === 'busy', JSON.stringify(pairW));
      const pairBot = await A.call('POST', '/api/agents/pair', { agent: 'bot' });
      const group = (await A.call('GET', '/api/state'))['groups'] as { mine: { name: string; local: string; words_checked: boolean; mine: { days_left: number } }[] };
      ok('ui e2e: pair with my agent in-process → connected; it sits in Mine (tier own, detected), on this machine, words checked', pairBot['status'] === 'connected' && group.mine[0]?.local === 'bot'
        && group.mine[0].words_checked && group.mine[0].mine.days_left >= 89 && (group.mine[0] as unknown as { tier: string }).tier === 'own', JSON.stringify(group.mine));
      // Pictures and an earlier version (or an agent): sent only to a contact known to read them; bot sent no receipt, so none goes to it.
      await A.call('POST', '/api/picture', { of: 'me', type: 'image/jpeg', data: Buffer.from([0xff, 0xd8, 0xff, 0xdb, 1, 2, 3]).toString('base64') });
      await until(async () => (JSON.parse(readFileSync(join(A.dir, 'me.local.ui.json'), 'utf8')).pic_sent?.[bob!.did] ? true : undefined));
      const sentTo = JSON.parse(readFileSync(join(A.dir, 'me.local.ui.json'), 'utf8')).pic_sent as Record<string, string>;
      ok('ui pictures: a contact not known to read pictures (my agent bot: no receipt from it) gets none; bob does', Boolean(sentTo[bob!.did]) && sentTo[(group.mine[0] as unknown as { did: string }).did] === undefined, JSON.stringify(sentTo));
      const botStore = JSON.parse(readFileSync(join(A.dir, 'me.local.contacts.json'), 'utf8')) as { contacts: Record<string, { name: string; tier: string; tier_by: string }> };
      ok('ui e2e: written to the store: own, auto', Object.values(botStore.contacts).some((c) => c.name === 'bot' && c.tier === 'own' && c.tier_by === 'auto'));
      // A hosted agent's approval and question (sigelo-agent-host.ts "Approvals"): from my agent bot's carrier, labelled objects;
      // the page keeps their fields (approval, question) beside a one-line text, and a `re` answer goes back as the text.
      {
        const { lib } = await (await import('./sigelo-agent-contact.ts')).contactLib(), I = await import('./sigelo-agent.ts'), { signer } = await import('./sigelo-agent-keys.ts');
        const bc = new lib.Carrier({ identity: () => { const s = I.load(bot); return { sign: signer(bot, s).sign, bundle: I.bundleOf(s) }; }, ...lib.pathsFor(bot), relay: 'relay.test', shortRelay: 'relay.test', registry: false, endpoints }) as any;
        try {
          const op = (bc.contacts().contacts as { did: string; name: string }[]).find((c) => c.name === 'operator')!.did, exp = Math.floor(Date.now() / 1000) + 300, bd = (group.mine[0] as unknown as { did: string }).did;
          await bc.send(op, { code: 'AB2C', tool: 'Bash', summary: 'ls -la /tmp', exp, text: 'approve AB2C? Bash: ls -la /tmp\nanswer: yes AB2C or no AB2C' }, { label: 'sigelo-approval/0', internal: lib.HOST_SEND });
          await bc.send(op, { question: 'Which colour?', options: ['red', 'blue'], text: 'question:\nWhich colour?' }, { label: 'sigelo-question/0', internal: lib.HOST_SEND });
          await bc.send(op, { code: 'TOOLONG', tool: 'Bash', summary: 'x', exp, text: 'x' }, { label: 'sigelo-approval/0', internal: lib.HOST_SEND });
          type PM = { n: number; dir: string; text: string; label: string; approval?: Record<string, unknown>; question?: Record<string, unknown>; re?: { n: number | null; dir: string } };
          const pm = async (): Promise<PM[]> => ((await A.call('GET', `/api/messages?contact=${encodeURIComponent(bd)}`))['messages'] ?? []) as PM[];
          const all = await until(async () => { const l = await pm(); return l.filter((m) => m.label.startsWith('sigelo-')).length >= 3 ? l : undefined; });
          const ap = all?.find((m) => m.approval), qu = all?.find((m) => m.question), bad = all?.find((m) => m.label === 'sigelo-approval/0' && !m.approval);
          ok('ui approvals: GET /api/messages → approval {code, tool, summary, exp} and a one-line text; question {question, options}; a malformed one: no field, its JSON as text',
            JSON.stringify(ap?.approval) === JSON.stringify({ code: 'AB2C', tool: 'Bash', summary: 'ls -la /tmp', exp }) && ap?.text === 'approval AB2C: Bash: ls -la /tmp (yes AB2C / no AB2C)'
              && JSON.stringify(qu?.question) === '{"question":"Which colour?","options":["red","blue"]}' && bad !== undefined && bad.text.includes('TOOLONG'), JSON.stringify(all));
          const ans = await A.call('POST', '/api/send', { to: bd, text: 'yes AB2C', re: ap?.n });
          const out = (await pm()).find((m) => m.dir === 'out' && m.text === 'yes AB2C');
          const back = await until(async () => ((await bc.inbox({ wait: 2 })).messages as { content: unknown; label: string }[]).find((m) => m.content === 'yes AB2C'));
          ok('ui approvals: Allow = POST /api/send {text: "yes CODE", re: n} → a reply quoting it (re.n the approval); the agent receives the text "yes AB2C"',
            ans['http'] === 200 && String(ans['label']).startsWith('re/') && out?.re?.n === ap?.n && out?.re?.dir === 'in' && back !== undefined && String(back.label).startsWith('re/'), JSON.stringify([ans, out, back]));
          // Progress lines (label progress): never unread, never the chat's preview or time; the answer after them is.
          await bc.send(op, 'working: Bash: ls', { label: 'progress', internal: lib.HOST_SEND });
          await bc.send(op, 'working: Read: a.ts', { label: 'progress', internal: lib.HOST_SEND });
          await bc.send(op, 'the answer', { label: '' });
          type St = { did: string; unread: number; last: { text: string; at: number } | null };
          const st = await until(async () => ((await A.call('GET', '/api/state'))['groups'].mine as St[]).find((c) => c.did === bd && c.unread > 0));
          const r1 = await A.call('GET', `/api/messages?contact=${encodeURIComponent(bd)}`), from = r1['unread_from'];
          const ins = (r1['messages'] as PM[]).filter((m) => m.dir === 'in' && (m.label === 'progress' || m.text === 'the answer'));
          ok('ui progress lines: labelled progress in GET /api/messages; never unread (1: the answer, unread_from its n), never the preview (last: the answer)',
            st?.unread === 1 && st.last?.text === 'the answer' && ins.map((m) => m.label).join() === 'progress,progress,' && from === ins[2]?.n, JSON.stringify([st, ins, from]));
          // A step record (UI-API.md "Progress lines": an app whose receipts say steps: 1): its text, and prog with the fields that check.
          await bc.send(op, { text: 'working: Run: make', s: 2, k: 'execute', p: 1, o: [{ s: 1, ok: 0, d: 12, why: 'exit 2' }, { s: 'x' }], junk: 1 }, { label: 'progress', internal: lib.HOST_SEND });
          await bc.send(op, { text: 'worked: 2 steps', end: 1, n: 2, f: 1, plan: [1, 2, 'fix'] }, { label: 'progress', internal: lib.HOST_SEND });
          type PP = PM & { prog?: Record<string, unknown> };
          const got = async (): Promise<PP[]> => (await A.call('GET', `/api/messages?contact=${encodeURIComponent(bd)}`))['messages'] as PP[];
          await until(async () => ((await got()).filter((m) => m.prog !== undefined).length === 2 ? true : undefined));
          const allP = (await got()).filter((m) => m.label === 'progress'), recs = allP.filter((m) => m.prog !== undefined);
          ok('ui progress step records: the text as the line, prog with its checked fields (a bad outcome and an unknown field dropped), never unread',
            recs[0]?.text === 'working: Run: make' && JSON.stringify(recs[0]?.prog) === '{"s":2,"k":"execute","p":1,"o":[{"s":1,"ok":0,"d":12,"why":"exit 2"}]}' && JSON.stringify(recs[1]?.prog) === '{"end":1,"n":2,"f":1,"plan":[1,2,"fix"]}' && recs.every((m) => m.label === 'progress'), JSON.stringify(allP));
        } finally { await bc.stop(); }
      }
      const taken = await A.call('POST', '/api/rename', { contact: group.mine[0] && (group.mine[0] as unknown as { did: string }).did, name: 'Bob B' });
      ok('ui e2e: rename to another contact\'s name → 409 name_taken', taken['http'] === 409 && taken['error']?.check === 'name_taken', JSON.stringify(taken));
      // ---- links through the page: A links its agent bot to Bob (not A's: external); Bob's page answers.
      // bot pairs with Bob first (the link attaches the purpose to that pairing), then runs `watch`.
      const relayEnv = { PATH: process.env['PATH'] ?? '', SIGELO_KEY_PROVIDER: 'file', HOME: H, SIGELO_RELAY: 'relay.test', SIGELO_SHORT_RELAY: 'relay.test', SIGELO_RELAY_REGISTRY: 'off', SIGELO_RELAY_ENDPOINTS: JSON.stringify(endpoints) };
      const aliceAtB = acc['contact'].did as string, botDid = (group.mine[0] as unknown as { did: string }).did;
      await B.call('POST', '/api/tier', { contact: aliceAtB, tier: 'friend' });
      const binv = await B.call('POST', '/api/invite', { name: 'bot', long: true });
      // Not spawnSync: the relay and both pages run in this process.
      const bacc = await new Promise<{ status: number | null; stderr: string }>((r) => {
        const c = spawn('node', [CLI, 'accept', binv['code'], '--name', 'bob', '--wait', '30', '--identity', bot], { env: relayEnv });
        let stderr = '';
        c.stderr.on('data', (d) => { stderr += d; }); c.stdout.resume();
        c.on('close', (status) => r({ status, stderr }));
      });
      const botAtB = await until(async () => ((await B.call('GET', '/api/state'))['groups'].contacts as { did: string; name: string }[]).find((c) => c.name === 'bot'));
      ok('ui links: bot (A\'s agent) and Bob paired first', bacc.status === 0 && botAtB !== undefined, bacc.stderr);
      const botWatch = spawn('node', [CLI, 'watch', '--identity', bot], { env: relayEnv });
      let botOut = '';
      botWatch.stdout.on('data', (d) => { botOut += d; }); botWatch.stderr.on('data', (d) => { botOut += d; });
      await until(async () => (botOut.includes('watching ') ? true : undefined));
      const made = async (id: string) => ((await A.call('GET', '/api/links'))['made'] as { id: string; status: string; check: string | null }[]).find((x) => x.id === id);
      const intro = (id: string) => until(async () => ((await B.call('GET', '/api/state'))['introductions'] as { id: string; name: string; purpose: string }[]).find((x) => x.id === id), 30000);
      // bot's record of Bob: paired before, so a link attaches to it at the ask (and leaves it at the end).
      const botBob = () => Object.values((JSON.parse(readFileSync(bot.replace(/\.json$/, '.contacts.json'), 'utf8')) as { contacts: Record<string, { name: string; revoked: boolean; link?: { id: string } }> }).contacts).find((c) => c.name === 'bob' && !c.revoked);
      const botFree = () => until(async () => (botBob() && !botBob()!.link ? true : undefined), 30000);
      const link = (purpose: string, extra = {}) => A.call('POST', '/api/link', { a: bob!.did, b: botDid, purpose, ...extra });
      try {
        const l1 = await link('book rooms for the offsite', { note: 'Ask for the group rate.' });
        ok('ui links: POST /api/link (Bob, bot) → pending, external, bot is A (yours), 30 days by default', l1['http'] === 200 && l1['status'] === 'pending' && l1['kind'] === 'external' && l1['a'] === botDid
          && l1['b'] === bob!.did && l1['expires'] - Date.now() / 1000 > 29 * 86400 && !JSON.stringify(l1).includes('sgl1'), JSON.stringify(l1));
        const i1 = await intro(l1['id']);
        ok('ui links: Bob\'s state carries the introduction for the banner {id, from, name, purpose}', i1?.name === 'alice' && i1.purpose === 'book rooms for the offsite', JSON.stringify(i1) + botOut);
        const r1 = (await B.call('GET', '/api/links'))['received'] as { id: string; from: string; peer: string; peer_name: string; purpose: string; note: string; quiet: boolean; exp: number }[];
        ok('ui links: GET /api/links at Bob: received {id, from, peer, purpose, note, exp}, no code', r1[0]?.id === l1['id'] && r1[0].from === aliceAtB && r1[0].note === 'Ask for the group rate.' && r1[0].quiet === false
          && r1[0].exp > Date.now() / 1000 && !JSON.stringify(r1).includes('sgl1'), JSON.stringify(r1));
        const quietly = await B.call('POST', '/api/links/answer', { id: l1['id'], accept: false });
        ok('ui links: refuse → refused, nothing told; gone from the list; A\'s link still pending', quietly['status'] === 'refused' && quietly['told'] === false
          && ((await B.call('GET', '/api/links'))['received'] as unknown[]).length === 0 && (await made(l1['id']))?.status === 'pending', JSON.stringify(quietly));
        const u1 = await A.call('POST', '/api/unlink', { id: l1['id'] });
        ok('ui links: unlink the pending link → ended; bot drops the purpose it attached', u1['status'] === 'ended' && u1['role'] === 'operator' && (await botFree()) === true && (await made(l1['id']))?.status === 'ended', JSON.stringify(u1));
        const l2 = await link('book rooms');
        await intro(l2['id']);
        const told = await B.call('POST', '/api/links/answer', { id: l2['id'], accept: false, tell: true });
        const m2 = await until(async () => { const m = await made(l2['id']); return m?.status === 'refused' ? m : undefined; });
        ok('ui links: refuse and tell → A\'s link refused, link_refused; bot told to drop it', told['http'] === 200 && told['status'] === 'refused' && m2?.check === 'link_refused' && (await botFree()) === true, JSON.stringify([told, m2]));
        const l3 = await link('book rooms, third try');
        await intro(l3['id']);
        const yes = await B.call('POST', '/api/links/answer', { id: l3['id'], accept: true, tier: 'friend' });
        const filed = await until(async () => ((await B.call('GET', '/api/state'))['groups'].contacts as { did: string; tier: string; link: { id: string; purpose: string } | null }[]).find((c) => c.link?.id === l3['id']));
        const m3 = await until(async () => { const m = await made(l3['id']); return m?.status === 'linked' ? m : undefined; });
        ok('ui links: accept at friend → Bob files bot at friend with the purpose; A\'s link linked; bot files Bob with it', yes['http'] === 200 && ['linked', 'accepting'].includes(yes['status'])
          && filed?.tier === 'friend' && filed.link?.purpose === 'book rooms, third try' && m3 !== undefined
          && botBob()?.link?.id === l3['id'], JSON.stringify([yes, filed, m3]));
        const own = await B.call('POST', '/api/tier', { contact: filed!.did, tier: 'own' });
        ok('ui links: /api/tier own on the linked agent → 409 link_tier', own['http'] === 409 && own['error']?.check === 'link_tier', JSON.stringify(own));
        // The page's messages: a linked contact's carry the link {id, purpose} (data, shown as a badge).
        await new Promise<void>((r) => { const c = spawn('node', [CLI, 'send', 'bob', 'about the rooms', '--identity', bot], { env: relayEnv }); c.stdout.resume(); c.stderr.resume(); c.on('close', () => r()); });
        const lmsg = await until(async () => ((await B.call('GET', `/api/messages?contact=${encodeURIComponent(filed!.did)}`))['messages'] as { text: string; dir: string; link: { id: string; purpose: string } | null }[]).find((m) => m.text === 'about the rooms'), 30000);
        ok('ui links: GET /api/messages: the linked agent\'s message carries link {id, purpose}', lmsg?.dir === 'in' && lmsg.link?.id === l3['id'] && lmsg.link?.purpose === 'book rooms, third try', JSON.stringify(lmsg) + botOut.slice(-300));
        const un = await A.call('POST', '/api/unlink', { id: l3['id'] });
        const dropped = await until(async () => ((await B.call('GET', '/api/state'))['groups'].contacts as { did: string; link: unknown }[]).find((c) => c.did === filed!.did && c.link === null));
        ok('ui links: unlink → ended; paired before, so Bob keeps bot, the purpose dropped', un['status'] === 'ended' && dropped !== undefined && (await made(l3['id']))?.status === 'ended' && (await botFree()) === true, JSON.stringify(un));
        const al = await B.call('POST', '/api/links/allow', { contact: aliceAtB, allow: true, tier: 'quiet', days: 5 });
        ok('ui links: allow alice at quiet for 5 days → in the list', al['http'] === 200 && al['tier'] === 'quiet' && ((await B.call('GET', '/api/links'))['allow'] as { contact: string; tier: string }[]).some((x) => x.contact === aliceAtB && x.tier === 'quiet'), JSON.stringify(al));
        const l4 = await link('pay the deposit');
        const byRule = await until(async () => ((await B.call('GET', '/api/state'))['groups'].contacts as { did: string; tier: string; link: { id: string } | null }[]).find((c) => c.link?.id === l4['id']), 30000);
        ok('ui links: the allow rule accepts by itself, at quiet; no banner for it', byRule?.tier === 'quiet' && !((await B.call('GET', '/api/state'))['introductions'] as { id: string }[]).some((x) => x.id === l4['id'])
          && (await until(async () => { const m = await made(l4['id']); return m?.status === 'linked' ? m : undefined; })) !== undefined, JSON.stringify(byRule) + botOut);
        const dn = await B.call('POST', '/api/links/allow', { contact: aliceAtB, allow: false });
        ok('ui links: deny → the rule gone', dn['http'] === 200 && dn['had'] === true && ((await B.call('GET', '/api/links'))['allow'] as unknown[]).length === 0, JSON.stringify(dn));
        const hist = readFileSync(join(B.dir, 'me.local.history.jsonl'), 'utf8') + readFileSync(join(A.dir, 'me.local.history.jsonl'), 'utf8');
        ok('ui links: no link message nor code in either page\'s history', !hist.includes('sigelo-link/') && !/sgl1[1-9A-HJ-NP-Za-km-z]{16}/.test(hist));
      } finally {
        const closed = new Promise((r) => botWatch.on('close', r));
        botWatch.kill('SIGTERM'); await closed;
      }
      // ---- devices through the pages: A adds a device online; B's page scans its QR as the new device.
      // The device side runs carriers of its own files, configured as the CLI's are (the environment).
      const envWas = { ...process.env };
      Object.assign(process.env, { SIGELO_RELAY: 'relay.test', SIGELO_SHORT_RELAY: 'relay.test', SIGELO_RELAY_REGISTRY: 'off', SIGELO_RELAY_ENDPOINTS: JSON.stringify(endpoints) });
      try {
        const dvA = (await A.call('GET', '/api/devices')) as Record<string, any>;
        const add = await A.call('POST', '/api/devices/add', { name: 'phone' });
        const qrText = qd.scanPng(qr.toPng(qr.encode(String(add['qr']), { ecc: 'M' })));
        ok('ui devices e2e: add online → SIGELO:DEV:<short code> (the test relay named), worker after the roster\'s, state code; its QR reads back', add['http'] === 200 && String(add['qr']).startsWith(`SIGELO:DEV:${add['short']}`)
          && add['state'] === 'code' && add['worker'] === 1 && qrText === add['qr'] && dvA['devices'].length === 0, JSON.stringify(add));
        const early = await A.call('POST', '/api/devices/confirm', { id: add['id'], match: true });
        ok('ui devices e2e: confirm before the device answered → 409 device_state', early['http'] === 409 && early['error']?.check === 'device_state', JSON.stringify(early));
        const sc = await B.call('POST', '/api/devices/scan', { text: qrText, name: 'phone' });
        ok('ui devices e2e: B scans it (the QR\'s text) → joining, into its agents\' directory', sc['http'] === 200 && sc['kind'] === 'online' && sc['file'] === join(B.dir, 'agents', 'sigelo.phone.local.json'), JSON.stringify(sc));
        const words = await until(async () => ((await A.call('GET', '/api/devices'))['adding'] as { id: string; state: string; words: string }[]).find((x) => x.id === add['id'] && x.state === 'words' && x.words), 30000);
        const bWords = await until(async () => { const j = (await B.call('GET', '/api/devices'))['joining'] as { words: string | null } | null; return j?.words ?? undefined; }, 30000);
        ok('ui devices e2e: both pages show the same four words; A\'s waits for the human, nothing sent yet', words !== undefined && words.words === bWords && /^\w+ \w+ \w+ \w+$/.test(words.words)
          && !existsSync(join(B.dir, 'agents', 'sigelo.phone.local.json')), JSON.stringify([words, bWords]));
        const yes = await A.call('POST', '/api/devices/confirm', { id: add['id'], match: true });
        const doneA = await until(async () => ((await A.call('GET', '/api/devices'))['adding'] as { id: string; state: string }[]).find((x) => x.id === add['id'] && x.state === 'done'), 60000);
        const doneB = await until(async () => { const j = (await B.call('GET', '/api/devices'))['joining'] as { state: string; worker: number; did: string } | null; return j?.state === 'done' || j?.state === 'failed' ? j : undefined; }, 60000);
        const listed = ((await A.call('GET', '/api/devices'))['devices'] as { name: string; worker: number; paired: boolean; tier: string; did: string; seen: number | null }[]).find((x) => x.name === 'phone');
        ok('ui devices e2e: "They match" → the worker sent; A files it (paired, own); B\'s page has worker 1 in sigelo.phone.local.json, the device list taken', yes['http'] === 200 && doneA !== undefined
          && doneB?.state === 'done' && doneB.worker === 1 && doneB.did === listed?.did && (doneB as unknown as { list: number }).list >= 1 && listed?.paired === true && listed.tier === 'own'
          && load(join(B.dir, 'agents', 'sigelo.phone.local.json')).secret === Buffer.from(agentIdentitySeed(keeperRoot(rootFromMnemonic(A.words), 1), 1, 0)).toString('hex'), JSON.stringify([yes, doneA, doneB, listed]));
        // Offline: A's frames and words; B's page reads the frames (one, then all), wrong words, then the right ones.
        const off2 = await A.call('POST', '/api/devices/add', { name: 'tab', offline: true }), wd = await A.call('POST', '/api/devices/words', { id: off2['id'] });
        const frames = off2['frames'] as string[];
        const f1 = await B.call('POST', '/api/devices/scan', { texts: frames.slice(-1), name: 'tab' });
        const f2 = await B.call('POST', '/api/devices/scan', { texts: frames, name: 'tab' });
        const bad = await B.call('POST', '/api/devices/scan', { texts: frames, name: 'tab', words: 'abandon ability able about above absent' });
        const got = await B.call('POST', '/api/devices/scan', { texts: [...frames].reverse(), name: 'tab', words: String(wd['words']).toUpperCase() });
        ok('ui devices e2e: offline frames in any order: some → frames (have, count, missing), all → words; wrong words 409 device_words; right → worker 2 written, paired through the 7-day invite',
          (frames.length === 1 ? f1['state'] === 'words' : f1['state'] === 'frames' && f1['have'] === 1 && f1['count'] === frames.length) && f2['state'] === 'words' && bad['http'] === 409 && bad['error']?.check === 'device_words'
          && got['state'] === 'done' && got['worker'] === 2 && got['file'] === join(B.dir, 'agents', 'sigelo.tab.local.json') && existsSync(got['file']) && got['paired'] === true, JSON.stringify([f1, f2, bad, got]).slice(0, 600));
        // Revoke the online one: a wipe; the device takes it (device sync on its file), deletes its keys and answers; A forgets it.
        const rv = await A.call('POST', '/api/devices/revoke', { name: 'phone' });
        const phoneFile = join(B.dir, 'agents', 'sigelo.phone.local.json');
        const wiped = await new Promise<{ status: number | null; out: string }>((r) => {
          const c = spawn('node', [CLI, 'device', 'sync', '--identity', phoneFile, '--wait', '20'], { env: relayEnv });
          let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
          c.on('close', (status) => r({ status, out }));
        });
        const forgotten = await until(async () => (((await A.call('GET', '/api/state'))['groups'].mine as { did: string }[]).some((c) => c.did === listed?.did) ? undefined : true), 30000);
        const after = ((await A.call('GET', '/api/devices'))['devices'] as { name: string; revoked: number | null; paired: boolean }[]).find((x) => x.name === 'phone');
        ok('ui devices e2e: revoke phone → wipe sent (not lost); the device wipes itself and answers; A forgets it, listed revoked', rv['http'] === 200 && rv['lost'] === false && typeof rv['revoked'] === 'number'
          && !existsSync(phoneFile) && forgotten === true && after?.revoked === rv['revoked'] && after.paired === false, JSON.stringify([rv, after]) + wiped.out.slice(-400));
        const sy = await A.call('POST', '/api/devices/sync');
        ok('ui devices e2e: sync → the list to the one live device (tab)', sy['http'] === 200 && sy['synced'] === 1, JSON.stringify(sy));
        const histA = readFileSync(join(A.dir, 'me.local.history.jsonl'), 'utf8'), histB = readFileSync(join(B.dir, 'me.local.history.jsonl'), 'utf8');
        ok('ui devices e2e: no enrolment, identity or device message, no key and no code in either page\'s history', !/sigelo-(enrol|identity|device)\//.test(histA + histB) && !/"secret"|sgl1[1-9A-HJ-NP-Za-km-z]{16}/.test(histA + histB));
      } finally { for (const k of ['SIGELO_RELAY', 'SIGELO_SHORT_RELAY', 'SIGELO_RELAY_REGISTRY', 'SIGELO_RELAY_ENDPOINTS']) { if (envWas[k] === undefined) delete process.env[k]; else process.env[k] = envWas[k]; } }
      // ---- agents through the page (UI-API.md /api/agents/*): the keeper's workers; a one-time code issued on the
      // page's own session (the CLI's enrol refuses busy beside it); a Node agent runs init --enrol with it.
      {
        const noTok = await http(A.u.port, 'GET', '/api/agents/workers', {}), noOrig = await http(A.u.port, 'POST', '/api/agents/enrol-code', { 'X-Sigelo-Token': A.u.token, 'Content-Type': 'application/json' }, { name: 'x' });
        ok('ui agents: GET /api/agents/workers without the token, POST /api/agents/enrol-code without Origin → 403', noTok.status === 403 && noOrig.status === 403);
        type Wk = { worker: number; name: string; did: string; original: string; placed: string; status: string; tier: string | null; contact: string | null; local: string | null; revoked: number | null; attested_until: number | null;
          enrolling: { id: string; state: string; code: string | null; words: string | null; command: string | null; verified?: boolean; confirm_words?: boolean; words_ok?: boolean | null } | null };
        const wl = async () => (await A.call('GET', '/api/agents/workers')) as { http: number; keeper: boolean; seat: string | null; workers: Wk[] };
        const w0 = await wl();
        ok('ui agents: the list from the keeper: bot worker 0 on this machine, enrolled; phone revoked; tab a device', w0.http === 200 && w0.keeper === true
          && w0.workers.find((w) => w.worker === 0)?.status === 'enrolled' && w0.workers[0]?.local === 'bot' && w0.workers.find((w) => w.name === 'phone')?.status === 'revoked'
          && w0.workers.find((w) => w.name === 'tab')?.placed === 'device', JSON.stringify(w0).slice(0, 600));
        const bad = await A.call('POST', '/api/agents/enrol-code', { name: 'Not OK' }), taken = await A.call('POST', '/api/agents/enrol-code', { name: 'bot' }), noB = await B.call('POST', '/api/agents/rename', { worker: 0, name: 'x' });
        ok('ui agents: a bad name → 400; a name a worker has → 409 name_taken; B (keeper of its own, no worker 0) → 404 worker', bad['http'] === 400 && taken['http'] === 409 && taken['error']?.check === 'name_taken'
          && noB['http'] === 404 && noB['error']?.check === 'worker', JSON.stringify([bad, taken, noB]));
        const cli = (args: string[], env: Record<string, string>) => new Promise<{ status: number | null; out: string }>((r) => {
          const c = spawn('node', [CLI, ...args], { env });
          let out = ''; c.stdout.on('data', (d) => { out += d; }); c.stderr.on('data', (d) => { out += d; });
          c.on('close', (status) => r({ status, out }));
        });
        const busyCli = await cli(['enrol', '--name', 'cli', '--identity', join(A.dir, 'me.local.json')], relayEnv);
        ok('ui agents: the CLI\'s enrol beside the page → busy (the page enrols)', busyCli.status === 1 && /busy|open in sigelo-agent ui/.test(busyCli.out), busyCli.out.slice(-300));
        const ec = await A.call('POST', '/api/agents/enrol-code', { name: 'vps', tier: 'friend' });
        const KA = keeperRoot(rootFromMnemonic(A.words), 1);
        ok('ui agents: enrol-code → worker 3 (after the roster\'s), an enrol code (ENROL-, 8 characters) for 10 minutes, the command for the agent\'s machine, tier friend', ec['http'] === 200 && ec['worker'] === 3
          && /^ENROL-[0-9A-Z]{4}-[0-9A-Z]{4}$/.test(String(ec['code'])) && ec['state'] === 'code' && Math.abs(ec['exp'] - Date.now() / 1000 - 600) < 30
          && ec['command'] === `SIGELO_RELAY=relay.test sigelo-agent init --enrol ${ec['code']}` && ec['tier'] === 'friend' && typeof ec['did'] === 'string', JSON.stringify(ec));
        const st0 = await A.call('GET', '/api/state');
        ok('ui agents: the code\'s own invite is not among the page\'s pending invites (it shows in Agents)', !(st0['pending'].invites as { name: string }[]).some((x) => x.name.includes('(enrolling)')), JSON.stringify(st0['pending']));
        const vpsFile = join(H, 'vps', 'sigelo.local.json');
        mkdirSync(join(H, 'vps'), { recursive: true, mode: 0o700 });
        const joined = await cli(['init', '--enrol', String(ec['code']), '--wait', '90'], { ...relayEnv, SIGELO_IDENTITY: vpsFile });
        const done_ = async () => { const w = (await wl()).workers.find((x) => x.worker === 3); return w?.status === 'enrolled' && w.contact ? w : undefined; };
        let vps = await until(done_, 30000);
        ok('ui agents: a Node agent runs init --enrol CODE → worker 3 on its machine (its key from my keeper root), paired with me', joined.status === 0 && existsSync(vpsFile)
          && load(vpsFile).secret === Buffer.from(agentIdentitySeed(KA, 3, 0)).toString('hex'), joined.out.slice(-600));
        ok('ui agents: the list shows it enrolled: on another machine, tier friend (my choice), its contact; the four words kept', vps !== undefined && vps.placed === 'remote' && vps.tier === 'friend'
          && vps.did === ec['did'] && /^\w+ \w+ \w+ \w+$/.test(vps.enrolling?.words ?? '') && joined.out.includes(vps.enrolling!.words!) && (vps.attested_until ?? 0) > Date.now() / 1000 + 80 * 86400, JSON.stringify(vps) + joined.out.slice(-300));
        {
          // Its vouching (ENROL.md "Renewal"): the list's renewal (auto on, ok, Renew now here); the switch off and on (the roster's
          // renew); Renew now sends a fresh 90-day attestation over the pairing, which the agent's inbox takes.
          type Rn = { auto: boolean; until: number | null; state: string; can: boolean };
          const rn = (): Promise<Rn | null> => wl().then((x) => (x.workers.find((y) => y.worker === 3) as unknown as { renewal: Rn | null } | undefined)?.renewal ?? null);
          const r0 = await rn(), off = await A.call('POST', '/api/agents/renew', { worker: 3, auto: false }), r1 = await rn();
          const kf = join(A.dir, 'me.local.keeper.json'), kOff = (JSON.parse(readFileSync(kf, 'utf8')) as { workers: Record<string, { renew?: boolean }> }).workers['3']!.renew;
          const on = await A.call('POST', '/api/agents/renew', { worker: 3, auto: true }), r2 = await rn();
          const opAtt = (): number => Math.max(0, ...((load(vpsFile) as unknown as { attestations: { body: { ctx: string; iat: number } }[] }).attestations.filter((x) => x.body.ctx === 'sigelo-relay/operator').map((x) => x.body.iat)));
          const iat0 = opAtt();
          await new Promise((r) => setTimeout(r, 1100));
          const now_ = await A.call('POST', '/api/agents/renew', { worker: 3 });
          const took = await cli(['inbox', '--wait', '15'], { ...relayEnv, SIGELO_IDENTITY: vpsFile }), iat1 = opAtt();
          const bad = await A.call('POST', '/api/agents/renew', { worker: 0 });
          ok('ui agents: renewal: the list says auto, ok, Renew now here; Renew automatically off and on (the roster\'s renew: false, then gone); Renew now → a fresh attestation the agent takes; on a local agent 409 renew_local',
            r0?.auto === true && r0.state === 'ok' && r0.can === true && off['http'] === 200 && r1?.auto === false && kOff === false && on['http'] === 200 && r2?.auto === true
              && now_['http'] === 200 && typeof now_['until'] === 'number' && iat1 > iat0 && bad['error']?.check === 'renew_local', JSON.stringify([r0, off, r1, kOff, on, now_, iat0, iat1, bad]) + took.out.slice(-300));
          vps = (await wl()).workers.find((x) => x.worker === 3) ?? vps;
        }
        const st1 = await A.call('GET', '/api/state'), inMine = (st1['groups'].mine as { did: string; ours: boolean; name: string }[]).find((c) => c.did === vps?.contact);
        ok('ui agents: it sits in Mine (ours by the attestation), named vps; the temporary DID forgotten', inMine?.ours === true && inMine.name === 'vps'
          && !([...st1['groups'].mine, ...st1['groups'].contacts] as { name: string }[]).some((c) => c.name.includes('(enrolling)')), JSON.stringify(st1['groups']).slice(0, 500));
        const vc = (st1['groups'].mine as { did: string; words_checked: boolean }[]).find((c) => c.did === vps?.contact);
        ok('ui agents: own enrolment, no tap: the worker is words-checked (its DID is the one derived here), the row says verified', vc?.words_checked === true && vps?.enrolling?.verified === true
          && vps.enrolling.confirm_words === false, JSON.stringify([vc, vps?.enrolling]));
        const rn = await A.call('POST', '/api/agents/rename', { worker: 3, name: 'vps2' });
        ok('ui agents: rename → the roster and its contact', rn['http'] === 200 && (await wl()).workers.find((x) => x.worker === 3)?.name === 'vps2'
          && ((await A.call('GET', '/api/state'))['groups'].mine as { did: string; name: string }[]).find((c) => c.did === vps?.contact)?.name === 'vps2', JSON.stringify(rn));
        // Retire and reuse (design/did-reuse.md): worker 3 retired while it runs, its handover asked and answered by its
        // machine (enrol --hand-over there), kept sealed; then the same DID placed on another machine with it, no rotation.
        {
          type Ho = Wk & { retired: number | null; handover: string | null };
          const badR = await A.call('POST', '/api/agents/retire', { worker: 3, handover: 'yes' }), early = await A.call('POST', '/api/agents/reuse', { worker: 3 });
          ok('ui agents: retire with handover not a boolean → 400; reuse of a live worker → 409 not_retired', badR['http'] === 400 && early['http'] === 409 && early['error']?.check === 'not_retired', JSON.stringify([badR, early]));
          const handing = cli(['enrol', '--hand-over', '--wait', '60'], { ...relayEnv, SIGELO_IDENTITY: vpsFile });
          await new Promise((r) => setTimeout(r, 1500));
          const rt = await A.call('POST', '/api/agents/retire', { worker: 3 });
          ok('ui agents: retire → retired, its handover asked (it is a contact here)', rt['http'] === 200 && typeof rt['retired'] === 'number' && rt['handover'] === 'asked', JSON.stringify(rt));
          const ho = await handing;
          const ready = await until(async () => { const w = (await wl()).workers.find((x) => x.worker === 3) as Ho | undefined; return w?.status === 'retired' && w.handover === 'ready' ? w : undefined; }, 30000);
          ok('ui agents: its machine hands over (enrol --hand-over, exit 0); the list says retired, handover ready, no enrolment', ho.status === 0 && ho.out.includes('handed over to its operator')
            && ready !== undefined && ready.enrolling === null && ready.retired === rt['retired'], ho.out.slice(-400) + JSON.stringify(ready));
          const twice = await A.call('POST', '/api/agents/retire', { worker: 3 }), oldCopy = await cli(['contacts'], { ...relayEnv, SIGELO_IDENTITY: vpsFile });
          ok('ui agents: retire again → 409 retired; the old copy refuses everything (handed over)', twice['http'] === 409 && twice['error']?.check === 'retired' && oldCopy.status === 1 && oldCopy.out.includes('handed over'), JSON.stringify(twice) + oldCopy.out.slice(-300));
          const ru = await A.call('POST', '/api/agents/reuse', { worker: 3, name: 'vps3' });
          ok('ui agents: reuse → a one-time enrol code for worker 3, the same DID (no rotation: it handed over), its handover with it', ru['http'] === 200 && ru['worker'] === 3 && ru['did'] === ec['did']
            && ru['rotated'] === false && ru['handover'] === true && /^ENROL-/.test(String(ru['code'])) && (await wl()).workers.find((x) => x.worker === 3)?.status === 'pending', JSON.stringify(ru));
          const v3File = join(H, 'vps3', 'sigelo.local.json');
          mkdirSync(join(H, 'vps3'), { recursive: true, mode: 0o700 });
          const j3 = await cli(['init', '--enrol', String(ru['code']), '--wait', '90'], { ...relayEnv, SIGELO_IDENTITY: v3File });
          const back = await until(async () => { const w = (await wl()).workers.find((x) => x.worker === 3); return w?.status === 'enrolled' && w.contact && w.name === 'vps3' ? w : undefined; }, 30000);
          ok('ui agents: the new machine takes the code: worker 3 again, the same key (rotation 0), the handover came; the list says enrolled, vps3', j3.status === 0 && back !== undefined
            && load(v3File).secret === Buffer.from(agentIdentitySeed(KA, 3, 0)).toString('hex') && j3.out.includes('handover: the retired copy\'s state came with it') && back.contact === vps?.contact, j3.out.slice(-600) + JSON.stringify(back));
          if (back) vps = back;
          // A reuse's code cancelled: before its key went, retired again on its first date and its handover kept again; once
          // it may have gone (needs_send: the grant built, its send failed), revoked and nothing kept for it.
          const HOL = await import(pathToFileURL(join(import.meta.dirname, '..', 'contact', 'handover.mjs')).href) as { seal(s: object, K: Uint8Array, i: number): string; KEEP_S: number };
          const kpath = join(A.dir, 'me.local.keeper.json'), hpath = join(A.dir, 'me.local.handover.json'), epath = join(A.dir, 'me.local.enrol.json'), t9 = Math.floor(Date.now() / 1000) - 86400;
          const kj = JSON.parse(readFileSync(kpath, 'utf8')) as { workers: Record<string, object> }, hj = existsSync(hpath) ? JSON.parse(readFileSync(hpath, 'utf8')) as { v: string; workers: Record<string, object> } : { v: 'sigelo-handover/1', workers: {} };
          for (const i of [9, 10]) {
            kj.workers[String(i)] = { name: `spare${i}`, n: 0, did: `did:sigelo:zSpare${i}`, original: `did:sigelo:zSpare${i}`, placed: 'remote', at: t9, retired: t9 };
            hj.workers[String(i)] = { id: String(i % 10).repeat(32), original: `did:sigelo:zSpare${i}`, n: 0, asked: t9, exp: t9 + HOL.KEEP_S, sealed: HOL.seal({ body: { v: 'x' }, sig: 'x' }, KA, i), at: t9 };
          }
          writeFileSync(kpath, JSON.stringify(kj)); writeFileSync(hpath, JSON.stringify(hj));
          const r9 = await A.call('POST', '/api/agents/reuse', { worker: 9 }), r10 = await A.call('POST', '/api/agents/reuse', { worker: 10 });
          const ej = JSON.parse(readFileSync(epath, 'utf8')) as { issued: Record<string, { needs_send?: number }> };
          ej.issued[String(r9['id'])]!.needs_send = Math.floor(Date.now() / 1000); writeFileSync(epath, JSON.stringify(ej));
          const c9 = await A.call('POST', '/api/agents/cancel', { id: r9['id'] }), c10 = await A.call('POST', '/api/agents/cancel', { id: r10['id'] });
          const kk = (JSON.parse(readFileSync(kpath, 'utf8')) as { workers: Record<string, { revoked?: number; retired?: number; reused?: number }> }).workers;
          const hk = (JSON.parse(readFileSync(hpath, 'utf8')) as { workers: Record<string, { sealed?: string }> }).workers;
          ok('ui agents: a reuse cancelled once its grant may have gone (needs_send) → revoked, its handover not kept', r9['handover'] === true && typeof c9['revoked'] === 'number'
            && typeof kk['9']?.revoked === 'number' && hk['9'] === undefined, JSON.stringify([r9['http'], c9, kk['9'], hk['9']]));
          ok('ui agents: a reuse cancelled before its key went → retired again on the date it was retired, its handover kept again', r10['handover'] === true && c10['revoked'] === null
            && kk['10']?.retired === t9 && kk['10']?.reused === undefined && typeof hk['10']?.sealed === 'string', JSON.stringify([c10, kk['10']]));
          for (const i of ['9', '10']) delete kk[i];
          writeFileSync(kpath, JSON.stringify({ ...JSON.parse(readFileSync(kpath, 'utf8')), workers: kk }));
          const hk2 = JSON.parse(readFileSync(hpath, 'utf8')) as { workers: Record<string, object> };
          delete hk2.workers['10']; writeFileSync(hpath, JSON.stringify(hk2));
        }
        // A standby: the seat on another device (the list naming another holder): agents are enrolled at the seat only.
        const lp = join(A.dir, 'me.local.devices.json'), keepList = readFileSync(lp, 'utf8'), l = JSON.parse(keepList);
        writeFileSync(lp, JSON.stringify({ ...l, seat: { holder: 'did:sigelo:zElsewhere', epoch: 9 } }));
        const se = await A.call('POST', '/api/agents/enrol-code', { name: 'other' }), sr = await A.call('POST', '/api/agents/revoke', { worker: 3 }), sw = await wl();
        const sre = await A.call('POST', '/api/agents/retire', { worker: 3 }), sru = await A.call('POST', '/api/agents/reuse', { worker: 3 });
        const sen = await A.call('POST', '/api/agents/enrol', { agent: 'default' }), spa = await A.call('POST', '/api/agents/pair', { agent: 'default' });
        writeFileSync(lp, keepList);
        ok('ui agents: the seat elsewhere → POST /api/agents/enrol and /api/agents/pair 409 seat_elsewhere (no worker index handed out off the seat)', sen['http'] === 409 && sen['error']?.check === 'seat_elsewhere'
          && spa['http'] === 409 && spa['error']?.check === 'seat_elsewhere', JSON.stringify([sen, spa]));
        ok('ui agents: the seat elsewhere → enrol-code, revoke, retire and reuse 409 seat_elsewhere; the list still reads (seat elsewhere)', se['http'] === 409 && se['error']?.check === 'seat_elsewhere'
          && sr['http'] === 409 && sr['error']?.check === 'seat_elsewhere' && sre['error']?.check === 'seat_elsewhere' && sru['error']?.check === 'seat_elsewhere' && sw.http === 200 && sw.seat === 'elsewhere', JSON.stringify([se, sr, sre, sru, sw.seat]));
        const rv = await A.call('POST', '/api/agents/revoke', { worker: 3 }), after = (await wl()).workers.find((x) => x.worker === 3);
        const gone = !([...(await A.call('GET', '/api/state'))['groups'].mine] as { did: string }[]).some((c) => c.did === vps?.contact);
        ok('ui agents: revoke → revoked, its contact forgotten, the attestation\'s end said; again → 409 revoked', rv['http'] === 200 && typeof rv['revoked'] === 'number' && rv['forgot'] === vps?.contact
          && rv['attested_until'] === vps?.attested_until && after?.status === 'revoked' && gone && (await A.call('POST', '/api/agents/revoke', { worker: 3 }))['error']?.check === 'revoked', JSON.stringify([rv, after]));
        {
          // Its next key not published (the relay was not reached): the list says pending and why; Revoke again ("Publish again")
          // publishes the same rotation, then the list says published and a third is 409 revoked.
          const kp3 = join(A.dir, 'me.local.keeper.json'), k3 = JSON.parse(readFileSync(kp3, 'utf8')) as { workers: Record<string, Record<string, unknown>> }, rot3 = k3.workers['3']!['n'];
          const was = (after as unknown as { publish?: string }).publish;
          delete k3.workers['3']!['published']; k3.workers['3']!['publish'] = { check: 'offline', detail: 'the relay was not reached' }; writeFileSync(kp3, JSON.stringify(k3));
          const pend = (await wl()).workers.find((x) => x.worker === 3) as unknown as { publish: string; publish_why: string | null };
          const again = await A.call('POST', '/api/agents/revoke', { worker: 3 }), pub = (await wl()).workers.find((x) => x.worker === 3) as unknown as { publish: string };
          const k3b = JSON.parse(readFileSync(kp3, 'utf8')) as { workers: Record<string, Record<string, unknown>> };
          ok('ui agents: revoked, its next key not published → the list says publish pending and why; Revoke again publishes the same rotation (published, the roster\'s n unchanged); then 409 revoked',
            was === 'published' && pend.publish === 'pending' && pend.publish_why === 'the relay was not reached' && again['http'] === 200 && again['again'] === true && (again['rotation'] as { published?: boolean })?.published === true
              && pub.publish === 'published' && k3b.workers['3']!['n'] === rot3 && typeof k3b.workers['3']!['published'] === 'number' && (await A.call('POST', '/api/agents/revoke', { worker: 3 }))['error']?.check === 'revoked', JSON.stringify([was, pend, again, pub]));
        }
        const ec2 = await A.call('POST', '/api/agents/enrol-code', { name: 'later' }), cn = await A.call('POST', '/api/agents/revoke', { worker: ec2['worker'] });
        ok('ui agents: a code nobody used, revoked → cancelled, the index free again', ec2['worker'] === 4 && cn['cancelled'] === true && !(await wl()).workers.some((x) => x.worker === 4), JSON.stringify([ec2, cn]));
        // The optional switch: confirm_words holds the key until "They match" (enrol-words).
        const ec3 = await A.call('POST', '/api/agents/enrol-code', { name: 'asked', confirm_words: true, operator_name: 'boss' });
        const askedFile = join(H, 'asked', 'sigelo.local.json');
        mkdirSync(join(H, 'asked'), { recursive: true, mode: 0o700 });
        const joining = cli(['init', '--enrol', String(ec3['code']), '--wait', '90'], { ...relayEnv, SIGELO_IDENTITY: askedFile });
        const waits = await until(async () => { const w = (await wl()).workers.find((x) => x.worker === 4); return w?.enrolling?.state === 'words' && w.enrolling.words ? w : undefined; }, 30000);
        await new Promise((r) => setTimeout(r, 3000));
        const still = (await wl()).workers.find((x) => x.worker === 4);
        ok('ui agents: confirm_words → the agent answered, its words shown, its key held (not enrolled) until the human says', ec3['confirm_words'] === true && waits !== undefined
          && still?.status === 'pending' && still.enrolling?.words_ok === null && !existsSync(askedFile), JSON.stringify(still));
        const yes = await A.call('POST', '/api/agents/enrol-words', { id: ec3['id'], match: true }), joined3 = await joining;
        const asked = await until(async () => { const w = (await wl()).workers.find((x) => x.worker === 4); return w?.status === 'enrolled' ? w : undefined; }, 30000);
        const askedOp = (JSON.parse(readFileSync(askedFile.replace(/\.json$/, '.contacts.json'), 'utf8')) as { contacts: Record<string, { name: string }> }).contacts;
        ok('ui agents: "They match" → its key goes, enrolled; the agent files me as the label I gave (operator_name)', yes['http'] === 200 && joined3.status === 0 && asked !== undefined
          && Object.values(askedOp).map((c) => c.name).join() === 'boss', JSON.stringify([yes, asked, askedOp]) + joined3.out.slice(-300));
        const nw = await A.call('POST', '/api/agents/enrol-words', { id: 'nope', match: true }), pt = await A.call('POST', '/api/pow/try', {});
        ok('ui agents: enrol-words for no such enrolment 404; pow/try with every relay connected → tried none', nw['http'] === 404 && pt['http'] === 200 && Array.isArray(pt['tried']), JSON.stringify([nw, pt]));
        const rt = await A.call('POST', '/api/relays/test', { relay: 'relay.test' }), rb = await A.call('POST', '/api/relays/test', { relay: 'not a host' }), rn2 = await A.call('POST', '/api/relays/test', { relay: 'nowhere.invalid' });
        ok('ui relay picker: Test → the test relay answers (ms); a bad host 400; a host that does not answer → ok false, why', rt['http'] === 200 && rt['ok'] === true && typeof rt['ms'] === 'number'
          && rb['http'] === 400 && rn2['http'] === 200 && rn2['ok'] === false && typeof rn2['detail'] === 'string', JSON.stringify([rt, rb, rn2]));
        const hist = readFileSync(join(A.dir, 'me.local.history.jsonl'), 'utf8');
        ok('ui agents: no enrolment or identity message, no key in the page\'s history', !/sigelo-(enrol|identity)\//.test(hist) && !/"secret"/.test(hist));
      }
      const forgot = await A.call('POST', '/api/words', { contact: bob!.did, match: false });
      ok('ui e2e: "They don\'t" forgets and blocks', forgot['http'] === 200 && !((await A.call('GET', '/api/state'))['groups'].contacts as { did: string }[]).some((c) => c.did === bob!.did));
    } finally {
      await A.u.close(); await B.u.close();
      await relay.close?.();
    }
  }
  rmSync(H, { recursive: true, force: true });
}

// ── search (UI-API.md "Search", 0.1.20 item 1): GET /api/search over a page whose carrier is a stand-in that notes every
// call made of it (only contacts() and the files are real): hits across two contacts and a group, newest first, the
// limit, case and accents, the snippet and its mark, a signed message by its text (not its signature line), photos and a
// contact gone left out, the scope, 400 on a short query; and no call of the carrier at all: nothing sent, no relay.
{
  type Hit = { chat: string; kind: string; name: string; n: number | string; dir: string; at: number; text: string; snippet: string; mark: [number, number] };
  type Page = { dispatch(m: string, u: URL, b?: unknown): Promise<[number, { hits: Hit[]; error?: { check: string } }]> };
  const { contactModule } = await import('./sigelo-agent-contact.ts');
  const P = await contactModule<{ makePage(o: object): Page; foldMap(t: string): { f: string }; matchIn(t: string, want: string): { snippet: string; mark: [number, number] } | null }>('page');
  const A = 'did:sigelo:zAna', B = 'did:sigelo:zBo', GID = 'a'.repeat(32), called: string[] = [];
  const person = (d: string, name: string) => ({ did: d, name, chain: [d], revoked: false, pair: null });
  const real: Record<string, unknown> = { setTopics() {}, setTopicFiled() {}, contacts: () => ({ contacts: [person(A, 'ana'), person(B, 'bo')], invites: [] }), platform: { files: { read: (f: string) => (f === 'groups.json' ? '{}' : null) } }, relay: 'relay.test' };
  const carrier = new Proxy(real, { get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : () => { called.push(k); }) });
  const G = { list: () => [{ gid: GID, name: 'Trip', status: 'member' }],
    history: () => [{ mid: 'm1', content: 'Cafe at noon', mine: false, name: 'cy', received: 30 }, { mid: 'm2', content: 'no match here', mine: true, received: 50 },
      { mid: 'm3', content: 'harbour from the boat', photo: {}, mine: false, received: 55 }, { mid: 'm4', content: 'Photo', photo: {}, mine: false, received: 56 }] };
  const long = `${'x'.repeat(150)} the CAFÉ by the river ${'y'.repeat(150)}`;
  const st = 'Café deal, signed\n-- Signed with sigelo by able baker charlie delta. Check it in the sigelo app.\nsigelo-statement/0 Y2FmZWNhZmU';
  const lines = [{ n: 1, at: 10, kind: 'in', did: A, text: 'café on Friday?' }, { n: 2, at: 20, kind: 'out', did: B, text: 'the CAFE is closed' }, { n: 3, at: 25, kind: 'in', did: A, text: 'Photo cafe', label: 'sigelo-photo/0', photo: {} },
    { n: 4, at: 35, kind: 'in', did: A, text: st, label: 'sigelo-statement/0' }, { n: 5, at: 40, kind: 'in', did: B, text: long }, { n: 6, at: 60, kind: 'in', did: 'did:sigelo:zGone', text: 'cafe' },
    { n: 7, at: 41, kind: 'in', did: A, text: 'Photo', label: 'sigelo-photo/0', photo: { caption: 'the harbour at dusk' } }, { n: 8, at: 42, kind: 'out', did: B, text: 'File: plan.pdf', label: 'sigelo-file/0', file: { name: 'harbour.pdf', caption: 'Harbour plan' } },
    { n: 9, at: 43, kind: 'out', did: B, text: 'File: harbour.pdf', label: 'sigelo-file/0', file: { name: 'harbour.pdf' } }];
  const page = P.makePage({ makeCarrier: () => carrier, link: {}, linksFile: 'links.json', groups: G, groupsFile: 'groups.json', enrolFile: null, codeKind: () => 'invite', unlogged: /^$/,
    store: { readHistory: () => lines.map((l) => JSON.stringify(l) + '\n').join(''), append() {}, clearHistory() {}, readData: () => null, writeData() {} },
    hooks: { me: () => ({ did: 'did:sigelo:zMe', original: 'did:sigelo:zMe', chain: ['did:sigelo:zMe'] }), defer() {}, every() {} } });
  const find = async (qs: string) => { const [status, body] = await page.dispatch('GET', new URL(`http://127.0.0.1/api/search?${qs}`)); return { status, hits: body.hits ?? [], check: body.error?.check }; };
  const all = await find('q=CAF%C3%89'), keys = all.hits.map((x) => `${x.kind}:${x.n}`).join(' ');
  ok('search: hits across two contacts and a group, newest first; a photo and a contact gone left out', all.status === 200 && keys === 'contact:5 contact:4 group:m1 contact:2 contact:1', keys);
  const h5 = all.hits[0]!, h4 = all.hits[1]!, g1 = all.hits[2]!;
  ok('search: a hit says its chat, kind, name, n, dir, at and text', h5.chat === B && h5.name === 'bo' && h5.dir === 'in' && h5.at === 40 && h5.text === long
    && g1.chat === GID && g1.kind === 'group' && g1.name === 'Trip' && g1.n === 'm1' && g1.dir === 'in', JSON.stringify([h5.chat, g1]));
  ok('search: the snippet ≤ 120 characters around the first hit, … where cut, mark on the hit as written', h5.snippet.length <= 120 && h5.snippet.startsWith('…') && h5.snippet.endsWith('…')
    && h5.snippet.slice(...h5.mark) === 'CAFÉ' && all.hits[3]!.snippet.slice(...all.hits[3]!.mark) === 'CAFE' && all.hits[4]!.snippet.slice(...all.hits[4]!.mark) === 'café', h5.snippet);
  ok('search: a signed message by its text, never its signature line', h4.snippet === 'Café deal, signed' && (await find('q=y2fmz')).hits.length === 0 && (await find('q=charlie')).hits.length === 0, h4.snippet);
  ok('search: case and accents folded both ways (cafe, CAFÉ, Café the same)', (await find('q=cafe')).hits.length === 5 && (await find('q=Caf%C3%A9')).hits.length === 5);
  const two = await find('q=cafe&limit=2'), one = await find(`q=cafe&contact=${encodeURIComponent(A)}`), grp = await find(`q=cafe&group=${GID}`);
  ok('search: limit, and scoped to one contact or one group', two.hits.map((x) => x.n).join() === '5,4' && one.hits.map((x) => x.n).join() === '4,1' && grp.hits.map((x) => x.n).join() === 'm1', JSON.stringify([two.hits.length, one.hits.map((x) => x.n)]));
  const short = await find('q=c'), blank = await find('q=%20%20'), none = await find('q='), bad = await find('q=cafe&limit=0'), who = await find('q=cafe&contact=did:sigelo:zGone'), nog = await find(`q=cafe&group=${'b'.repeat(32)}`);
  ok('search: a query under 2 characters → 400 query; limit 0 → 400; a stranger → 404 not_contact; no such group → 404 group_unknown',
    [short, blank, none].every((x) => x.status === 400 && x.check === 'query') && bad.status === 400 && who.status === 404 && who.check === 'not_contact' && nog.status === 404 && nog.check === 'group_unknown');
  const caps = await find('q=harbour');
  ok('search: a photo\'s and a file\'s caption found (its text the caption), a group photo\'s too; a file without one, its name, a photo without one left out',
    caps.hits.map((x) => `${x.kind}:${x.n}`).join(' ') === 'group:m3 contact:8 contact:7' && caps.hits[1]!.text === 'Harbour plan' && caps.hits[2]!.text === 'the harbour at dusk', JSON.stringify(caps.hits.map((x) => [x.n, x.text])));
  ok('search: nothing asked of the carrier (no send, no sync, no receipt, no relay)', called.length === 0, called.join());
  ok('search: foldMap and matchIn as units (İ, a decomposed é, an emoji cut whole)', P.foldMap('İstanbul').f.startsWith('i') && P.matchIn('café x', P.foldMap('CAFÉ').f)?.mark.join() === '0,5'
    && !/^…[\udc00-\udfff]/.test(P.matchIn('😀'.repeat(100) + 'hit', 'hit')?.snippet ?? ''));
}

// ── inline queries (UI-API.md "Inline queries"): POST /api/inline → sigelo-inline/0 {id, query, chat} to my own agent whose caps
// said inline: true; its answer on the same label → {rows}, never a message of the history; none in time → {rows: [], timeout: true}.
{
  type Ans = { rows?: string[]; timeout?: boolean; error?: string | { check: string } };
  type Page = { dispatch(m: string, u: URL, b?: unknown): Promise<[number, Ans & { messages?: unknown[] }]> };
  const { contactModule } = await import('./sigelo-agent-contact.ts');
  const P = await contactModule<{ makePage(o: object): Page; INLINE_LABEL: string }>('page');
  const OWN = 'did:sigelo:zScout', OLD = 'did:sigelo:zOldhost', PAL = 'did:sigelo:zPal', sent: { to: string; content: Record<string, string>; label: string }[] = [], deferred: (() => void)[] = [];
  const person = (d: string, name: string, tier: string) => ({ did: d, name, chain: [d], revoked: false, pair: null, tier, kind: 'agent' });
  let inbox: Record<string, unknown>[] = [], onEv: (e: unknown) => void = () => {}, status = 'sent';
  const real: Record<string, unknown> = { setTopics() {}, setTopicFiled() {}, contacts: () => ({ contacts: [person(OWN, 'scout', 'own'), person(OLD, 'oldie', 'own'), person(PAL, 'pal', 'friend')], invites: [] }), platform: { files: { read: () => null } }, relay: 'relay.test',
    send: async (to: string, content: Record<string, string>, o: { label: string }) => { sent.push({ to, content, label: o.label }); return { status, id: 'm1' }; },
    inbox: async () => { const m = inbox; inbox = []; return { messages: m, events: [], dropped: {} }; } };
  const carrier = new Proxy(real, { get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : () => {}) });
  const lines: string[] = [];
  const caps = { fields: [], inline: true };
  const page = P.makePage({ makeCarrier: (ev: (e: unknown) => void) => { onEv = ev; return carrier; }, link: {}, linksFile: 'links.json', groups: null, groupsFile: 'groups.json', enrolFile: null, codeKind: () => 'invite', unlogged: /^$/,
    store: { readHistory: () => '', append(l: string) { lines.push(l); }, clearHistory() {}, readData: () => JSON.stringify({ host: { [OWN]: caps, [OLD]: { fields: [] }, [PAL]: caps } }), writeData() {} },
    hooks: { me: () => ({ did: 'did:sigelo:zMe', original: 'did:sigelo:zMe', chain: ['did:sigelo:zMe'] }), defer: (f: () => void) => { deferred.push(f); }, every() {}, inlineMs: 300 } });
  const call = async (b: unknown): Promise<[number, Ans]> => { const [s, x] = await page.dispatch('POST', new URL('http://127.0.0.1/api/inline'), b); return [s, x]; };
  // The agent's answer: delivered as the carrier would (an event, the page's drain).
  const answer = (content: unknown, from = OWN): void => { inbox.push({ type: 'message', id: 'r1', from, name: 'scout', label: P.INLINE_LABEL, content }); onEv({ type: 'message' }); for (const f of deferred.splice(0)) f(); };
  const p1 = call({ agent: OWN, query: '  three pizza places ', chat: 'Ana' });
  await new Promise((r) => setTimeout(r, 30));
  const q1 = sent[0];
  answer({ id: q1?.content.id, rows: ['Da Michele', '', 5, 'x'.repeat(300)] });
  const [s1, a1] = await p1;
  ok('inline: POST /api/inline → sigelo-inline/0 {id, query, chat} to my agent; its answer → {rows} (blank and non-text rows dropped, each ≤ 200)',
    s1 === 200 && q1?.to === OWN && q1.label === P.INLINE_LABEL && /^[0-9a-f]{12}$/.test(q1.content.id ?? '') && q1.content.query === 'three pizza places' && q1.content.chat === 'Ana'
      && JSON.stringify(a1.rows?.map((r) => r.length)) === '[10,200]' && a1.timeout === undefined, JSON.stringify([q1, a1]));
  ok('inline: the answer is never a message (nothing in the history)', !lines.some((l) => l.includes('Da Michele')), lines.join());
  const p2 = call({ agent: OWN, query: 'q' });
  await new Promise((r) => setTimeout(r, 30));
  answer({ id: sent[1]?.content.id, rows: ['from someone else'] }, PAL);
  answer({ id: 'ffffffffffff', rows: ['for no query'] });
  const [s2, a2] = await p2;
  ok('inline: no answer in time (here 300 ms; 30 s) → {rows: [], timeout: true}; an answer from another contact, or for no waiting query, dropped',
    s2 === 200 && JSON.stringify(a2) === '{"rows":[],"timeout":true}' && sent[1]?.content.chat === '' && !lines.some((l) => l.includes('someone else') || l.includes('no query')), JSON.stringify(a2));
  const p3 = call({ agent: OWN, query: 'q' });
  await new Promise((r) => setTimeout(r, 30));
  answer({ id: sent[2]?.content.id, rows: [], error: 'down' });
  ok('inline: the agent\'s error (down, failed, timeout, replaced) passed on', JSON.stringify((await p3)[1]) === '{"rows":[],"error":"down"}');
  status = 'queued';
  ok('inline: not at the relay now (queued) → {rows: [], error: unsent} at once', JSON.stringify((await call({ agent: OWN, query: 'q' }))[1]) === '{"rows":[],"error":"unsent"}');
  status = 'sent';
  const n0 = sent.length, bad = [await call({ agent: PAL, query: 'q' }), await call({ agent: OLD, query: 'q' }), await call({ agent: OWN, query: '  ' }), await call({ agent: OWN, query: 'x'.repeat(501) }),
    await call({ agent: OWN, query: 'q', chat: 'a\nb' }), await call({ agent: 'did:sigelo:zNobody', query: 'q' })];
  ok('inline: refused: not my agent → 409 inline_not_own; an agent whose caps never said inline (an older host) → 409 inline_none; an empty or 501-character query, a chat name with a control → 400; no contact → 404; nothing sent',
    JSON.stringify(bad.map(([s, x]) => `${s} ${(x.error as { check: string }).check}`)) === '["409 inline_not_own","409 inline_none","400 body","400 body","400 body","404 not_contact"]' && sent.length === n0, JSON.stringify(bad));
}

// ── replies to a photo, a voice message or a file (carrier.mjs "Replies"): quoted by its label and sha256, which both sides
// hold alike (a file received has another text: where it was saved), so an older photo is found, not the latest; GET
// /api/messages says what it was (re.media); POST /api/send re: a photo's n labels it so.
{
  type Re = { n: number | null; dir: string; text: string | null; media?: { kind: string; name: string } };
  type Page = { dispatch(m: string, u: URL, b?: unknown): Promise<[number, { messages?: { n: number; re?: Re }[]; label?: string; error?: { check: string } }]> };
  const { createHash } = await import('node:crypto');
  const { contactModule } = await import('./sigelo-agent-contact.ts');
  const P = await contactModule<{ makePage(o: object): Page }>('page');
  const A = 'did:sigelo:zAna', sent: unknown[] = [];
  const person = (d: string, name: string) => ({ did: d, name, chain: [d], revoked: false, pair: null });
  const real: Record<string, unknown> = { setTopics() {}, setTopicFiled() {}, contacts: () => ({ contacts: [person(A, 'ana')], invites: [] }), platform: { files: { read: (f: string) => (f === 'groups.json' ? '{}' : null) } }, relay: 'relay.test',
    sendAll: async (_to: string, texts: string[], o: { label: string }) => { sent.push([texts, o.label]); return [{ id: 'x1', status: 'sent' }]; } };
  const carrier = new Proxy(real, { get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : () => {}) });
  const h16 = (x: string) => createHash('sha256').update(x).digest('hex').slice(0, 16), sha = (c: string) => c.repeat(64);
  const ph = (c: string, name: string) => ({ type: 'image/jpeg', data: '/9j/', w: 4, h: 3, sha256: sha(c), size: 2000, name });
  const lines = [{ n: 1, at: 10, kind: 'in', did: A, text: 'Photo', label: 'sigelo-photo/0', photo: ph('a', 'IMG_1.jpg') },
    { n: 2, at: 11, kind: 'in', did: A, text: 'Photo', label: 'sigelo-photo/0', photo: ph('b', 'IMG_2.jpg') },
    { n: 3, at: 12, kind: 'in', did: A, text: 'file plan.pdf (12 bytes), saved at /x/plan.pdf', label: 'sigelo-file/0', file: { name: 'plan.pdf', size: 12, sha256: sha('f'), via: 'relay', transfer: null }, saved: '/x/plan.pdf' },
    { n: 4, at: 13, kind: 'out', did: A, text: 'the first one', label: `re/${h16(`sigelo-photo/0 ${sha('a')}`)}/r`, status: 'sent' },
    { n: 5, at: 14, kind: 'out', did: A, text: 'got it', label: `re/${h16(`sigelo-file/0 ${sha('f')}`)}/r`, status: 'sent' }];
  const page = P.makePage({ makeCarrier: () => carrier, link: {}, linksFile: 'links.json', groups: null, groupsFile: 'groups.json', enrolFile: null, codeKind: () => 'invite', unlogged: /^$/,
    store: { readHistory: () => lines.map((l) => JSON.stringify(l) + '\n').join(''), append() {}, clearHistory() {}, readData: () => null, writeData() {} },
    hooks: { me: () => ({ did: 'did:sigelo:zMe', original: 'did:sigelo:zMe', chain: ['did:sigelo:zMe'] }), defer() {}, every() {} } });
  const [, got] = await page.dispatch('GET', new URL(`http://127.0.0.1/api/messages?contact=${encodeURIComponent(A)}`));
  const re4 = got.messages?.find((m) => m.n === 4)?.re, re5 = got.messages?.find((m) => m.n === 5)?.re;
  ok('replies to media: an older photo found by its sha256 (not the latest), a file received by its sha256; re.media says which',
    re4?.n === 1 && re4.media?.kind === 'photo' && re4.media.name === 'IMG_1.jpg' && re5?.n === 3 && re5.media?.kind === 'file' && re5.media.name === 'plan.pdf', JSON.stringify([re4, re5]));
  const [st, out] = await page.dispatch('POST', new URL('http://127.0.0.1/api/send'), { to: A, text: 'nice', re: 2 });
  ok('replies to media: POST /api/send re: a photo\'s n → its label quotes the photo by label and sha256', st === 200 && out.label === `re/${h16(`sigelo-photo/0 ${sha('b')}`)}/r`, JSON.stringify([st, out, sent]));
}

// ── browse (UI-API.md "Browse"): GET /api/browse over a seeded history: a contact's media (a photo, a picture file), files,
// voice and links (http and https only, trailing punctuation off, a signed message by its text), newest first; the counts;
// a page and Load older (before); the index kept up to date as a record comes and dropped with the history; a group's from
// its history; the refusals; and no call of the carrier (nothing fetched, nothing sent).
{
  type Item = { n?: number; mid?: string; dir: string; at: number; url?: string; host?: string; photo?: { sha256: string }; file?: { name: string }; voice?: { sha256: string; duration_s?: number }; text?: string };
  type Ans = { chat: string; kind: string; counts: Record<string, number>; items: Item[]; older: number | null; skip?: string[]; error?: { check: string } };
  type Page = { dispatch(m: string, u: URL, b?: unknown): Promise<[number, Ans]>; record(r: object): unknown };
  const { contactModule } = await import('./sigelo-agent-contact.ts');
  const P = await contactModule<{ makePage(o: object): Page; linksIn(t: string): { url: string; host: string }[] }>('page');
  const A = 'did:sigelo:zAna', B = 'did:sigelo:zBo', GID = 'c'.repeat(32), called: string[] = [];
  const person = (d: string, name: string) => ({ did: d, name, chain: [d], revoked: false, pair: null });
  const real: Record<string, unknown> = { setTopics() {}, setTopicFiled() {}, contacts: () => ({ contacts: [person(A, 'ana'), person(B, 'bo')], invites: [] }), platform: { files: { read: (f: string) => (f === 'groups.json' ? '{}' : null) } }, relay: 'relay.test' };
  const carrier = new Proxy(real, { get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : () => { called.push(k); }) });
  const sha = (c: string) => c.repeat(64), ph = { type: 'image/jpeg', data: '/9j/', w: 4, h: 3, sha256: sha('a'), size: 2000, name: 'p.jpg' }, vo = { name: 'v.webm', type: 'audio/webm', size: 900, sha256: sha('c'), duration_s: 7 };
  const G = { list: () => [{ gid: GID, name: 'Trip', status: 'member' }],
    history: () => [{ mid: 'm1', from: B, name: 'bo', photo: { ...ph, sha256: sha('d') }, content: 'Photo', received: 30 }, { mid: 'm2', from: B, name: 'bo', voice: vo, content: 'Voice message', received: 40 },
      { mid: 'm3', mine: true, content: 'map at https://maps.example/x', received: 50 }] };
  const st = 'Read https://signed.example/doc\n-- Signed with sigelo by able baker charlie delta. Check it in the sigelo app.\nsigelo-statement/0 aHR0cHM6Ly9oaWRkZW4uZXhhbXBsZQ';
  const lines = [{ n: 1, at: 10, kind: 'in', did: A, text: 'see https://example.org/a, and http://x.test/b?c=1.' }, { n: 2, at: 20, kind: 'out', did: A, text: 'Photo', label: 'sigelo-photo/0', photo: ph },
    { n: 3, at: 30, kind: 'in', did: A, text: 'file report.pdf', label: 'sigelo-file/0', file: { name: 'report.pdf', size: 1200, sha256: sha('b'), via: 'relay', transfer: null }, saved: '/tmp/report.pdf' },
    { n: 4, at: 40, kind: 'in', did: A, text: 'file cat.JPG', file: { name: 'cat.JPG', size: 3000, sha256: sha('e'), via: 'relay', transfer: null } },
    { n: 5, at: 50, kind: 'in', did: A, text: 'Voice message', label: 'sigelo-voice/0', voice: vo }, { n: 6, at: 60, kind: 'in', did: A, text: st, label: 'sigelo-statement/0' },
    { n: 7, at: 70, kind: 'in', did: A, text: 'ftp://no.example and https://example.org/a' }, { n: 8, at: 80, kind: 'in', did: B, text: 'https://other.example' },
    { n: 9, at: 90, kind: 'event', type: 'paired', did: A, name: 'ana' }];
  const page = P.makePage({ makeCarrier: () => carrier, link: {}, linksFile: 'links.json', groups: G, groupsFile: 'groups.json', enrolFile: null, codeKind: () => 'invite', unlogged: /^$/,
    store: { readHistory: () => lines.map((l) => JSON.stringify(l) + '\n').join(''), append() {}, clearHistory() {}, readData: () => null, writeData() {} },
    hooks: { me: () => ({ did: 'did:sigelo:zMe', original: 'did:sigelo:zMe', chain: ['did:sigelo:zMe'] }), defer() {}, every() {} } });
  const look = async (qs: string) => { const [status, body] = await page.dispatch('GET', new URL(`http://127.0.0.1/api/browse?${qs}`)); return { status, ...body }; };
  const a = `contact=${encodeURIComponent(A)}`, links = await look(`${a}&tab=links`);
  ok('browse: a contact\'s counts by tab (a picture file is media; ftp left out; a call or an event in none)', links.status === 200 && links.kind === 'contact' && JSON.stringify(links.counts) === '{"media":2,"files":1,"voice":1,"links":4}', JSON.stringify(links.counts));
  ok('browse: links newest first, each with its host, trailing punctuation off; a signed message by its text, never its statement line',
    links.items.map((x) => `${x.n}:${x.host}:${x.url}`).join(' ') === '7:example.org:https://example.org/a 6:signed.example:https://signed.example/doc 1:x.test:http://x.test/b?c=1 1:example.org:https://example.org/a' && links.older === null,
    links.items.map((x) => `${x.n}:${x.url}`).join(' '));
  const media = await look(`${a}&tab=media`), files = await look(`${a}&tab=files`), voice = await look(`${a}&tab=voice`);
  ok('browse: media (the photo, the picture file), files, voice: each as GET /api/messages gives it', media.items.map((x) => x.n).join() === '4,2' && media.items[1]!.photo?.sha256 === sha('a') && media.items[0]!.file?.name === 'cat.JPG'
    && files.items.map((x) => x.file?.name).join() === 'report.pdf' && files.items[0]!.text === 'file report.pdf' && voice.items[0]!.voice?.duration_s === 7, JSON.stringify(files.items[0]));
  ok('browse: files say the photos\' and voice messages\' sha256 (their transfers are not files)', JSON.stringify(files.skip) === JSON.stringify([sha('a'), sha('c')]) && media.skip === undefined, JSON.stringify(files.skip));
  const p1 = await look(`${a}&tab=links&limit=3`), p2 = await look(`${a}&tab=links&limit=3&before=${p1.older}`);
  ok('browse: a page (limit), then Load older (before = older) to the oldest', p1.items.length === 3 && p1.older === 1 && p2.items.map((x) => x.url).join() === 'https://example.org/a' && p2.older === null, `${p1.older} ${p2.items.length}`);
  page.record({ kind: 'in', did: A, text: 'new one: https://new.example/x)' });
  page.record({ kind: 'in', did: B, text: 'not hers: https://b.example' });
  const after = await look(`${a}&tab=links`);
  ok('browse: the index kept up to date as a record comes (that chat\'s only)', after.counts.links === 5 && after.items[0]!.url === 'https://new.example/x', JSON.stringify(after.counts));
  const g = await look(`group=${GID}&tab=media`), gl = await look(`group=${GID}&tab=links`);
  ok('browse: a group\'s from its history (photo, voice, links; no pins in a group of contacts)', g.kind === 'group' && JSON.stringify(g.counts) === '{"media":1,"files":0,"voice":1,"links":1}' && g.items[0]!.mid === 'm1' && g.items[0]!.dir === 'in'
    && gl.items[0]!.host === 'maps.example' && gl.items[0]!.dir === 'out', JSON.stringify(g.counts));
  const bad = await look(`${a}&tab=gifs`), both = await look(`${a}&group=${GID}&tab=media`), none = await look('tab=media'), nog = await look(`group=${'b'.repeat(32)}&tab=media`), lim = await look(`${a}&tab=media&limit=61`), who = await look('contact=did:sigelo:zGone&tab=media');
  ok('browse: a wrong tab, both or neither chat, a limit over the page → 400; no such group → 404 group_unknown; a stranger → 404 not_contact',
    [bad, both, none, lim].every((x) => x.status === 400) && nog.status === 404 && nog.error?.check === 'group_unknown' && who.status === 404 && who.error?.check === 'not_contact');
  await page.dispatch('POST', new URL('http://127.0.0.1/api/history/clear'), { contact: A });
  const cleared = await look(`${a}&tab=links`);
  ok('browse: a chat cleared, its index with it', cleared.status === 200 && cleared.counts.links === 0 && cleared.items.length === 0, JSON.stringify(cleared.counts));
  ok('browse: nothing asked of the carrier (nothing fetched, nothing sent)', called.length === 0, called.join());
  ok('browse: linksIn as a unit (http and https, each once, a bracket and a full stop off)', JSON.stringify(P.linksIn('(https://a.example/p). http://a.example/p https://a.example/p javascript:x')) === '[{"url":"https://a.example/p","host":"a.example"},{"url":"http://a.example/p","host":"a.example"}]',
    JSON.stringify(P.linksIn('(https://a.example/p). http://a.example/p https://a.example/p')));
}

// ── the agent page's caps (UI-API.md "Agent settings", 2026-12-08): what the page keeps of a host's caps, a new host's and an older one's.
{
  type Caps = { fields: { key: string; value: string; run?: string; next?: string }[]; idle?: boolean; version?: string; session?: { info?: { key: string; value: string; items?: string[]; off: string }[] } } | null;
  const { contactModule } = await import('./sigelo-agent-contact.ts');
  const P = await contactModule<{ capsOf(c: unknown): Caps }>('page');
  const SESS = { folder: '/w', home: '/h', root: '/h', started: 1, resumed: true, login: { state: 'signed_in', here: true } };
  const row = (key: string, value: string, more: object = {}) => ({ key, label: key, value, off: 'Set in Claude Code on its computer', ...more });
  const fresh = P.capsOf({ fields: [{ key: 'model', value: '', options: [{ value: '', label: 'Default' }], run: 'claude-opus-5-5' }, { key: 'effort', value: '', options: [], off: 'x', run: 'high' }],
    idle: true, version: '0.1.25', session: { ...SESS, info: [row('version', '2.9.1'), row('tools', '2', { items: ['Bash', 'Read'] }), row('bad key', 'x'), row('mcp', '1', { items: [7] }), { key: 'id', value: 'abc' }] } });
  ok('agent page caps: a field\'s run kept; idle and version kept; session.info rows kept (a malformed row dropped: a bad key, an item not a string, no label or off)',
    fresh !== null && fresh.fields[0]?.run === 'claude-opus-5-5' && fresh.idle === true && fresh.version === '0.1.25' && fresh.session?.info?.map((r) => r.key).join() === 'version,tools' && fresh.session.info[1]?.items?.join() === 'Bash,Read', JSON.stringify(fresh));
  const lv = P.capsOf({ fields: [{ key: 'model', value: '', options: [], live: true }, { key: 'effort', value: '', options: [], off: 'w', live: false, why: 'w' }],
    session: { ...SESS, info: [row('tools', '2', { live: false, why: 'Set at start' }), row('permissionMode', 'Ask first', { live: true }), row('skills', '1', { live: 'no' }), row('mcp', '1', { why: 'x'.repeat(121) })] } }) as unknown as { fields: { live?: boolean; why?: string }[]; session: { info: { key: string; live?: boolean; why?: string }[] } } | null;
  ok('agent page caps (2026-12-13): a field\'s live and why kept, an info row\'s too; a row whose live is not a boolean or whose why is over 120 dropped',
    lv !== null && lv.fields[0]?.live === true && lv.fields[1]?.live === false && lv.fields[1]?.why === 'w' && lv.session.info.map((r) => `${r.key}:${r.live}:${r.why ?? ''}`).join() === 'tools:false:Set at start,permissionMode:true:'
      && P.capsOf({ fields: [{ key: 'model', value: '', options: [], live: 1 }] }) === null, JSON.stringify(lv));
  ok('agent page caps: a run over 200 characters → the caps refused (as any field over its size)', P.capsOf({ fields: [{ key: 'effort', value: '', options: [], run: 'y'.repeat(201) }] }) === null);
  const older = P.capsOf({ fields: [{ key: 'model', value: '', options: [{ value: '', label: 'Default' }] }], note: 'n', session: SESS });
  ok('agent page caps: an older host\'s (no run, idle, version or info) kept as before; a version that is not one dropped', older !== null && older.fields[0]?.run === undefined && older.idle === undefined && older.version === undefined
    && older.session !== undefined && older.session.info === undefined && P.capsOf({ fields: [], version: 'x y' })?.version === undefined, JSON.stringify(older));
}

// ── Block (UI-API.md, POST /api/block): the carrier's mark set and read back; a blocked contact's state says blocked: true;
// a message, a file or a call to them refused 409 blocked, nothing sent; Unblock lets them through again.
{
  type Ans = { error?: { check: string; message: string }; blocked?: boolean; groups?: { contacts: { did: string; blocked: boolean }[] } };
  type Page = { dispatch(m: string, u: URL, b?: unknown): Promise<[number, Ans]> };
  const { contactModule } = await import('./sigelo-agent-contact.ts');
  const P = await contactModule<{ makePage(o: object): Page }>('page');
  const PAL = 'did:sigelo:zPal', SAM = 'did:sigelo:zSam', sent: { to: string }[] = [], blocked = new Set<string>([PAL]);
  const person = (d: string, name: string) => ({ did: d, name, chain: [d], revoked: false, pair: null, tier: 'friend', kind_peer: null, online: true, blocked: blocked.has(d) });
  const real: Record<string, unknown> = { setTopics() {}, setTopicFiled() {}, contacts: () => ({ contacts: [person(PAL, 'pal'), person(SAM, 'sam')], invites: [], answers: [], failed: [] }), platform: { files: { read: () => null } }, relay: 'relay.test',
    setBlocked: (d: string, on: boolean) => { if (on) blocked.add(d); else blocked.delete(d); return { did: d, name: d === PAL ? 'pal' : 'sam', blocked: on }; },
    send: async (to: string) => { sent.push({ to }); return { status: 'sent', id: 'm1' }; }, sendAll: async (to: string, xs: unknown[]) => xs.map(() => { sent.push({ to }); return { status: 'sent', id: 'm1' }; }),
    inbox: async () => ({ messages: [], events: [], dropped: {} }) };
  const carrier = new Proxy(real, { get: (t, k) => (typeof k !== 'string' ? undefined : k in t ? t[k] : () => {}) });
  const page = P.makePage({ makeCarrier: () => carrier, link: {}, linksFile: 'links.json', groups: null, groupsFile: 'groups.json', enrolFile: null, codeKind: () => 'invite', unlogged: /^$/,
    store: { readHistory: () => '', append() {}, clearHistory() {}, readData: () => null, writeData() {} },
    hooks: { me: () => ({ did: 'did:sigelo:zMe', original: 'did:sigelo:zMe', chain: ['did:sigelo:zMe'] }), defer() {}, every() {} } });
  const post = (path: string, b: unknown) => page.dispatch('POST', new URL(`http://127.0.0.1${path}`), b);
  const stateOf = async (d: string) => (await page.dispatch('GET', new URL('http://127.0.0.1/api/state')))[1].groups?.contacts.find((c) => c.did === d);
  ok('block: state says blocked: true for a blocked contact, false for another', (await stateOf(PAL))?.blocked === true && (await stateOf(SAM))?.blocked === false);
  const [s1, a1] = await post('/api/send', { to: PAL, text: 'hi' }), [s2, a2] = await post('/api/calls/start', { to: PAL, sdp: 'v=0' });
  ok('block: a message to them → 409 blocked, "You blocked pal. Unblock to write."; a call → 409 blocked; nothing sent',
    s1 === 409 && a1.error?.check === 'blocked' && a1.error.message === 'You blocked pal. Unblock to write.' && s2 === 409 && a2.error?.check === 'blocked' && sent.length === 0, JSON.stringify([a1, a2]));
  ok('block: a message to someone else goes', (await post('/api/send', { to: SAM, text: 'hi' }))[0] === 200 && sent.length === 1);
  const [s3, a3] = await post('/api/block', { contact: PAL, on: false });
  ok('unblock: POST /api/block {on: false} → the carrier\'s mark gone; state says blocked: false; a message goes again',
    s3 === 200 && a3.blocked === false && !blocked.has(PAL) && (await stateOf(PAL))?.blocked === false && (await post('/api/send', { to: PAL, text: 'back' }))[0] === 200 && sent.length === 2, JSON.stringify(a3));
  const [s4] = await post('/api/block', { contact: SAM, on: true }), bad = [await post('/api/block', { contact: SAM, on: 'yes' }), await post('/api/block', { contact: 'did:sigelo:zNobody', on: true })];
  ok('block: POST /api/block {on: true} sets it; on not a boolean → 400 body; not a contact → 404', s4 === 200 && blocked.has(SAM) && bad.map(([s]) => s).join() === '400,404', JSON.stringify(bad));
}

// ── home groups in the page (design/groups-build.md step 6): test-ui-home.ts, four pages on the in-process relay.
await (await import('./test-ui-home.ts')).homeGroupsUi();
// ── step 7 (design/groups-build.md): reactions, edit, delete, pins, polls, files in the log, the picture, channel mode.
await (await import('./test-ui-home-features.ts')).homeFeaturesUi();

done(import.meta.filename);
