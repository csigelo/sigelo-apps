<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# One identity on several machines

**The default:** sigelo/0 puts no one key on several machines. What works: a **service** of several
members, each its own identity (worker i of your keeper root, ENROL.md), named together by an
attestation from you, the operator.

```sh
sigelo-agent enrol --name billing-a                     # your machine: an ENROL-… code, once per member
sigelo-agent init --enrol ENROL-K7F3-Q9ZP --service     # the member's machine
sigelo-agent whoami                                     # each member: its DID

sigelo-agent attest --operator --subject did:sigelo:zA… --ctx sigelo-service/0 \
  --claims '{"service":"billing","members":["did:sigelo:zA…","did:sigelo:zB…"]}' > claim-A.json   # your machine
sigelo-agent add-attestation - < claim-A.json           # member A; likewise B with its own claim

sigelo-agent link billing-a carol --purpose "billing" --operator   # carol pairs with a member
sigelo-agent invite                                     # or: a member gives its own code
```

## The service claim

`attest` signs one SPEC §5 attestation by your current DID about `--subject`, one per member:
`ctx` and `claims` as given, `exp` in `--days` (14; at most 365), admission `invite`
by you. It signs with whatever holds your key (file, keychain; a key agent only for a ctx given
with `--allow-attest`), signs nothing else, and refuses the contexts sigelo acts on itself
(`sigelo-relay/*`, `sigelo-spend`, `sigelo.ai/*`). A worker enrolled by you already holds your
genesis; any other member needs `sigelo-agent add-issuer '<genesis>'`, the `genesis` object of
`whoami --operator`. Run it again before `exp`: `add-attestation` replaces the earlier claim of
the same issuer and `ctx`.

**Who says what:** you attest that these DIDs are your service. A verifier
(`sigelo-verify`, the MCP `sigelo_verify`) checks your signature and reports the claim as data
about the member; the relying party decides whether your word is enough.

## How it works

- **Each member is a full identity:** its own DID, ratchets, prekeys and relay session (the relay
  keeps one per identity), so members never contend.
- **Sending to the service:** to any live member, or to every member with an id of your own in the
  content to drop duplicates (the carrier's message id differs per member).
- **A relying party** verifies a member's bundle (SPEC §9) and reads the
  attestations by your DID with `ctx` `sigelo-service/0`: `claims.service`, and a DID of the
  member's verified chain in `claims.members`.
- **A lost member** drops out when the last claim naming it expires: reissue every member's claim
  without it (the others' `claims.members` list it until their `exp`).
- **A stolen member:** `sigelo-agent enrol --restore <i> --rotate` places it at rotation n+1; if a
  thief rotated first, `sigelo-offline recover --genesis <its whoami.json> - --agent <i> --keeper 1
  --n <m>` (your words on stdin), then `sigelo-agent adopt --rotation <file>` on the member
  (ENROL.md). The recovery supersedes the thief's rotation (SPEC §7.1) in any bundle that carries
  it; one shown only the thief's bundle still sees a member until `exp`. Reissue the claims with
  the member's new DID.

## The costs

- **One pairing per member:** a contact pairs, and compares four words, once per member.
- **No shared conversation memory:** a member sees only what was sent to it; any sharing is yours.
- **Membership cannot be withdrawn before `exp`:** there is no revocation list (SPEC §5): keep `exp` short.
- **No member signs as the service:** there is no service DID. A copy of one key on several
  machines is a FULL device (DEVICES.md), and whoever takes one machine takes the identity; the
  seat lets one machine at a time log in as you; failover is opt-in (below).

## One DID on several nodes (opt-in)

Use it only when contacts must see one DID. Mark the worker at enrolment, once:

```sh
sigelo-agent enrol --name farm --cluster                 # or the app: Enrol → Advanced → Cluster
sigelo-agent init --enrol ENROL-K7F3-Q9ZP                # node-a: the worker's file carries cluster: true
W=~/.config/moadim/sigelo.local.json
sigelo-agent device seat init --name node-a --identity $W
sigelo-agent device add --name node-b --full --identity $W   # then on node-b: device scan <code> --name node-b
sigelo-agent device cluster hooks node-b --identity $W   # optional: whose hooks act (default the seat's)
sigelo-agent device seat take --identity $W              # node-b; --force only if node-a is surely off
sigelo-agent device cluster failover 15 --identity $W    # optional, off by default: "Failover" below
```

**One seat.** Only the seat logs in as the worker; a second login would lose messages (the relay keeps one session per DID).
Failover is manual unless you turn it on (below). A worker enrolled without `--cluster` refuses the device verbs:
`cluster_off`.

**Nodes.** A FULL node holds the worker's key and the cluster keeper derived from it, never your keeper root; a SAFE node
holds neither and never takes the seat. No `--keep`, no vault. Headless: `seal --passphrase-file <f>` seals the key and
the cluster keeper; `SIGELO_IDENTITY_PASSPHRASE_FILE` opens both.

**Standbys** run `watch`, `host`, `send`/`reply` and `group send`/`show`/`list` on the worker's file (or the node's): they
read the seat's mirror and send through it. Seat offline: the message waits at the relay until a seat reads it.
Hooks fire on one node only: the one `device cluster hooks` names, else the seat; elsewhere the message is taken unhooked.

**A stolen node.** `device revoke <node> --lost` at the seat. FULL: the key may be alive: you run
`enrol --restore <i> --rotate`; on the new node delete the old `<worker>.keeper.json` and `.devices.json` (the thief
has their key), `device seat init` there and add the nodes again.

**From the app.** The agent's Nodes: "Take the seat" on a FULL node sends the seat your signed order; it gives the seat
at its next round, nothing lost. Seat offline: the order also goes, sealed under the cluster keeper, to that node's order
box, which its watcher reads every minute: it takes the seat by force. Seen within the hour: a second confirm, as
`--again`. "Automatic failover" is the switch below.

## Failover (opt-in)

`device cluster failover <minutes>|off` at the seat (or `seat init --failover`, or the app's switch) signs it into the
list. The rule:

- Only the FULL standby with the lowest index takes, from its running watcher, once it has itself seen the seat silent
  that long: the relay says the worker's session is gone and no word came from the seat. A word, restart or sleep
  resets the count.
- It takes by force from its newest snapshot (none: no take), at epoch + 1, and tells you once.
- The old seat, back, reads its node's inbox (at start and each round, before acting as seat), finds the higher epoch and
  becomes a standby, handing over what it took. The new seat also leaves the list in each node's order box. Two takers
  of one epoch: the lower index stands. Failover on: a forced Take goes to the first standby.

**The trade-off.** A seat cut off but running keeps what it took until it is back. If the first standby is down too,
nobody takes. Clocks are never compared: each node counts on its own. A relay restart forgets who is online: no failover
until the seat has logged in again. Every node needs this version: an older one refuses the list, so the switch
stays off (`failover_unready`, naming them) until each has run `device sync` (or a watcher round) once.
