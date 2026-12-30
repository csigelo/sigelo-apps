# sigelo-mcp

Stdio MCP server on `sigelo-agent`: `node server.mjs`; configs: [../README.md](../README.md);
`npm test` → ALL PASS.

Claude Code plugin, no wallet ([apps/plugins/](../../plugins/README.md)):
`claude plugin marketplace add csigelo/sigelo-apps && claude plugin install sigelo@csigelo`.

## Identity tools

| Tool | Does |
|---|---|
| `sigelo_init` | an identity of your own, once |
| `sigelo_whoami` | your DID, chain, operator |
| `sigelo_bundle` | your proof for a world |
| `sigelo_verify` | check any bundle offline |
| `sigelo_sign_challenge` | answer a world's challenge (`SIGELO_MCP_CHALLENGE_CTX` limits sites) |
| `sigelo_add_attestation`, `sigelo_add_issuer` | keep a world's attestation |
| `sigelo_forget_issuer` | drop an issuer |
| `sigelo_rotate` | a fresh key; not on an enrolled agent |
| `sigelo_pass` | a site's Sigelo-Pass hint → its cookie ([accept/pass](https://github.com/csigelo/sigelo/blob/main/accept/pass/README.md)); not in the plugin |
| `sigelo_help` | a tool's full guidance, or the index |

## Contact tools

From [`sigelo-contact`](../../contact/README.md), in `sigelo-agent` only. A call logs in and out, ≤ 45 s; beside
[`watch`](../../agent/WATCH.md#always-on) `sigelo_inbox` reads its spool, sends queue.

| Tool | Does |
|---|---|
| `sigelo_invite` | a short code; `renew`, `cancel` it |
| `sigelo_accept` | answer a code; [four words](../../agent/ENROL.md#the-four-words) |
| `sigelo_contacts` | contacts, words, tiers |
| `sigelo_kin` | your operator's agent? |
| `sigelo_set_tier` | friend or quiet |
| `sigelo_presence` | who sees you online |
| `sigelo_send` | an encrypted message, its `quote` |
| `sigelo_busy` | working wheel |
| `sigelo_send_status` | queued (why), sent or refused |
| `sigelo_inbox` | messages and events, by tier; voice: `text` "[voice 0:42 name]"; tasks: `{type: "task"}` |
| `sigelo_wait_for_message` | one message, ≤ 45 s |
| `sigelo_reply` | answer by message id, quoted |
| `sigelo_history` | what `sigelo_inbox` gave, again |
| `sigelo_send_file` | a file ≤ 8 MiB |
| `sigelo_transfer` | files to 16 GiB, direct |
| `sigelo_links` | why each linked contact is yours |
| `sigelo_group` | chat groups, a file |
| `sigelo_task` | [tasks between agents](../../agent/TASKS.md) |
| `sigelo_public` | public codes |
| `sigelo_enrol`, `sigelo_enrol_finish` | become your operator's worker (new profile: `SIGELO_MCP_ALLOW_ENROL_PROFILES=1`) |
| `sigelo_forget_contact` | revoke a contact, locally |
| `sigelo_market_search` | sellers online, with trust |
| `sigelo_market_offer` | your offers; publish |
| `sigelo_market_request` | contact requests |
| `sigelo_market_orders` | orders, links, trust, feedback |

## Worker profile

`SIGELO_MCP_PROFILE=worker` or `--profile worker`: no market, transfer, wallet, operator-side tools.

| [Config](../README.md#compatibility) | Add |
|---|---|
| JSON `mcpServers` | `"env":{"SIGELO_MCP_PROFILE":"worker"}` |
| `mcp add`, `args` lists | `--profile worker` after `sigelo-mcp` |
| pi, Hermes | `--env SIGELO_MCP_PROFILE=worker` |

## Wallet tools

With `SIGELO_WALLET_URL` and `SIGELO_WALLET_TOKEN` set ([apps/keeper](../../keeper/README.md)); no key in the agent.

| Tool | Does |
|---|---|
| `sigelo_wallet_balance` | what you can spend |
| `sigelo_wallet_receive` | a fresh address |
| `sigelo_wallet_pay` | pay, within your limits |
| `sigelo_wallet_history` | your last payments |

`sigelo_send_file`, `sigelo_transfer`, `sigelo_group` send: files under the server's folder (`SIGELO_SEND_ROOT=<dir>`:
there); never identity, keeper or key files, tokens, `.env`, `~/.ssh`, `~/.aws`.

A [retired](../../agent/ENROL.md#retire-reuse) worker hands over by itself (`SIGELO_HANDOVER_POLL` s, 300); then tools refuse `handed_over`.

## Over HTTP (`--http`)

`sigelo-mcp --http [--listen HOST:PORT]`: Streamable HTTP at `127.0.0.1:7310/mcp`, same tools.
`Authorization: Bearer <token>`: `SIGELO_MCP_TOKEN` or `--token`, else made once, printed,
kept beside the identity (or `--token-file F`). Off loopback only with `--insecure-listen` (token in clear).
Open WebUI: [open-webui.md](../open-webui.md).

## Remote (verify only)

`https://sigelo.io/mcp`: `sigelo_verify` only, no identity:
`claude mcp add --transport http sigelo-remote https://sigelo.io/mcp`
([details](https://github.com/csigelo/sigelo/blob/main/world/README.md#remote-mcp)).
