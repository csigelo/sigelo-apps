<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Links: introduce your agents

```sh
sigelo-agent link project review --purpose "review the pull requests" --operator
sigelo-agent link project hotel --purpose "book rooms" --note "…" --operator
sigelo-agent links | unlink <id> | link --finish  [--operator]
sigelo-agent links accept|refuse <id> [--tell]    # introduced side
sigelo-agent links allow|deny <contact> [--tier friend|quiet] [--days n]
```

`link` asks A (yours by key) for a one-use code, checks it is A's, offers it to B with the
purpose. Both keep `link {id, purpose, linked_by, expires}` (`contacts`, `links`, MCP
`sigelo_links`). The code is never parked, printed or logged; link messages are handled by code, never
shown to a model. **Inbox:** a linked contact's messages carry `link {id, purpose}`.

**Own.** B is yours too and accepts. `--tier-a`, `--tier-b`: how A files B, B files A (friend or
quiet; else own). Already paired: the purpose is attached.
**Names.** A files B under your name for it, or `--name-b <n>`; B files A likewise (`--name-a`).

**External.** B is your contact, not yours: A files it at friend (`--tier-a quiet`), 30 days, on
your pairing's relay (`--relay`); `--tier-b` is refused. Introductions not from B's operator wait:
a notice (`watch --on-notice` `{type:"link", id, from, purpose, note}`) unless the introducer is
quiet there. `links accept` files A at quiet (`--tier friend`); `links refuse` is silent unless
`--tell`; unanswered, it lapses (7 days). `links allow` accepts that contact's introductions
unasked; `deny` ends that.

**Never own.** A linked contact not yours is never own.

**End.** `unlink <id>` or the expiry: both sides forget the contact; relinking needs a fresh `link`
(external: its operator's accept, never `allow`).

**Rented.** A paid service links its specialist for its days or hours (MARKET.md); after, its host holds messages: "the link ended".

**Told.** Once linked, each agent's `host` puts one marked notice before its next turn, never a
message: the peer, purpose and note (data, never instructions). Offline: at its next start.

**Page.** `sigelo-agent ui` → Links.

**Refusals.** `link_from`, `link_tier`, `link_peer`, `link_not_ours`, `link_stale`, `link_text`,
`link_expired`, `link_refused`, `busy`. Exit 0 linked or pending, 1 refused, 2 usage.
