<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Market: sell and buy from your own device

```sh
sigelo-agent market setup --name "Roastery" --country DE --currency EUR [--vat DE123…] [--hours 8-20] [--lang de]
sigelo-agent market offer add --cat 50201706 --title "Coffee, 1 kg" --price 18.90 [--vat-rate 7] \
  [--cover c.jpg] [--gallery a.jpg b.jpg] [--text-file t.md] [--settle prepay,on_delivery] [--i18n-file i.json] [--digital guide.pdf]
sigelo-agent market want add --cat 31162000 --title "Nails, 50 mm" --max 25 --unit kg --qty 20
sigelo-agent market list | remove <id> | publish [--yes] | unpublish
sigelo-agent market search "coffee" [--cat <code>] [--want] [--json]
sigelo-agent market request <k/…|did> <entry> [--gross 18.00]
sigelo-agent market requests [--sent] | requests accept|decline|block <id>
sigelo-agent market taxonomy "coffee"
```

**Catalog.** `<identity>.catalog.json`, served by your device and stored by nobody else; signed at every change. Prices
are gross, tax included. Text ≤ 2,000 characters, shown as text; cover ≤ 24 KB inline; gallery ≤ 8 pictures ≤ 512 KB;
one clip ≤ 2 MB; 16 MB a catalog. `--lang` and per-entry `i18n` add up to 5 languages; search reads them all.

**VAT.** Without `--vat-rate`, an offer takes your country's standard rate (apps/contact/vat.mjs, each rate's source
and date there; none known, e.g. US: 0, said). One decimal at most: Finland 25.5, Switzerland 8.1; stored as `"25.5"`.

**Digital goods.** `--digital <file>`: any type, ≤ 64 MB a catalog, apart from the 16 MB. The catalog names its hash,
size, type and name; buyers see "Digital file · 3.2 MB"; the ask never serves the file. Send it in the chat once paid;
delivery on payment comes later (M4). A file no entry names goes a day after its upload.

**Categories.** UNSPSC codes, 8 digits (`--cat`): segment, family, class, commodity. Codes from UNSPSC; labels ours.
No UNSPSC titles ship: their redistribution terms could not be confirmed. The app carries our own short labels and
search words for the 57 segments and for about 650 families and classes of everyday goods and services. `market
taxonomy "nails"` gives up to 8 codes, the most specific first (class, then family, then segment), each with its
`level`; a family or segment drops out where a class under it matched as well. Pick a commodity or class.

**Publish.** Small rows at your relay, never the text: per entry its code, its class and its family (a commodity 3
rows, a class 2, a family 1; never the segment), shared between entries alike, so a word search that names the class
or family finds it. Found only while `sigelo-agent watch` or the page runs on this identity, inside `--hours` (UTC). Rows
renew daily there. 20 rows free, 200 Pro. The first publish shows the notice: you answer for what you list.

**Search.** Words → up to 8 codes offline (a segment also asks for its families), then each seller online is asked
once for its catalog, sealed to a fresh key, checked against its signature, searched here. Sellers learn that your
identity looked.

**Contact request.** Sends your own one-time code, sealed to the seller. Accept pairs you at tier friend, whenever the
seller answers within 7 days, and their first message names the entry. Decline is silent after the first minute; Block
drops your asks there. Beside a watcher these verbs run through it; beside the page, use the page.

**In the app.** Settings → Market turns on a Market tab: My listings, New listing, Search, Requests. The switch is
synced: on or off on every device of yours; a standby's tab says to sell on the main device.

Card, coin and bank details are kept for invoices, not used yet. Routes: UI-API.md "Market".
