#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The app's language files against the strings the app uses (README.md here; design/localization.md).
//   node apps/agent/i18n/check.mjs           → ALL PASS i18n (…) or FAIL lines, exit 1
//   node apps/agent/i18n/check.mjs --write   en.json (the English key list) and test.json (the fixture) written again
//   node apps/agent/i18n/check.mjs --stale   the languages whose `source` is not the key list's hash now
// The keys: every t('…'), t.k('…') and t.n(n, '…', '…') (its second English string the key) in ui.js and
// apps/web/welcome.mjs. Refused: a t() whose English is built at run time (a template with ${…}), a language
// file missing a key, changing a {name}, missing a plural category of its language, over the cap, or not
// reviewed while it is in ui.js LANGS. A file whose `source` is older is stale: its missing keys show in English.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url)), AGENT = join(HERE, '..'), REPO = join(AGENT, '..', '..');
export const SOURCES = [join(AGENT, 'ui.js'), join(REPO, 'apps', 'web', 'welcome.mjs')];
export const CAP = 160 * 1024, CAP_GZ = 48 * 1024;
const FIXTURE = 'test', CATALOGUE = 'en';

/** A JS string literal's value ('…', "…", or `…` with no ${}); undefined for anything else. */
export function literal(s) {
  s = s.trim();
  const q = s[0];
  if (!["'", '"', '`'].includes(q) || s.at(-1) !== q || s.length < 2) return undefined;
  let out = '';
  for (let i = 1; i < s.length - 1; i++) {
    const c = s[i];
    if (c === q) return undefined;
    if (q === '`' && c === '$' && s[i + 1] === '{') return undefined;
    if (c !== '\\') { out += c; continue; }
    const d = s[++i];
    const esc = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', v: '\v', 0: '\0' };
    if (d === 'u') { const m = /^\{([0-9a-fA-F]+)\}|^([0-9a-fA-F]{4})/.exec(s.slice(i + 1)); if (!m) return undefined; out += String.fromCodePoint(parseInt(m[1] ?? m[2], 16)); i += m[0].length; }
    else if (d === 'x') { out += String.fromCharCode(parseInt(s.slice(i + 1, i + 3), 16)); i += 2; }
    else if (d === '\n') { /* a line continuation */ }
    else out += esc[d] ?? d;
  }
  return out;
}
/** The arguments of the call whose '(' is at `open` in src, as source text (strings, templates, comments and brackets skipped over). */
export function args(src, open) {
  const out = [];
  let depth = 0, at = open + 1;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "'" || c === '"') { for (i++; i < src.length && src[i] !== c; i++) if (src[i] === '\\') i++; continue; }
    if (c === '`') { // a template: its ${…} parts nest
      let d = 0;
      for (i++; i < src.length; i++) { if (src[i] === '\\') { i++; continue; } if (d === 0 && src[i] === '`') break; if (src[i] === '$' && src[i + 1] === '{') { d++; i++; } else if (src[i] === '{' && d) d++; else if (src[i] === '}' && d) d--; }
      continue;
    }
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); continue; }
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i) + 1; continue; }
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) { depth--; if (depth === 0) { out.push(src.slice(at, i)); return out; } }
    else if (c === ',' && depth === 1) { out.push(src.slice(at, i)); at = i + 1; }
  }
  return out;
}
/** The keys a source uses → { keys: Map<key, 'text' | 'plural'>, refused: [why], dynamic: n }. */
export function keysOf(src, file = 'ui.js') {
  const keys = new Map(), refused = [];
  let dynamic = 0;
  const line = (i) => src.slice(0, i).split('\n').length;
  for (const m of src.matchAll(/(?<![\w$.])t(\.k|\.n|\.parts)?\(/g)) {
    // in a comment: not a use
    const ls = src.lastIndexOf('\n', m.index) + 1, before = src.slice(ls, m.index);
    if (/^\s*(\/\/|\*|\/\*)/.test(before) || before.includes('// ')) continue;
    const a = args(src, m.index + m[0].length - 1);
    if (m[1] === '.n') {
      const one = literal(a[1] ?? ''), other = literal(a[2] ?? '');
      if (one === undefined || other === undefined) { refused.push(`${file}:${line(m.index)}: t.n( needs two English strings (one, other)`); continue; }
      keys.set(other, 'plural');
    } else {
      const k = literal(a[0] ?? '');
      if (k === undefined) { if (/^\s*`/.test(a[0] ?? '')) refused.push(`${file}:${line(m.index)}: t(\`…\${…}…\`): the English built at run time; write t('… {name} …', { name })`); else dynamic++; continue; }
      if (!keys.has(k)) keys.set(k, 'text');
    }
  }
  return { keys, refused, dynamic };
}
export const placeholders = (s) => [...String(s).matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
export const sourceOf = (keys) => createHash('sha256').update(JSON.stringify([...keys.keys()].sort())).digest('hex');
/** ui.js's LANGS: [[tag, name, dir]]. */
export const shippedOf = (ui) => { const m = /const LANGS = (\[.*\]);/.exec(ui); return m ? JSON.parse(m[1].replace(/'/g, '"')) : []; };
const pluralCats = (tag) => { try { return new Intl.PluralRules(Intl.getCanonicalLocales(tag)[0]).resolvedOptions().pluralCategories; } catch { return ['one', 'other']; } };
/** The fixture's value of a key: the English in «», right to left; a plural's two forms likewise. */
const bracket = (s) => `«${s}»`;

/** Every check over the sources and the files in dir. → { fails, notes, keys, files } */
export function check({ dir = HERE, sources = SOURCES } = {}) {
  const fails = [], notes = [], keys = new Map();
  let dynamic = 0;
  for (const f of sources) {
    const r = keysOf(readFileSync(f, 'utf8'), f.split('/').at(-1));
    for (const [k, v] of r.keys) if (keys.get(k) !== 'plural') keys.set(k, v);
    fails.push(...r.refused); dynamic += r.dynamic;
  }
  const source = sourceOf(keys), shipped = shippedOf(readFileSync(sources[0], 'utf8'));
  const files = readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  for (const tag of shipped.map(([x]) => x).filter((x) => x !== CATALOGUE)) if (!files.includes(`${tag}.json`)) fails.push(`ui.js LANGS names ${tag}, and i18n/${tag}.json is not there`);
  for (const f of files) {
    const tag = f.slice(0, -5), raw = readFileSync(join(dir, f)), at = `i18n/${f}`;
    let j;
    try { j = JSON.parse(raw.toString('utf8')); } catch (e) { fails.push(`${at}: not JSON (${e.message})`); continue; }
    if (j.lang !== tag) fails.push(`${at}: lang is ${JSON.stringify(j.lang)}, not ${tag}`);
    if (!/^[a-z]{2,3}(-[a-z0-9]{2,8})*$|^test$/.test(tag)) fails.push(`${at}: the tag is not a BCP 47 tag in lower case`);
    if (typeof j.name !== 'string' || !j.name) fails.push(`${at}: no name (the language in its own words)`);
    if (!['ltr', 'rtl'].includes(j.dir)) fails.push(`${at}: dir is ltr or rtl`);
    if (tag !== CATALOGUE && tag !== FIXTURE && (raw.length > CAP || gzipSync(raw).length > CAP_GZ)) fails.push(`${at}: ${raw.length} bytes, ${gzipSync(raw).length} gzipped: over the cap (${CAP / 1024} KB, ${CAP_GZ / 1024} KB gzipped)`);
    const s = j.strings ?? {};
    const missing = [...keys.keys()].filter((k) => !Object.hasOwn(s, k)), orphan = Object.keys(s).filter((k) => !keys.has(k));
    const live = tag !== CATALOGUE && shipped.some(([x]) => x === tag);
    if (tag === CATALOGUE || tag === FIXTURE || live) { if (missing.length) fails.push(`${at}: ${missing.length} keys missing (${missing.slice(0, 3).map((k) => JSON.stringify(k)).join(', ')}${missing.length > 3 ? ', …' : ''})${tag === CATALOGUE || tag === FIXTURE ? ': node apps/agent/i18n/check.mjs --write' : ''}`); }
    else if (missing.length) notes.push(`${at}: ${missing.length} keys not translated yet (shown in English)`);
    if (orphan.length) (tag === CATALOGUE || tag === FIXTURE ? fails : notes).push(`${at}: ${orphan.length} keys the app no longer uses (${orphan.slice(0, 3).map((k) => JSON.stringify(k)).join(', ')}${orphan.length > 3 ? ', …' : ''})`);
    if (j.source !== source) (tag === CATALOGUE || tag === FIXTURE ? fails : notes).push(`${at}: stale: its source is not the key list's hash now (${source.slice(0, 12)}…)`);
    if (live && j.reviewed !== true) fails.push(`${at}: in ui.js LANGS but not reviewed (README.md: a person who reads it checks every string on the device)`);
    const cats = pluralCats(tag === FIXTURE ? 'en' : tag);
    for (const [k, v] of Object.entries(s)) {
      if (!keys.has(k)) continue;
      const kind = keys.get(k), forms = typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v) : null;
      if (!forms || forms.some((x) => typeof x !== 'string')) { fails.push(`${at}: ${JSON.stringify(k)}: a string, or an object of plural forms`); continue; }
      if (kind === 'plural' && typeof v === 'object') { const lack = cats.filter((c) => typeof v[c] !== 'string'); if (lack.length) fails.push(`${at}: ${JSON.stringify(k)}: plural forms missing: ${lack.join(', ')}`); }
      if (kind === 'text' && typeof v !== 'string') fails.push(`${at}: ${JSON.stringify(k)}: not a plural; one string`);
      const want = placeholders(k);
      for (const x of forms) { const got = placeholders(x); if (!same([...new Set(got)], [...new Set(want)]) && !(kind === 'plural' && same([...new Set(got)], [...new Set(want)].filter((p) => p !== 'n')))) fails.push(`${at}: ${JSON.stringify(k)}: its {names} are not the English's (${got.join(', ') || 'none'} for ${want.join(', ') || 'none'})`); }
      if (live) for (const x of forms) if (x.length > 2.5 * k.length + 12) notes.push(`${at}: ${JSON.stringify(k)}: over 2.5 times its English: for the reviewer`);
    }
  }
  return { fails, notes, keys, source, files, dynamic, shipped };
}
/** en.json and test.json from the keys: the English list, and the fixture (every value in «», right to left). */
export function write({ dir = HERE, sources = SOURCES } = {}) {
  const { keys, source } = check({ dir, sources });
  const sorted = [...keys].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const en = { lang: CATALOGUE, name: 'English', dir: 'ltr', source, note: 'The English the app uses, key for key (ui.js and apps/web/welcome.mjs): what a translation starts from. Written by check.mjs --write; never fetched.', strings: Object.fromEntries(sorted.map(([k, v]) => [k, v === 'plural' ? { one: k, other: k } : k])) };
  const test = { lang: FIXTURE, name: '«Test»', dir: 'rtl', source, reviewed: false, note: 'The tests\' fixture: every string in «», right to left. In no Settings list and no app. Written by check.mjs --write.', strings: Object.fromEntries(sorted.map(([k, v]) => [k, v === 'plural' ? { one: bracket(k), other: bracket(k) } : bracket(k)])) };
  writeFileSync(join(dir, `${CATALOGUE}.json`), JSON.stringify(en, null, 1) + '\n');
  writeFileSync(join(dir, `${FIXTURE}.json`), JSON.stringify(test, null, 1) + '\n');
  return keys.size;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--write')) console.log(`wrote i18n/en.json and i18n/test.json: ${write()} keys`);
  const r = check();
  if (process.argv.includes('--stale')) { for (const n of r.notes.filter((x) => x.includes('stale'))) console.log(n); }
  for (const n of r.notes) console.log(`note ${n}`);
  for (const f of r.fails) console.log(`FAIL ${f}`);
  if (r.fails.length) process.exit(1);
  console.log(`ALL PASS i18n (${r.keys.size} keys, ${[...r.keys.values()].filter((v) => v === 'plural').length} plural; ${r.dynamic} t(x) of a table's key; files: ${r.files.join(', ')}; shipped: ${r.shipped.map(([x]) => x).join(', ')})`);
}
