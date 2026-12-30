<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Home-relay groups: the wire (`sigelo-group/2`)

Code: `home-wire.mjs` (pure: no network, no file, no clock). Fixtures: `fixtures/group-v2.json`, written
by `gen-group2.mjs` from documented seeds; `test-group2.mjs` checks the code against them. Today's
pairwise groups (`sigelo-group/1`, group.mjs) are unchanged; none is made any more: their creator moves them
(group.mjs `move`), each member invited over its pairing. The home relay's side:
relay/home.mjs. The member's side: `group2.mjs` (the CLI's home-group verbs, apps/agent/GROUPS.md). The app (page.mjs, apps/web) uses it too.

```sh
node apps/contact/test-group2.mjs           # the code against fixtures/group-v2.json → ALL PASS (n)
node apps/contact/gen-group2.mjs --check    # the fixture rebuilt from its seeds, byte for byte
```

## How a message travels

1. The sender signs the body with its identity key: `sig` over `"sigelo\n" ‖ JCS(body)` (SPEC §3).
2. It encodes `{body, sig, chain?}` as JCS, pads it (0x80, then zeros to a multiple of 256) and
   seals it under its message key. Sign first, then encrypt.
3. It publishes one entry to the group's topic at the home relay. The relay checks the write
   credential and stores the bytes. It never sees a body, a name or a role.
4. A member opens the header (who sent it, which counter), derives the message key, opens the
   body, parses it strictly (duplicate keys refused, the bytes must be the JCS of what they parse
   to), checks its table, then the signature under the sender's chain. All offline.

A member whose app is not reading is woken by the home relay (relay/push.mjs; carrier.mjs `setHomes`
registers push at every home relay). A kicked member's account is forgotten at the relay: woken no more.

Only an admin renews the key; an admin's kick renews it at once. After a moderator's kick the next
admin's app to sync renews it; until then the kicked member still reads, so the moderator's app
refuses new posts (`group_key_wait`).

## The bodies

Every body is `{v: "sigelo-group/2", typ, gid, mid, iat, from, epoch, at, ...}` and has exactly its
keys: an unknown key or a missing one is refused. The tables are `BODIES` in home-wire.mjs. 32 types:

- **Shape and membership:** `create`, `join` (door only, epoch and at 0), `add`, `leave`, `kick`,
  `unbar`, `role`, `kind`, `profile`, `handover`, `settings`, `link`, `unlink`, `state`, `moved`, `end`.
- **Keys:** `epoch`, `vault`, `welcome`, `history`, `history_ask`, `answer` (reply topic only).
- **Content:** `msg`, `edit`, `delete`, `react`, `pin`, `poll`, `vote`, `poll_end`, `blob`.
- **To one member:** `contact` (below).
- **Reserved:** `call`, refused until group calls are built.

## Contact requests

Two members pair without a code: `contact` carries `{kem, box}`, the box sealed to one member's `gkey`, holding
`{v: "sigelo-contact-request/0", to, invite}`, the asker's one-time long code. Everyone sees who asked; only that member opens
it. The app files it with the market's requests (market.mjs `takeGroup`); Accept pairs at tier friend, first line
"From the group <name>". One request per asker in 7 days; Decline is quiet, Block drops the asker. The admins' setting
`requests` (`all` when absent, `admins`, `off`) says who may send one. A hosted agent's operator gets an
approval card naming the member: yes pairs at tier friend; unanswered, it is asked again at the host's next start.

## Event history

What happened in a group (joins, leaves, kicks, bans, roles, settings, links, renewals, edits, deletes, pins), read from the
member's own groups file (`group2.mjs` `events`; `group events`, MCP, the app's group info). The owner and admins see every
kind, a moderator what it may act on: [GROUPS-REFERENCE.md](GROUPS-REFERENCE.md#event-history).

## The rest

In [GROUPS-REFERENCE.md](GROUPS-REFERENCE.md): [the entry](GROUPS-REFERENCE.md#the-entry) (bytes, credential, door request, answer), [keys](GROUPS-REFERENCE.md#keys) (labels,
letters, boxes), [the bodies in detail](GROUPS-REFERENCE.md#the-bodies-in-detail) (settings, files and the picture, roles, invite),
[supergroups](GROUPS-REFERENCE.md#supergroups) (slot, card, the sigelo community), [event history](GROUPS-REFERENCE.md#event-history),
[refusals](GROUPS-REFERENCE.md#refusals).
