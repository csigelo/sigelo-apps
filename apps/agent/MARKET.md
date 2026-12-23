<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Market: sell and buy from your own device

```sh
sigelo-agent market setup --name "Roastery" --country DE --currency EUR [--vat DE123…] [--hours 8-20] [--lang de]
sigelo-agent market offer add --cat 50201706 --title "Coffee, 1 kg" --price 18.90 [--vat-rate 7] \
  [--cover c.jpg] [--gallery a.jpg b.jpg] [--text-file t.md] [--settle prepay,on_delivery] [--i18n-file i.json] [--digital guide.pdf] [--vis contacts]
sigelo-agent market want add --cat 31162000 --title "Nails, 50 mm" --max 25 --unit kg --qty 20
sigelo-agent market list | remove <id> | publish [--yes] | unpublish
sigelo-agent market search "coffee" [--cat <code>] [--want] [--json]
sigelo-agent market request <k/…|did> <entry> [--gross 18.00]
sigelo-agent market requests [--sent] | requests accept|decline|block <id>
sigelo-agent market taxonomy "coffee"
sigelo-agent market pay --xmr-rate 150.00 [--stripe-whsec whsec_…] [--public-url https://…] [--escrow escrow.com:<key>] [--net-days 14]
sigelo-agent market order <seller> <entry> [--qty 2] [--settle prepay] | orders [--json]
sigelo-agent market invoice <order> [--dry-run] | invoice INV-000001 --xml | paid INV-000001 --method transfer --ref <ref>
sigelo-agent market ship <order> [--carrier DHL --tracking …] | agreement sign <order> | deliver <order> <file>
```

**Catalog.** `<identity>.catalog.json`, served by your device and stored by nobody else; signed at every change. Prices
are gross, tax included. Text ≤ 2,000 characters, shown as text; cover ≤ 24 KB inline; gallery ≤ 8 pictures ≤ 512 KB;
one clip ≤ 2 MB; 16 MB a catalog. `--lang` and per-entry `i18n` add up to 5 languages; search reads them all.

**VAT.** Without `--vat-rate`, an offer takes your country's standard rate (apps/contact/vat.mjs, each rate's source
and date there; none known, e.g. US: 0, said). One decimal at most: Finland 25.5, Switzerland 8.1; stored as `"25.5"`.

**Digital goods.** `--digital <file>`: any type, ≤ 64 MB a catalog, apart from the 16 MB. The catalog names its hash,
size, type and name; buyers see "Digital file · 3.2 MB"; the ask never serves the file. It goes to the buyer once paid (Orders). A file no entry names goes a day after its upload.

**Categories.** UNSPSC codes, 8 digits (`--cat`): segment, family, class, commodity. Codes from UNSPSC; labels ours.
No UNSPSC titles ship: their redistribution terms could not be confirmed. The app carries our own short labels and
search words for the 57 segments and about 650 families and classes of everyday goods and services. `market
taxonomy "nails"` gives up to 8 codes, the most specific first (class, family, segment), each with its
`level`; a family or segment drops out where a class under it matched too. Pick a commodity or class.

**Publish.** Small rows at your relay, never the text: per entry its code, its class and its family (a commodity 3
rows, a class 2, a family 1; never the segment), shared between entries alike, so a word search that names the class
or family finds it. Found only while `sigelo-agent watch` or the page runs on this identity, inside `--hours` (UTC). Rows
renew daily there. 20 rows free, 200 Pro. The first publish shows the notice: you answer for what you list.

**Who sees it.** Per listing: `public` (default: a listing exists to be found) has rows and answers anyone;
`contacts` has no row, answers paired contacts only, and stays after Unpublish; `private` never leaves the device. The
profile's Haves and Wants show the same; the profile itself starts at contacts.

**Search.** Words → up to 8 codes offline (a segment also asks for its families), then each seller online is asked
once for its catalog, sealed to a fresh key, checked against its signature, searched here. Sellers learn that your
identity looked.

**Contact request.** Sends your own one-time code, sealed to the seller. Accept pairs you at tier friend, whenever the
seller answers within 7 days, and their first message names the entry. Decline is silent after the first minute; Block
drops your asks there. Beside a watcher these verbs run through it; beside the page, use the page.

**Matches.** Once a day (UTC) while the app runs, your classes' live sellers and buyers, plus contacts already met, are
asked: 5 every 10 minutes, under the relay's 10, at most 200 a day. Kept: offers at or under a want's maximum, same
currency. Each asked learns your identity looked. Dismiss is for good; Talk sends the request.

**Hidden.** A card's or listing's ⋯: Never show this listing again (even edited), Hide this seller, or Not my criteria
(tightens the want behind it: price, category, words to skip: whole words, a trailing s optional). Undo: Settings →
Market → Hidden. Unlike Block, messages still come.

**Your devices.** The seat's market goes to your other devices as records (DEVICES.md): Your shop less its keys (with
the invoice address and contact), listings with their words to skip, Hidden, Dismiss. A device taking the seat takes
them; photos stay where added. Never the Stripe key, the contact-request key, requests, cards, blocks or the deals file.

