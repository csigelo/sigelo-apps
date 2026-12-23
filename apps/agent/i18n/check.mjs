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
//   node apps/agent/i18n/check.mjs --lengths [n]   the n (20) strings of each language longest against their English
// A language file is held to glossary.json too (its words that stay English, its quotation marks, "IA"), whose
// renderings marked `site` the relay site's translations use (relay/site/i18n/), and its quotes the site's GLOSSARY.
// A draft (not in LANGS) may lack keys and be stale: notes, never a refusal. A shipped one is complete, current, has
// no review flags left (review/<tag>.json) and is reviewed.
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const HERE = dirname(fileURLToPath(import.meta.url)), AGENT = join(HERE, '..'), REPO = join(AGENT, '..', '..');
export const SOURCES = [join(AGENT, 'ui.js'), join(REPO, 'apps', 'web', 'welcome.mjs'), join(AGENT, 'ui-photo.mjs'), join(REPO, 'apps', 'web', 'receiver.mjs')];
// The cap per language file, raw and gzipped: the English keys are half of it (3,098 keys, 82 KB, against the 1,350 the
// design counted), so a translation is about 2.4 times the keys' size.
export const CAP = 352 * 1024, CAP_GZ = 108 * 1024;   // caps raised 320/96 → 352/108 KB: German crossed 320 KB with the lock, sending, tasks, pins and market screens (4,091 keys); only English ships
const FIXTURE = 'test', CATALOGUE = 'en';
const SITE = join(REPO, 'relay', 'site');
/** A translation longer than this many times its English is a length risk: for the reviewer. */
export const RISK = 2.5;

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
const formsOf = (v) => (typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v) : []);
/** A translation's length against its English key: its longest form over the key. */
export const ratioOf = (k, v) => Math.max(0, ...formsOf(v).map((x) => String(x).length)) / Math.max(1, k.length);
// (and at least 6 characters more: "OK" → "Aceptar" fits where "OK" does)
export const risky = (k, v) => formsOf(v).some((x) => String(x).length > RISK * k.length && String(x).length - k.length >= 6);
/** The n strings of a language longest against their English: [[key, value, ratio]]. */
export const longest = (strings, keys, n = 20) => Object.entries(strings).filter(([k]) => keys.has(k)).map(([k, v]) => [k, v, ratioOf(k, v)]).sort((a, b) => b[2] - a[2] || b[0].length - a[0].length).slice(0, n);
const edge = (x) => [/^\s/.test(x), /\s$/.test(x)].join();
const words = (s) => String(s).toLowerCase();

/** glossary.json against the relay site: its quotes and "IA" as relay/site/build.mjs GLOSSARY has them, each term marked
 *  `site` found in the site's translation of that language. Without the site (a checkout without relay/): nothing to compare. → [why] */
