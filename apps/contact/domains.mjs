// SPDX-License-Identifier: AGPL-3.0-only
// The web domains the apps name, one constant per purpose (design/domains.md §5). Data and two pure
// helpers, no network. sigelo.io is the protocol (spec, verifier, libraries, MCP, security); sigelo.ai
// is for people (join, pair, enrol, Pro, profiles, support, help) and runs the relay. Payloads stay
// domain-free: only links and share texts name a web host.
//
// Readers accept every host of a purpose's list, for good: a link written by an older app (sigelo.io)
// keeps working, and sigelo.io answers those paths with a 301 to sigelo.ai. Writers emit one host,
// WRITE_PEOPLE_HOST for the people purposes: sigelo.io until readers of both hosts have shipped one
// release, then sigelo.ai (slice D-D flips this one line).
//
// ui.js (a classic script, no imports) carries the same data as its DOMAINS block, written by
// `node apps/contact/gen-domains.mjs` (uiBlock); --check and apps/agent/test-ui.ts check the two agree.

export const PROTOCOL_HOST = 'sigelo.io', PEOPLE_HOST = 'sigelo.ai';
export const PROTOCOL = `https://${PROTOCOL_HOST}`, PEOPLE = `https://${PEOPLE_HOST}`;
/** The public relay (MQTT and its HTTP calls) and the push server: hosts, not pages. */
export const RELAY = 'relay.sigelo.ai', PUSH = 'push.sigelo.ai';
/** The host people links are written with today: sigelo.io; sigelo.ai from D-D. */
export const WRITE_PEOPLE_HOST = PROTOCOL_HOST;
/** The signed relay registry (relays.mjs): on sigelo.ai, with the relay. */
export const REGISTRY_URL = `${PEOPLE}/relays.json`;

// Each purpose: its page (a path, then what follows it: '#' takes a fragment) and whose it is.
export const PAGES = Object.freeze({
  join: { path: '/join', frag: true, side: 'people' },
  pair: { path: '/pair.html', side: 'people' },
  enrol: { path: '/enrol.html', side: 'people' },
  pro: { path: '/pro.html', side: 'people' },
  profile: { path: '/p', frag: true, side: 'people' },
  support: { path: '/contact.html', side: 'people' },
  help: { path: '/', side: 'people' },
  spec: { path: '/spec.html', side: 'protocol' },
  verify: { path: '/verify.html', side: 'protocol' },
  libraries: { path: '/adopt.html', side: 'protocol' },
  mcp: { path: '/mcp', side: 'protocol' },
  security: { path: '/security.html', side: 'protocol' },
});
/** The hosts a reader accepts, per side: the people pages on both, forever; the protocol on sigelo.io. */
export const HOSTS = Object.freeze({ people: Object.freeze([PEOPLE_HOST, PROTOCOL_HOST]), protocol: Object.freeze([PROTOCOL_HOST]) });
export const JOIN_HOSTS = HOSTS.people;
/** The host each purpose is written with. */
export const WRITE = Object.freeze(Object.fromEntries(Object.entries(PAGES).map(([k, p]) => [k, p.side === 'people' ? WRITE_PEOPLE_HOST : PROTOCOL_HOST])));

const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const hostsRe = (side) => `(?:${HOSTS[side].map(reEsc).join('|')})`;
/** A join link's start, any accepted host, the page bare or as .html or .md, then '#': a RegExp source
 *  without anchors (ui.js builds its readers from it). */
export const JOIN_PREFIX = `https://${hostsRe('people')}/join(?:\\.html|\\.md)?#`;
export const JOIN_LINK = new RegExp(`^${JOIN_PREFIX}`, 'i');

/** The link for a purpose: the writer's host, the page, then tail (a fragment's text for join and
 *  profile, without the '#'). linkFor('join', 'GRP-7Q4K-M2XD') → https://sigelo.io/join#GRP-7Q4K-M2XD. */
export function linkFor(purpose, tail = '') {
  const p = PAGES[purpose];
  if (!p) throw new Error(`domains: no purpose ${JSON.stringify(purpose)} (${Object.keys(PAGES).join(', ')})`);
  return `https://${WRITE[purpose]}${p.path}${p.frag ? '#' : ''}${tail}`;
}

/** A link back → { purpose, host, page, fragment } for a page of PAGES on a host its side accepts
 *  (https only, the page bare or as .html or .md, host in any case), or null. fragment: the text after
 *  '#', '' when none. A link with a query, a port, user info or another path is null. */
export function parseLink(url) {
  if (typeof url !== 'string') return null;
  const m = /^https:\/\/([A-Za-z0-9.-]+)(\/[^?#\s]*)(?:#(\S*))?$/.exec(url.trim());
  if (!m) return null;
  const host = m[1].toLowerCase(), path = m[2], fragment = m[3] ?? '';
  const bare = path === '/' ? '/' : path.replace(/\.(?:html|md)$/, '');
  for (const [purpose, p] of Object.entries(PAGES)) {
    if (!HOSTS[p.side].includes(host)) continue;
    const want = p.path === '/' ? '/' : p.path.replace(/\.html$/, '');
    if (bare === want && (p.path !== '/' || path === '/')) return { purpose, host, page: path, fragment };
  }
  return null;
}

/** ui.js's DOMAINS block, exactly as it stands there (two-space indent, between its marker lines). */
export function uiBlock() {
  const data = { PROTOCOL, PEOPLE, RELAY, PUSH, WRITE_PEOPLE_HOST, JOIN_HOSTS: [...JOIN_HOSTS], JOIN_PREFIX,
    PAGES: Object.fromEntries(Object.entries(PAGES).map(([k, p]) => [k, p.path + (p.frag ? '#' : '')])), WRITE: { ...WRITE } };
  return [
    '  // DOMAINS: generated from apps/contact/domains.mjs (node apps/contact/gen-domains.mjs); test-ui.ts compares. Edit the module.',
    `  const DOMAINS = Object.freeze(${JSON.stringify(data)});`,
    '  // end DOMAINS',
  ].join('\n');
}
export const UI_BLOCK_RE = /^ {2}\/\/ DOMAINS: generated[^\n]*\n[^\n]*\n {2}\/\/ end DOMAINS$/m;
