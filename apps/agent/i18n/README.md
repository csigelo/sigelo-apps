<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# The app's languages

`ui.js` and `apps/web/welcome.mjs` write every string as `t('English')`: the English is the key. A language is one
file here, `<tag>.json` (a lower-case BCP 47 tag). Design: design/localization.md.

```
node apps/agent/i18n/check.mjs           # every check below; ALL PASS or FAIL lines
node apps/agent/i18n/check.mjs --write   # en.json and test.json again, after a string changed
node apps/agent/i18n/check.mjs --stale   # the languages older than the English
```

## Files

- `en.json`: the English key list, what a translation starts from. Never fetched.
- `test.json`: the tests' fixture, every string in «», right to left. In no list and no app.
- `<tag>.json`: `{lang, name, dir, fallback?, source, reviewed, strings}`; `name` in its own words, `source` the key
  list's hash (`en.json`). A plural: an object by CLDR category, `{"one": "{n} Datei", "other": "{n} Dateien"}`.

## Add a language

1. Copy `en.json` to `<tag>.json`; set `lang`, `name`, `dir`; translate every value. Keep each `{name}` as it is.
   sigelo, relay, Pro, DID and Monero stay English.
2. A person who reads the language checks every string on the device: buttons a verb, labels a noun, errors what
   failed and what to do. Then `"reviewed": true`.
3. `check.mjs` passes; add `[tag, name, dir]` to `LANGS` in `ui.js`. The language then shows in Settings → Language
   and on the welcome.

## The check

Refused: a key missing, a `{name}` changed, a plural category missing, over 160 KB (48 KB gzipped), a language in
`LANGS` not reviewed, a `t()` whose English is built at run time. An older file's missing key shows in English.

## Writing strings

Whole sentences: `t('Pay {amount} from allowance', { amount })`, never pieces joined. Counts: `t.n(n, '1 file',
'{n} files')`. A table built at load marks its keys `t.k('…')` and calls `t()` where it draws them.
