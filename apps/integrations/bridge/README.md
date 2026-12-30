<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# sigelo-bridge

Your hosted agent answers customers on Telegram, WhatsApp, by email and on Matrix. Self-hosted; Node ≥ 22.18, no dependencies.

```sh
sigelo-bridge telegram setup                    # a few questions → ~/.config/sigelo-bridge/telegram.json (0600)
sigelo-bridge telegram                          # runs: long polling, no inbound port
sigelo-bridge telegram setup --webhook https://bot.example.com/tg   # optional: a webhook instead
sigelo-bridge email setup && sigelo-bridge email                    # a mailbox: IMAP in, SMTP out
sigelo-bridge matrix setup && sigelo-bridge matrix                  # a bot user on your homeserver
```

## Telegram recipe

1. In Telegram, message [@BotFather](https://t.me/BotFather): `/newbot`, a name, a username. Copy the token.
2. On your machine: `sigelo-agent enrol --name bridge:telegram` (or Enrol in the app). Note the code.
3. On the machine beside your agent:
   ```sh
   sigelo-bridge telegram setup
   ```
   It asks: the token (checked with `getMe`), who may write (`*` or `tg:12345, …`), whether each
   reply waits for your Allow, the enrol code, the desk (your agent's name).
4. Pair the bridge with the desk, on your machine:
   ```sh
   sigelo-agent link bridge:telegram desk --purpose "telegram customers" --name-a bridge:telegram --operator
   ```
5. Run it: `sigelo-bridge telegram`. The desk runs `sigelo-agent host claude` (or `host acp`).

## What happens

A customer writes to your bot. The bridge sends the desk one `sigelo-channel/0` message, end to end:
`{channel, handle, id, display, text, files, approve?}`; photos and documents go first over the file
lane. The host gives it to your agent as **marked data** from `tg:<chat id>`: no key, no tier, no
rights, never a contact. The agent's final text is the reply: `{channel, handle, re, text, files}` back
to the bridge, then `sendMessage` as a reply to the customer's message. A line `attach: /absolute/path`
sends that file too, after your Allow (from the host's folder or `SIGELO_SEND_ROOT`). You read one line per answer (`to tg:12345 on telegram: …`).

**Privacy note**, shown at setup and once per channel on your phone:

> Messages on this channel are as private as Telegram: the bridge and that network read them in plaintext, not end to end to you.

## Config

`telegram.json`: `identity`, `desk`, `token_file` (0600), `allow` (`"*"` or handles),
`reply_approval` (`false`: replies go at once; `true`: each is an approval card, sent after Allow,
dropped after the host's `--approve-timeout`), `quota` (1000 messages a day), `brake` (10 a minute
per customer, then one line asking them to wait), `file_max` (8 MiB, the file lane's cap; lower
only). Webhook: `webhook: {url, listen, secret_file}` (default listen `127.0.0.1:8443`; put a TLS
reverse proxy on 443, 80, 88 or 8443 in front). State beside the identity, 0600, no keys: ids in and
out for 30 days, handle ↔ chat, the poll offset.

## Limits

- Text: 4,096 characters a message; longer answers are split. One message a second per chat, 20 a
  minute in a group (Telegram's limits); a 429 waits its `retry_after`.
- Files: photos and documents both ways up to 8 MiB. Larger: the customer gets "This file is larger
  than 8 MiB and was not passed on. Please send a smaller one or a link."
- Groups: privacy mode stays on, so the bot sees only commands and replies to it. Handle: `tg:-100…`.
- A repeated update id is ignored; a webhook without the right `X-Telegram-Bot-Api-Secret-Token` gets 401.

## What Telegram sees

Every message to the bot and every reply, in plaintext: bot chats are cloud chats, not end to end.
It learns when customers write. It never sees the desk or anything on sigelo; the relay carries
only ciphertext between bridge and desk.

## Threats

The bridge host reads every bridged conversation and holds the token. A stolen token is the
channel, not sigelo: revoke it at BotFather, run `setup` again. A stolen bridge key sends to the
desk only: revoke it as any worker ([ENROL.md](../../agent/ENROL.md)).

Tested with a fake Bot API (`npm test`), not yet against Telegram.

## WhatsApp

`sigelo-bridge whatsapp` speaks Meta's WhatsApp Cloud API, the official one only: unofficial clients get numbers banned [W10].
Meta posts to a webhook, so the bridge needs a public HTTPS URL with a CA certificate, not self-signed [W3].

### Recipe

1. At Meta: a business portfolio, an app with WhatsApp added, a number of its own [W11]. A number already in the
   WhatsApp app must be deleted there first; the business's everyday number would leave the phone. Use a second one.
   Until the business is verified (or has sent 2,000 template messages), it may start conversations with 250 customers
   a day; replies inside the window do not count [W2].
2. Business Settings → System users: a token with `whatsapp_business_messaging` [W12]. App settings → Basic: the app
   secret. WhatsApp → API Setup: the phone number id.
3. `sigelo-agent enrol --name bridge:whatsapp` on your machine (or Enrol in the app). Note the code.
4. Beside your agent:
   ```sh
   sigelo-bridge whatsapp setup
   ```
   It asks: the token and phone number id (checked with Meta), the app secret, a verify token (Enter: a random one,
   shown), the public webhook URL, who may write (`*` or `wa:+4915112345678, …`), whether each reply waits for your
   Allow, the enrol code, the desk.
5. Your reverse proxy sends the URL to `127.0.0.1:8444` (`webhook.listen`), body untouched (it is signed):
   ```nginx
   location = /whatsapp { proxy_pass http://127.0.0.1:8444; client_max_body_size 4m; }
   ```
   ```caddy
   shop.example.com {
     reverse_proxy /whatsapp 127.0.0.1:8444
   }
   ```
   No server? A tunnel of your choice (e.g. `cloudflared tunnel --url http://127.0.0.1:8444`) gives an HTTPS URL.
6. Run `sigelo-bridge whatsapp`. Then App Dashboard → WhatsApp → Configuration: the callback URL, the verify token,
   Verify and save; subscribe the `messages` field [W3][W13].
7. Pair it with the desk: `sigelo-agent link bridge:whatsapp desk --purpose "whatsapp customers" --name-a bridge:whatsapp --operator`.

### Wire

| WhatsApp | sigelo-channel/0 |
|---|---|
| `GET ?hub.mode=subscribe&hub.verify_token=…&hub.challenge=…` | 200 and the challenge; a wrong token 403 [W3] |
| `POST`, `X-Hub-Signature-256: sha256=<HMAC-SHA256(app secret, raw body)>` | checked; else 401, nothing done [W3] |
| `messages[].from` (`wa_id`), or `from_user_id` when the user hides the number | handle `wa:+<E.164>`, or `wa:<BSUID>` [W14] |
| `messages[].id` (wamid) | `id`; a repeat (Meta retries up to 7 days) ignored |
| `contacts[].profile.name` (`username`) | `display` |
| `text.body`; `image`/`document`/`video` caption; `location` as a line; button and list replies | `text` |
| `image`, `document`, `audio` (voice), `video`, `sticker`: `GET /<media id>` → `url` (5 minutes), then the URL with the token [W15] | `files`, over the file lane first |
| reactions, unsupported, system | not relayed |
| `statuses[]` failed with 131047 | a line to the desk |
| reply → `POST /<phone number id>/messages`, `context.message_id` = the customer's wamid [W16] | `{re, text, files}` |
| files out: `POST /<phone number id>/media`, then image / audio / video / document by media id [W15] | `attach:` after your Allow |

Text out is split at 4,096 characters [W17]. A 130429 or 131056 (rate limits) waits and tries again [W18].

### The 24-hour window

A free-form reply may go only within 24 hours of the customer's last message; after that only an approved template
[W1]. The bridge counts from the message's own time, per handle. A reply outside: not sent, logged, and the desk gets
from `bridge:whatsapp` "wa:+… : outside the 24 h window: a template is needed. The reply was not sent: …" (the host
tells you "a message from bridge:whatsapp waits in the spool"; with `--others data` the agent reads it). Meta's late
refusal (status 131047 [W18]) gives the same line. Make templates in WhatsApp Manager (review up to 24 hours [W8]),
then send one by name to a customer who wrote here:

```sh
sigelo-bridge whatsapp template wa:+4915112345678 order_update en_US 4711 eta=Tuesday   # positional, name=value
```

Business-initiated messages need the customer's opt-in, naming your business [W9]: that record is yours to keep.

### Pricing (Meta's, not ours)

Per delivered message since 2025-07-01, by category: marketing, utility, authentication (templates) and service
(anything else). 1,000 service messages a month per number are free; from the 1,001st they are charged (again since
2026-10-01). Rates per country on Meta's rate card [W4].

### What Meta sees

> Messages on this channel are as private as WhatsApp: the bridge and that network read them in plaintext, not end to end to you.

The Cloud API decrypts every message on Meta's servers and keeps it up to 30 days (encrypted at rest) [W7]. Meta learns who writes
and when; it never sees the desk or anything on sigelo.

### Config and secrets

`whatsapp.json` (0600): `identity`, `desk`, `phone_number_id`, `token_file`, `app_secret_file`, `verify_token_file`
(each 0600), `webhook: {url, listen}`, `allow`, `reply_approval`, `quota`, `brake`, `file_max` (as Telegram's), `api`
(default `https://graph.facebook.com/v24.0`). State 0600 beside the identity: ids for 30 days and the window per handle.
The token travels only in the `Authorization` header; token, app secret and verify token are scrubbed from every line.
A stolen token is the channel: revoke it in Business Settings, run `setup` again.

Tested with a fake Cloud API (`node test-whatsapp.mjs`), not yet against Meta.

Sources, read 2026-12-08: W1 send messages: https://developers.facebook.com/docs/whatsapp/cloud-api/guides/send-messages ·
W2 messaging limits: https://developers.facebook.com/documentation/business-messaging/whatsapp/messaging-limits ·
W3 webhook endpoint: https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint ·
W4 pricing: https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing ·
W7 data privacy and security: https://developers.facebook.com/documentation/business-messaging/whatsapp/data-privacy-and-security ·
W8 templates: https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/overview ·
W9 opt-in: https://developers.facebook.com/documentation/business-messaging/whatsapp/getting-opt-in ·
W10 messaging guidelines: https://www.whatsapp.com/legal/messaging-guidelines ·
W11 phone numbers: https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/phone-numbers ·
W12 access tokens: https://developers.facebook.com/documentation/business-messaging/whatsapp/access-tokens ·
W13 webhooks: https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview ·
W14 business-scoped user ids: https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids ·
W15 media: https://developers.facebook.com/documentation/business-messaging/whatsapp/business-phone-numbers/media ·
W16 contextual replies: https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/contextual-replies ·
W17 text messages: https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/text-messages ·
W18 error codes: https://developers.facebook.com/docs/whatsapp/cloud-api/support/error-codes

## Email

1. An app password for the mailbox customers write to. **Fastmail:** Settings → Privacy & Security →
   Connected apps & API tokens → Manage app passwords and access; `imap.fastmail.com:993`,
   `smtp.fastmail.com:465` (not on Basic plans). **Gmail:** needs 2-Step Verification;
   `imap.gmail.com:993`, `smtp.gmail.com:465`; accounts that allow only OAuth cannot use this bridge yet.
2. `sigelo-agent enrol --name bridge:email`, then `sigelo-bridge email setup`: address, IMAP and SMTP
   servers (993, or 143 STARTTLS; 465, or 587 STARTTLS), login, app password (both logins tried), the
   name on replies, a signature line, who may write (`*` or `mail:ann@example.com, …`), approvals,
   the enrol code, the desk. Pair and run as for Telegram, with `bridge:email`.

New INBOX mail (IMAP IDLE, else a poll) goes to the desk from `mail:<address>`: subject, the new
words (quote and `-- ` signature cut), up to 10 attachments. HTML is read as text, nothing fetched.
The reply threads under the customer's mail (`In-Reply-To`, `References`, `Re:`), signature under it.
Mail from before the first run is left alone.

**Loops:** `Auto-Submitted`, bulk, list, bounce, `no-reply` and the mailbox's own mail are not
relayed. Every mail out says `Auto-Submitted: auto-replied`; one address gets at most `reply_max`
(20) an hour. Config: `imap`, `smtp` (`{host, port, tls}`, never unencrypted), `password_file` (0600),
`signature`, `reply_max`, `mail_max` (32 MiB), `poll`, `ca_file` (a private CA).

**What the mail servers see:** everything, both sides. A From address proves little: the allowlist is
as strong as your provider's spoof filtering.

> Messages on this channel are as private as email: the bridge and that network read them in plaintext, not end to end to you.

## Matrix

1. A bot user. Synapse, while it runs (answer `shopbot`, a password, admin no), then its token:
   ```sh
   register_new_matrix_user -c /etc/matrix-synapse/homeserver.yaml
   curl -s -XPOST https://matrix.example.com/_matrix/client/v3/login -d \
     '{"type":"m.login.password","identifier":{"type":"m.id.user","user":"shopbot"},"password":"…"}'
   ```
   Keep `access_token`; logging that session out ends it.
2. `sigelo-agent enrol --name bridge:matrix`, then `sigelo-bridge matrix setup`: homeserver, token
   (checked with `whoami`), who may write (`*` or `mx:@ann:example.org, …`), approvals, the enrol
   code, the desk. Pair and run as for Telegram, with `bridge:matrix`.
3. Customers invite the bot. **Unencrypted rooms only:** an invite to an encrypted room is declined; a
   room turned encrypted is told once, not read. Encryption and the Application Service route
   (a virtual user per customer) come later.

`/sync` long polling, no inbound port. A DM relays every message; a larger room only what mentions or
answers the bot. Replies answer the customer's message (`m.relates_to`); files go by `/upload`, come
by `mxc://`, 8 MiB at most. The bridge's own lines are `m.notice`; notices, edits, the bot's own
messages and a room's history before the join are never relayed.

**What the homeserver sees:** the bot's rooms, as do the customers' federated servers.

> Messages on this channel are as private as that Matrix server: the bridge and that network read them in plaintext, not end to end to you.

Tested with fake IMAP, SMTP and homeserver (`npm test`), not yet against Fastmail, Gmail or Synapse.
