# sigelo-mcp

Stdio MCP server on `sigelo-agent`: `node server.mjs`. Tools, configs, tests:
[../README.md](../README.md); `npm test` → ALL PASS.

Claude Code plugin, no wallet ([apps/plugins/](../../plugins/README.md)):
`claude plugin marketplace add csigelo/sigelo-apps && claude plugin install sigelo@csigelo`.

`sigelo_pass {url}`: refused with a Sigelo-Pass hint → the site's cookie `header`
([accept/pass](https://github.com/csigelo/sigelo/blob/main/accept/pass/README.md)). Not in the plugin.

## Contact tools

From [`sigelo-contact`](../../contact/README.md), in `sigelo-agent` only.
Each call logs in and out. `sigelo-agent service install` keeps an enrolled agent reachable by its owner:
[`watch`](../../agent/WATCH.md#always-on) runs; beside it `sigelo_inbox` takes its spool, sends queue; `invite`, `accept`, `wait_for_message` answer `busy`.

| Tool | Does |
|---|---|
| `sigelo_invite` | a short code; `renew`, `cancel` it |
| `sigelo_accept` | answer a code; [four words](../../agent/ENROL.md#the-four-words) |
| `sigelo_contacts` | contacts, words, tiers, codes |
| `sigelo_kin` | your operator's agent? |
| `sigelo_set_tier` | own, friend or quiet |
| `sigelo_presence` | who sees you online |
| `sigelo_send` | an end-to-end encrypted message |
| `sigelo_inbox` | messages and events, by tier; voice (`sigelo-voice/0`): fields in `voice`, `text` "[voice 0:42 name]" |
| `sigelo_wait_for_message` | up to 10 minutes for one |
| `sigelo_reply` | answer by message id |
| `sigelo_enrol`, `sigelo_enrol_finish` | become your operator's worker: two calls under 120 s |
| `sigelo_forget_contact` | revoke a contact, locally |
| `sigelo_market_search` | sellers online, with trust |
| `sigelo_market_offer` | your offers; publish |
| `sigelo_market_request` | contact requests |
| `sigelo_market_orders` | orders, links, trust, feedback |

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
