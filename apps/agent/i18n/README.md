<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# The app's languages

`ui.js` and `apps/web/welcome.mjs` write every string as `t('English')`, the key; whole sentences, `{name}` for values,
`t.n(n, '1 file', '{n} files')` for counts. Design: design/localization.md.

```
node apps/agent/i18n/check.mjs             # ALL PASS or FAIL lines
node apps/agent/i18n/check.mjs --write     # en.json, test.json again after a string changed
node apps/agent/i18n/check.mjs --stale     # each language's keys to translate
node apps/agent/i18n/check.mjs --lengths   # each language's 20 longest against the English
```

## Files

- `en.json`: the key list. `test.json`: the tests' fixture («», right to left), never shipped.
- `<tag>.json` (lower-case BCP 47): `{lang, name, dir, source, reviewed, strings}`; `source` en.json's hash; a plural
  an object by CLDR category.
- `glossary.json`: fixed terms, words kept English, quotes; checked against relay/site/i18n.
- `review/<tag>.json`: the strings a draft is unsure of: ambiguous English, over 2.5 times as long, a `{name}` filled
  with English, a piece joined to other text.

`de` and `es` are machine drafts: no Settings row; `?lang=de` opens one for that page load.

## Review and ship

1. Draft every key with the glossary; keep each `{name}` and the spaces at the ends.
2. A person who reads the language checks every string on the device (`?lang=<tag>`), flagged ones first:
   buttons a verb, labels a noun, errors what failed and what to do. Fix, delete the flag.
3. No flags left: `"reviewed": true`; add `[tag, name, dir]` to `LANGS` in `ui.js`: Settings, the welcome and the APK
   carry it.

A key added later shows in English and makes the file stale (a note); translate the keys `--stale` lists, then set
`source` to the hash it prints.

## Refused

A `{name}` changed, a plural form missing, a kept word dropped, straight quotes, over 352 KB (108 KB gzipped); in `LANGS`:
a key missing, stale, review flags left, not reviewed.