**In the app.** Settings → Market turns on a Market tab: Matches today, My listings, New listing, Search, Requests. The switch is
synced: on or off on every device of yours; a standby's tab says to sell on the main device.

**Trust.** 0 to 100, computed by your device from signed objects it checks offline.
`A + C + P + D + F + T − M`: age as known (since you or a contact first saw them; a genesis date is self-asserted, so
never) 2 per 30 days, cap 20; catalog age 1 per 30 days, cap 10; counterparties with an agreement signed by both (goods: an
invoice) 1, 3 past 180 days, cap 25; done (accepted, or delivered and paid) 2, cap 20; feedback on a paid invoice 1, cap 10; feedback from your contacts or theirs 5,
cap 15; missed 10, 5 under escrow. Example: 20 + 3 + 6 + 6 + 2 + 5 − 5 = 37. Feedback (≤ 280 characters, once per paid
invoice) goes to the seller, who serves it with the catalog and may omit it, never alter it; your contacts are asked
directly, by a hash of the DID, once a day.

**Services.** `--unit hour|task`, `access specialist`: once paid, your agent (never listed) is
linked to the buyer (LINKS.md) for `link_days`, or per hour for each paid block's hours. At a block's end your watcher or app issues
the next invoice, same hours, until the deadline. Then its host holds messages: "the link ended". The link is the delivery:
a block the buyer's app saw linked is done at its end; not linked within 24 h of payment, missed.

Card, coin and bank details are kept for invoices, not used yet. Routes: UI-API.md "Market".

**Orders.** A buyer's order reaches the seller's watcher or app, which answers the invoice from its own catalog:
gross lines, the VAT inside them, the ways you set up (Monero to a fresh subaddress with a signed invoice, your Stripe
link with the invoice's nonce, a coin address, your IBAN). A file or a service gets an agreement both sign first.
An invoice whose Monero leg is not the address and amount its signed invoice names is refused.
Settlement: `prepay`, `on_delivery` (cash on delivery, paid when the carrier remits), `escrow` (Escrow.com: the
provider holds the money), `invoice_net` (delivered first, due in 7 to 60 days). Paid by proof (a Monero tx proof, a
Stripe session with the nonce: webhook, else its key polled every 30 s) or by your `paid`: the buyer gets your signed
receipt and a file goes at once (8 MiB in the chat, or sealed ahead and its key). Paid and nothing by the deadline: the
buyer's app signs a missed fact over that receipt. Unpaid 14 days past due on terms: that buyer pays first.

**Video sessions.** A session listing sells minutes within some days. Paid, its chat card gives the seller **Start
session** (rings the buyer), then **Call again** after a drop; the buyer may tap **Let <name> call you**.

**Add 15 min.** At zero, the seller's card offers **Add 15 min for <price>**: a new order of the same listing.

**Live streams.** A stream listing sells 2 to 6 seats: the seller taps **Go live**, each paid viewer **Watch**.

**Refunds.** A new payment, held by nobody. The buyer taps **Refund** on the paid invoice's card (a session's unused
minutes pro rata; to Monero or a bank account); the seller pays that invoice or taps **Mark refunded**. Until the seller answers, the buyer may **Withdraw** it. The seller's
**End and refund the unused time** ends a session and leaves the buyer that Refund.

**Paying without a wallet on this phone.** Pay on an invoice, in a chat or on a refund you owe opens **Pay with another Monero app**: a `monero:` link with the address, the XMR amount and the invoice number, plus Copy and a QR; then **I paid** with the transaction id (and its key or proof, if shown); the seller confirms it when they see it.

**Checking "I paid".** "I paid" is the buyer's word. With a wallet connection (`SIGELO_MARKET_WALLET_RPC`) the seller's watcher checks the transaction id, key or proof against its own wallet and counts the payment at 10 confirmations, timed by the wallet; without one nothing is checked, the card says so, and Mark paid is the seller's own word after looking in their wallet. A claim made before paying never moves the price window: the wallet's own time counts.

**Ask the difference.** A payment made after its price expired waits for you: **Mark paid**, or **Ask the difference**,
a new invoice for the rest in Monero. The buyer's card shows the difference beside the order's total, with Pay.

**Download again.** For 30 days after payment, on the buyer's order card: the seller's device sends the file again
while both are online.

**Accounting.** `GET /api/market/invoices?since=`, `/orders`, `/agreements`; each invoice as Peppol BIS 3.0 UBL
(`…/<id>.xml`, the buyer's Peppol ID from its order; German to German: your post code, city and a contact person with
phone and e-mail from Your shop, and by card complete once Stripe reports the card); webhooks for `invoice.issued|paid`, `agreement.signed`, `delivery.done|missed`. sigelo holds no money,
takes no fee. Stripe and the escrow service were not called from this tree: `SIGELO_MARKET_DRY_RUN=1` runs them
from stubs. Routes: UI-API.md "Market".