export function glossaryRefusals(g, site = SITE) {
  const why = [], build = existsSync(join(site, 'build.mjs')) ? readFileSync(join(site, 'build.mjs'), 'utf8') : null;
  for (const [tag, L] of Object.entries(g.langs ?? {})) {
    if (!Array.isArray(L.quotes) || L.quotes.length !== 2 || typeof L.address !== 'string') why.push(`glossary.json: ${tag}: quotes [open, close] and address`);
    if (build) {
      const m = new RegExp(`(?<![\\w-])'?${tag}'?: (\\[\\.\\.\\.IA, \\.\\.\\.)?quotes\\('([^']*)', '([^']*)'\\)`).exec(build);
      if (!m) why.push(`glossary.json: ${tag}: relay/site/build.mjs GLOSSARY has no quotes for it`);
      else {
        if (JSON.stringify([m[2], m[3]]) !== JSON.stringify(L.quotes)) why.push(`glossary.json: ${tag}: quotes ${L.quotes.join('…')}, the site's ${m[2]}…${m[3]}`);
        if (Boolean(m[1]) !== (L.ai === 'IA')) why.push(`glossary.json: ${tag}: ai ${L.ai}, the site's ${m[1] ? 'IA' : 'not IA'}`);
      }
    }
    const dir = join(site, 'i18n', tag);
    if (!existsSync(dir)) continue;
    const text = words(readdirSync(dir).map((f) => readFileSync(join(dir, f), 'utf8')).join('\n'));
    for (const term of g.terms ?? []) {
      if (!term.site) continue;
      // its forms ("signieren, signiert, Signatur"), any of them, without a note in brackets or an article
      const forms = String(term[tag] ?? '').replace(/\(.*?\)/g, '').split(',').map((x) => x.trim().replace(/^(der|die|das|el|la|los|las) /i, '')).filter(Boolean);
      if (!forms.length) why.push(`glossary.json: ${JSON.stringify(term.en)} has no ${tag}`);
      else if (!forms.some((x) => text.includes(words(x)))) why.push(`glossary.json: ${JSON.stringify(term.en)}: ${tag} ${JSON.stringify(term[tag])} is marked site, and relay/site/i18n/${tag}/ uses none of it`);
    }
  }
  return why;
}
/** A translation against the glossary: each word that stays English kept, the language's quotation marks, its word
 *  for AI. → [why] */
export function termRefusals(g, tag, k, v) {
  const L = g.langs?.[tag];
  if (!L) return [];
  const why = [];
  for (const x of formsOf(v)) {
    for (const w of g.keep ?? []) if (new RegExp(`(?<![\\w-])${w}(?![\\w-])`).test(k) && !words(x).includes(words(w))) why.push(`${JSON.stringify(k)}: ${w} stays as it is (glossary.json keep)`);
    if (/"[^"\n]+"/.test(x)) why.push(`${JSON.stringify(k)}: straight quotes; ${tag} writes ${L.quotes.join('…')}`);
    if (L.ai && L.ai !== 'AI' && /\bAI\b/.test(x)) why.push(`${JSON.stringify(k)}: AI; ${tag} writes ${L.ai}`);
  }
  return [...new Set(why)];
}

