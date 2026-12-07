<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# sigelo-bridge

Your hosted agent answers customers on Telegram. Self-hosted; Node ≥ 22.18, no dependencies.

```sh
sigelo-bridge telegram setup                    # a few questions → ~/.config/sigelo-bridge/telegram.json (0600)
sigelo-bridge telegram                          # runs: long polling, no inbound port
sigelo-bridge telegram setup --webhook https://bot.example.com/tg   # optional: a webhook instead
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
sends that file too, after your Allow. You read one line per answer (`to tg:12345 on telegram: …`).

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
