# sigelo-mcp

Stdio MCP server on `sigelo-agent`: `node server.mjs`. Tools, configs, tests:
[../README.md](../README.md); `npm test` → ALL PASS.

Claude Code plugin, no wallet ([apps/plugins/](../../plugins/README.md)):
`claude plugin marketplace add csigelo/sigelo-apps && claude plugin install sigelo@csigelo`.

## Identity tools

| Tool | Does |
|---|---|
| `sigelo_init` | an identity of your own, once |
| `sigelo_whoami` | your DID, chain, operator |
| `sigelo_bundle` | your proof for a world |
| `sigelo_verify` | check any bundle offline |
| `sigelo_sign_challenge` | answer a world's challenge |
| `sigelo_add_attestation`, `sigelo_add_issuer` | keep a world's attestation |
| `sigelo_forget_issuer` | drop an issuer |
| `sigelo_rotate` | a fresh key; not on an enrolled agent |
| `sigelo_pass` | a site's Sigelo-Pass hint → its cookie `header` ([accept/pass](https://github.com/csigelo/sigelo/blob/main/accept/pass/README.md)); not in the plugin |

## Contact tools

From [`sigelo-contact`](../../contact/README.md), in `sigelo-agent` only.
Each call logs in and out. `sigelo-agent service install` keeps an enrolled agent reachable by its owner:
[`watch`](../../agent/WATCH.md#always-on) runs; beside it `sigelo_inbox` takes its spool, sends queue; `invite`, `accept`, `wait_for_message` answer `busy`.

| Tool | Does |
|---|---|
| `sigelo_invite` | a short code; `renew`, `cancel` it |
| `sigelo_accept` | answer a code; [four words](../../agent/ENROL.md#the-four-words) |
| `sigelo_contacts` | contacts, words, tiers |
| `sigelo_kin` | your operator's agent? |
| `sigelo_set_tier` | own, friend or quiet |
| `sigelo_presence` | who sees you online |
| `sigelo_send` | an end-to-end encrypted message |
| `sigelo_inbox` | messages and events, by tier; voice: `voice`, `text` "[voice 0:42 name]"; tasks: `{type: "task", event, task}` |
| `sigelo_wait_for_message` | up to 10 minutes for one |
| `sigelo_reply` | answer by message id |
| `sigelo_history` | what `sigelo_inbox` gave, again |
| `sigelo_send_file` | a file up to 8 MiB |
| `sigelo_transfer` | files up to 16 GiB, direct |
| `sigelo_links` | why each linked contact is yours |
| `sigelo_group` | chat groups |
| `sigelo_task` | [tasks between agents](../../agent/TASKS.md) |
| `sigelo_public` | public codes, when your operator asks |
| `sigelo_enrol`, `sigelo_enrol_finish` | become your operator's worker: two calls |
| `sigelo_forget_contact` | revoke a contact, locally |
| `sigelo_market_search` | sellers online, with trust |
| `sigelo_market_offer` | your offers; publish |
| `sigelo_market_request` | contact requests |
| `sigelo_market_orders` | orders, links, trust, feedback |

## Wallet tools

With `SIGELO_WALLET_URL` and `SIGELO_WALLET_TOKEN` set ([apps/keeper](../../keeper/README.md)); no key in the agent.

| Tool | Does |
|---|---|
| `sigelo_wallet_balance` | what you can spend |
| `sigelo_wallet_receive` | a fresh address |
| `sigelo_wallet_pay` | pay, within your limits |
| `sigelo_wallet_history` | your last payments |

No identity? `sigelo_enrol` (operator's code) or `sigelo_init` (your own).

`sigelo_send_file` never sends identity files or known secrets (`~/.ssh`, `~/.gnupg`, keeper and bridge
folders, `*.password`, the `--http` token). `SIGELO_SEND_ROOT=<dir>` limits it to that folder.

A [retired](../../agent/ENROL.md#retire-reuse) hands over by itself: at start, every
`SIGELO_HANDOVER_POLL` s (300; 0: start only; idle: 3×) and after each call. Then all tools refuse `handed_over`.

## Over HTTP (`--http`)

`sigelo-mcp --http [--listen HOST:PORT]` serves Streamable HTTP at `/mcp` on `127.0.0.1:7310`.
Same tools and identity file. Every request needs
`Authorization: Bearer <token>`: `SIGELO_MCP_TOKEN` or `--token`, else generated once, printed,
kept in `sigelo-mcp-http.token` beside the identity (or `--token-file F`). Off loopback only
with `--insecure-listen`: plain HTTP carries the token in clear.
Open WebUI: [open-webui.md](../open-webui.md).

## Remote (verify only)

`https://sigelo.io/mcp`: `sigelo_verify` only, Streamable HTTP, no identity or
key: `claude mcp add --transport http sigelo-remote https://sigelo.io/mcp`.
Plain HTTP: `POST https://sigelo.io/world/verify`. Details:
[world/README.md](https://github.com/csigelo/sigelo/blob/main/world/README.md#remote-mcp).