/** Every check over the sources and the files in dir. → { fails, notes, keys, files } */
export function check({ dir = HERE, sources = SOURCES, site = SITE } = {}) {
  const fails = [], notes = [], keys = new Map();
  let dynamic = 0;
  for (const f of sources) {
    const r = keysOf(readFileSync(f, 'utf8'), f.split('/').at(-1));
    for (const [k, v] of r.keys) if (keys.get(k) !== 'plural') keys.set(k, v);
    fails.push(...r.refused); dynamic += r.dynamic;
  }
  const source = sourceOf(keys), shipped = shippedOf(readFileSync(sources[0], 'utf8'));
  const files = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'glossary.json').sort();
  let glossary = { langs: {}, terms: [], keep: [] };
  if (existsSync(join(dir, 'glossary.json'))) { try { glossary = JSON.parse(readFileSync(join(dir, 'glossary.json'), 'utf8')); fails.push(...glossaryRefusals(glossary, site)); } catch (e) { fails.push(`glossary.json: not JSON (${e.message})`); } }
  const lengthsOf = {}, missingOf = {};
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
    missingOf[tag] = missing;
    const live = tag !== CATALOGUE && shipped.some(([x]) => x === tag);
    if (tag === CATALOGUE || tag === FIXTURE || live) { if (missing.length) fails.push(`${at}: ${missing.length} keys missing (${missing.slice(0, 3).map((k) => JSON.stringify(k)).join(', ')}${missing.length > 3 ? ', …' : ''})${tag === CATALOGUE || tag === FIXTURE ? ': node apps/agent/i18n/check.mjs --write' : ''}`); }
    else if (missing.length) notes.push(`${at}: ${missing.length} keys not translated yet (shown in English)`);
    if (orphan.length) (tag === CATALOGUE || tag === FIXTURE ? fails : notes).push(`${at}: ${orphan.length} keys the app no longer uses (${orphan.slice(0, 3).map((k) => JSON.stringify(k)).join(', ')}${orphan.length > 3 ? ', …' : ''})`);
    if (j.source !== source) (tag === CATALOGUE || tag === FIXTURE || live ? fails : notes).push(`${at}: stale: its source is not the key list's hash now (${source.slice(0, 12)}…)${missing.length ? `; ${missing.length} keys to translate (check.mjs --stale)` : ': check.mjs --write'}`);
    if (live && j.reviewed !== true) fails.push(`${at}: in ui.js LANGS but not reviewed (README.md: a person who reads it checks every string on the device)`);
    if (typeof j.source !== 'string' || !/^[0-9a-f]{64}$/.test(j.source)) fails.push(`${at}: no source (the sha256 of the key list it translates, en.json's)`);
    const rf = join(dir, 'review', `${tag}.json`);
    if (existsSync(rf)) {
      let r = null;
      try { r = JSON.parse(readFileSync(rf, 'utf8')); } catch (e) { fails.push(`i18n/review/${tag}.json: not JSON (${e.message})`); }
      const flags = Array.isArray(r?.flags) ? r.flags : [];
      if (r && !Array.isArray(r.flags)) fails.push(`i18n/review/${tag}.json: flags is a list`);
      if (live && flags.length) fails.push(`${at}: in ui.js LANGS with ${flags.length} review flags left (i18n/review/${tag}.json)`);
      const gone = flags.filter((x) => !keys.has(x?.key));
      if (gone.length) notes.push(`i18n/review/${tag}.json: ${gone.length} flags on keys the app no longer uses`);
      if (!live && flags.length) notes.push(`${at}: a draft: ${flags.length} strings for the reviewer (i18n/review/${tag}.json)`);
    }
    const cats = pluralCats(tag === FIXTURE ? 'en' : tag);
    for (const [k, v] of Object.entries(s)) {
      if (!keys.has(k)) continue;
      const kind = keys.get(k), forms = typeof v === 'string' ? [v] : v && typeof v === 'object' ? Object.values(v) : null;
      if (!forms || forms.some((x) => typeof x !== 'string')) { fails.push(`${at}: ${JSON.stringify(k)}: a string, or an object of plural forms`); continue; }
      if (kind === 'plural' && typeof v === 'object') { const lack = cats.filter((c) => typeof v[c] !== 'string'); if (lack.length) fails.push(`${at}: ${JSON.stringify(k)}: plural forms missing: ${lack.join(', ')}`); }
      if (kind === 'text' && typeof v !== 'string') fails.push(`${at}: ${JSON.stringify(k)}: not a plural; one string`);
      const want = placeholders(k);
      for (const x of forms) { const got = placeholders(x); if (!same([...new Set(got)], [...new Set(want)]) && !(kind === 'plural' && same([...new Set(got)], [...new Set(want)].filter((p) => p !== 'n')))) fails.push(`${at}: ${JSON.stringify(k)}: its {names} are not the English's (${got.join(', ') || 'none'} for ${want.join(', ') || 'none'})`); }
      if (tag === CATALOGUE || tag === FIXTURE) continue;
      // a piece joined to others keeps its spaces at the ends (" (yours)")
      for (const x of forms) if (edge(x) !== edge(k)) { fails.push(`${at}: ${JSON.stringify(k)}: a space at its start or end where the English has none, or none where it has one`); break; }
      fails.push(...termRefusals(glossary, tag, k, v).map((w) => `${at}: ${w}`));
    }
    if (tag !== CATALOGUE && tag !== FIXTURE) {
      const over = Object.entries(s).filter(([k, v]) => keys.has(k) && risky(k, v));
      lengthsOf[tag] = longest(s, keys);
      if (over.length) notes.push(`${at}: ${over.length} strings over ${RISK} times their English: a length risk for the reviewer (check.mjs --lengths)`);
    }
  }
  return { fails, notes, keys, source, files, dynamic, shipped, lengths: lengthsOf, missing: missingOf };
}
/** en.json and test.json from the keys: the English list, and the fixture (every value in «», right to left). */
export function write({ dir = HERE, sources = SOURCES } = {}) {
  const { keys, source } = check({ dir, sources });
  const sorted = [...keys].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const en = { lang: CATALOGUE, name: 'English', dir: 'ltr', source, note: 'The English the app uses, key for key (ui.js and apps/web/welcome.mjs): what a translation starts from. Written by check.mjs --write; never fetched.', strings: Object.fromEntries(sorted.map(([k, v]) => [k, v === 'plural' ? { one: k, other: k } : k])) };
  const test = { lang: FIXTURE, name: '«Test»', dir: 'rtl', source, reviewed: false, note: 'The tests\' fixture: every string in «», right to left. In no Settings list and no app. Written by check.mjs --write.', strings: Object.fromEntries(sorted.map(([k, v]) => [k, v === 'plural' ? { one: bracket(k), other: bracket(k) } : bracket(k)])) };
  writeFileSync(join(dir, `${CATALOGUE}.json`), JSON.stringify(en, null, 1) + '\n');
  writeFileSync(join(dir, `${FIXTURE}.json`), JSON.stringify(test, null, 1) + '\n');
  // A language with every key translated: the keys the app no longer uses dropped, its source the key list's now
  // (nothing in it to translate again). One with keys missing stays stale: --stale lists them.
  for (const f of readdirSync(dir).filter((x) => x.endsWith('.json') && ![`${CATALOGUE}.json`, `${FIXTURE}.json`, 'glossary.json'].includes(x))) {
    let j;
    try { j = JSON.parse(readFileSync(join(dir, f), 'utf8')); } catch { continue; }
    if (!j?.strings || [...keys.keys()].some((k) => !Object.hasOwn(j.strings, k)) || (j.source === source && Object.keys(j.strings).every((k) => keys.has(k)))) continue;
    j.strings = Object.fromEntries(Object.entries(j.strings).filter(([k]) => keys.has(k)));
    j.source = source;
    writeFileSync(join(dir, f), JSON.stringify(j, null, 1) + '\n');
  }
  return keys.size;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--write')) console.log(`wrote i18n/en.json and i18n/test.json: ${write()} keys`);
  const r = check();
  if (process.argv.includes('--stale')) {
    for (const n of r.notes.filter((x) => x.includes('stale'))) console.log(n);
    // each draft's keys to translate, by the English (README.md: then source the hash above)
    for (const [tag, ks] of Object.entries(r.missing)) if (ks.length && tag !== CATALOGUE && tag !== FIXTURE) { console.log(`i18n/${tag}.json: ${ks.length} keys to translate, source then ${r.source}`); for (const k of ks) console.log(`  ${JSON.stringify(k)}`); }
    process.exit(0);
  }
  if (process.argv.includes('--lengths')) {
    const n = Number(process.argv[process.argv.indexOf('--lengths') + 1]) || 20;
    for (const tag of Object.keys(r.lengths)) {
      console.log(`i18n/${tag}.json: the ${n} longest against their English`);
      for (const [k, v, x] of longest(JSON.parse(readFileSync(join(HERE, `${tag}.json`), 'utf8')).strings, r.keys, n)) console.log(`  ${x.toFixed(2)}x  ${JSON.stringify(k)} → ${JSON.stringify(v)}`);
    }
    process.exit(0);
  }
  for (const n of r.notes) console.log(`note ${n}`);
  for (const f of r.fails) console.log(`FAIL ${f}`);
  if (r.fails.length) process.exit(1);
  console.log(`ALL PASS i18n (${r.keys.size} keys, ${[...r.keys.values()].filter((v) => v === 'plural').length} plural; ${r.dynamic} t(x) of a table's key; files: ${r.files.join(', ')}; shipped: ${r.shipped.map(([x]) => x).join(', ')})`);
}
