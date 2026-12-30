# Enrolment: your agents, derived from your seed

An enrolled agent is **worker i** of your keeper root: its key is `agentIdentitySeed(K, i, n)`
(`ts/src/keys.ts`, MONERO.md §2), its genesis commits to your seed's recovery key, and it carries
your operator attestation (`sigelo-relay/operator`, 90 days). Your 25 words bring the same DID back.
Enrolment is contact addition with one extra step: the other machine pairs through a code, then its
temporary DID is replaced by worker i: yours, at tier own unless you lower it (below).

## The four words

After an ordinary pairing (`invite`, `accept`) both sides show four words; the two
operators compare them over another channel: the same words mean nobody sits in between. Enrolling
your own agent skips them: your side derives worker i's DID and marks it checked when that DID pairs
(THREAT-MODEL §2.11). `enrol --confirm-words` asks them anyway, before the key goes (below).
Each word's number (0001 to 2048) is printed beside them, the same in every language: an app in Spanish shows other words, so compare the numbers.

## Once: your identity and K

```sh
sigelo-agent keeper --from-words          # type the 25 words; nothing is shown (or pipe them on stdin)
```

The words may be in any of Monero's twelve languages; words valid in two are asked about, or name one with `--lang de`.
The twelve languages need sigelo 0.1.25 or later; English otherwise.

One command makes both. Your operator identity, `~/.config/sigelo/me.local.json` (or
`$SIGELO_HUMAN`), is the root identity of the words: `identitySeed(S, n)`, its genesis pinned like a
worker's and committing to the seed's recovery key. It is worker-like: run the command again after a
loss and the same DID comes back. Beside it, `me.local.keeper.json` (0600): `K_1 = k(S,
"sigelo/v1/keeper/1")`, the recovery commitment and the roster. The words never go on the command
line, into a file, or to any server.

An identity there from before (a random key) is refused: its contacts and the attestations it issued
name the old DID, and agents it made mine must be enrolled again. `--replace-me` sets it aside
(`.old-<tag>`) and goes on. Rotate yours with `--rotate-me` (rotation n+1 of the words); plain
`rotate` refuses a derived key. `--keeper j`
picks another index; 0 is refused (the ceremony's `sigelo-spend` agents' keeper: worker i would be
its account i). Run it again after losing the file: the roster is rebuilt from your contacts and
the agents' directory (i = 0, 1, … until neither knows worker i).

**Trust.** K is hot, S is not: whoever reads the file derives every worker under K, never your
vault, other keepers or recovery key. A worker's key on a server reveals that worker only. Delete
the file to stop enrolling; the words make it again.

**Which identity.** Every verb takes `--identity <file>`, or `--operator`: yours (`$SIGELO_HUMAN`, else
`~/.config/sigelo/me.local.json`), the default of enrol, keeper and ui. Otherwise `$SIGELO_IDENTITY`, an
agent's. Yours is refused in an agents' directory (`SIGELO_IDENTITY`'s, the default's): every agent's MCP
server could sign with it, or with K beside it. `SIGELO_IDENTITY` naming your own file is taken as yours.

## Place a worker

```sh
sigelo-agent enrol --name vps --wait 120  # prints ENROL-K7F3-Q9ZP; on the server, within 10 minutes (--ttl up to 24h):
sigelo-agent init --enrol ENROL-K7F3-Q9ZP --wait 60   # joins you, then its identity is replaced with worker i
sigelo-agent enrol --name helper --here   # into ~/.config/moadim/sigelo.helper.local.json, for a sub-agent:
SIGELO_IDENTITY=~/.config/moadim/sigelo.helper.local.json sigelo-agent bundle
```

An enrol code reads `ENROL-…`; a pairing code from a contact (`K7F3-Q9ZP`, `sgl1…`) goes to `accept`. `accept` refuses an enrol
code before fetching it; `init --enrol` takes only a code the relay parked as an enrol code, and refuses on a machine that
has an identity ("already worker N of <operator>"; `--force` keeps it as `<file>.bak` first). `whoami` names the operator.

Remote: the server makes a temporary identity only to reach you; the four words are printed, not asked
(`enrol --confirm-words` asks them on your terminal before the key goes). The worker files you as
`operator`, or as `--operator-name <label>`.
Then you send the worker's identity (key, chain, attestation) once over that end-to-end channel
(label `sigelo-identity/0`) with an invite the worker answers, so its contacts start with you. The
temporary DID is forgotten on both sides and its mailboxes given up. Without `--wait`, or with
either side offline, run `sigelo-agent enrol --finish` (pending 24 hours): it waits up to 120 s (`--wait`) for the
other side, the app's grant included, and exits 1 with why when it does not come. `--identity <path>`
(or `SIGELO_IDENTITY`) as given to `init --enrol`: its pending enrolment and the worker stay at that path.
The code is spent at the grant, not at its fetch: a refused proof of work, a crash or a tool timeout
(under a 120 s tool cap pass `--wait 60`) leaves it pending on the server, and `enrol --finish`, or the
same `init --enrol` again, takes it up. A new identity holding a live enrol code proves the base work only.
`enrol --list` shows yours; `enrol --cancel <code|name>` (or the app's Cancel enrolment, on the four words' screen too)
stops one, at the relay too: a server that joined is told (`enrol_cancelled`), and its `enrol --finish` is refused in
one line, nothing left pending. `enrol status` works on both sides: on the server, its step (waiting for the code;
joined, words pending, with the four words again; waiting for the grant; joined), the time left and what next; on
yours, the same list as `--list`. `enrol --finish` says the joined line and its four words again at that step;
on a worker whose enrolment finished it says `done` (JSON: `status`, `worker`, `did`, `operator`, `operator_name`).
`sigelo_enrol` and `sigelo_enrol_finish` wait 45 s at most per call; past that they say `started` or `pending`: call again.
A lost key is sent again: the server asks again at most once a minute, and you resend a refused one.
A request you refuse or hold is answered with why (label `sigelo-enrol/1`, `{typ: "status", check,
detail}`, no key): `enrol --finish` on the server prints `not done yet: <check>: <detail>`; the app shows the same.
Then keep it reachable: `sigelo-agent service install` there (or `init --enrol <code> --service`) runs the
listener as a service, so its owner's messages always come ([WATCH.md](WATCH.md#always-on)).

**Renewal.** You vouch for an agent on another computer 90 days at a time: the seat renews it over the pairing in its last 30 days, automatically unless its page's Renew automatically is off (Renew now there, `device sync --renew`), and its host tells you if that did not happen in time and, once ended, why it is silent.

**Sandboxes and firewalls.** Messaging dials only the relay, `relay.sigelo.ai` by default: 8883, else
443 (automatic; `SIGELO_RELAY_TRANSPORT=wss` skips the 5 s probe). `HTTPS_PROXY`, `NO_PROXY` apply.
Allow that hostname on 443; install needs the npm registry. A company relay that is closed
(relay/deploy/README.md "Closed relay") admits workers enrolled with `SIGELO_RELAY` set to it. Per environment:
[sandboxes, CI, proxies](https://sigelo.io/sandboxes.html).

## Your agents recognise each other

Two of your agents that pair (any code, or `sigelo-agent link a b --purpose … --operator`, LINKS.md) need no
four words: once both are online, each shows the other its operator attestation. Two checks, both needed: that
attestation is from your operator (the one `whoami` names), unexpired, signed by its key; and the agent's
recovery commitment is yours. The commitment alone proves nothing: it is public, and copied by anyone
(THREAT-MODEL §2.11b). Then the contact is `kin`, tier own (unless you set it lower), and the inbox says `your agent <i>` (i where the
roster is, your machine). Check one: `sigelo-agent kin <did|name|bundle-file> [--json]` (MCP `sigelo_kin`).

Only you enrol: a worker holds no K, so an agent of an agent is enrolled by you, worker j of the same root,
attested by you. A keeper's delegate (`sigelo-wallet`) shares the commitment but carries no operator
attestation: not kin.

## Low-trust own agents

Ownership and trust are two axes. An enrolled agent is yours by key: derived from the seed,
attested, restorable. It may still be low trust by exposure: one that browses the web or reads
untrusted repositories is prone to prompt injection, so its messages must not be pushed into
another agent's context. `--tier friend` (or `quiet`) at enrolment makes them notices to pull:
`sigelo-agent enrol --name reviewer --tier friend`. `contacts` shows `ours: true, tier: friend`;
restore keeps the tier unless `--tier` is given again.

## Fund it, set its limits

With Wallet on and a keeper (apps/keeper) holding an entry for the worker, its page shows its address:
the first address of its own account, to fund it from any wallet. What arrives is its to spend, within
the limits on the same page: per payment, per period, ask above, who it may pay, Pause. Each change is
signed by your identity and checked and logged by the keeper; the worker's own key never passes. A phone
with its own identity sets them through the computer it is paired with.

## Restore, rotate

```sh
sigelo-agent enrol --restore 0            # worker 0 again, the same DID (also --here)
sigelo-agent enrol --restore 0 --rotate   # rotation n+1, if the old copy may be alive or stolen
```

The lost copy's contacts are gone: the new one starts with you; anyone who invites it again, or
that it re-pairs with, sees the same DID. A rotation is voluntary and pinned (iat 0), so a second
derivation is the same rotation; your contact follows it at the re-pair. If a thief rotated first,
recover with the words offline: `sigelo-offline recover --genesis <its whoami.json> - --agent i --keeper 1 --n <m>`
(the words on stdin), then `sigelo-agent adopt --rotation <file>` on it.

`sigelo-agent rotate` (MCP `sigelo_rotate`) refuses a worker (`rotate_worker`): its keys come from K; a leaked one: `enrol --revoke`.
Where a worker's key rests (plain file, keychain, key agent): [KEYS.md](KEYS.md).

## Retire, reuse

A DID is reused unless it was compromised. Two ends, both final for that copy:

```sh
sigelo-agent enrol --retire vps            # no longer needed: its DID stays yours to reuse
sigelo-agent enrol --reuse vps --name ci   # later: the same DID for a new agent (a code, or --here)
sigelo-agent enrol --revoke vps            # compromised: never placed again; its next key published at its relay
```

**Retire** a worker that still runs: it is asked for its handover (label `sigelo-handover/1`, end to end): its
contacts, sessions, prekeys, what waits in its inbox, its inbox log and the attestations it holds; the messages its
`watch --spool` or `host` spooled and nobody took; its host's own files (the conversation's id with its model, effort and
permissions, the name and progress set in the app, the work folder chosen there) and that conversation's transcript
when it is at most 8 MiB. The new copy gets them in `<identity>.spool` and beside it, and the transcript where the SDK
looks for it: its host resumes the conversation when it runs in the same work folder. It says what went ("handover:
5.2 MiB packed in 3 parts (…)"). Past 640 KiB packed, the snapshot goes in sealed parts of at most 8 MiB as files
(`sigelo-file/0`, each checked by its hash, then the whole); at most 64 MiB: past it the transcript, then the log stay
behind; still past it the worker retires key only and says so. Its `watch` or `host`
answers by itself (else `sigelo-agent enrol --hand-over` there), and only to its operator: the issuer of an operator
attestation in its file that verifies (signed by that issuer's stored genesis; unexpired, or the last one that ended).
`whoami` and `rotate` read the operator the same way, and `add-attestation` stores one only when it verifies. `--retire` waits `--wait` s (60) for it. You keep it
sealed beside your identity (`me.local.handover.json`, under a key from K, 90 days). Once it went, that copy stops:
every verb on it refuses `handed_over`, its `watch` does not start, what its contacts send waits at the relay for the
next copy (as long as the relay keeps it). Started again from a backup made before, it is a second live copy: reuse with `--rotate`.

An agent that runs only as an MCP server answers too: `sigelo-mcp` looks at start, every `SIGELO_HANDOVER_POLL` s (300;
0: start only; three polls (15 min) after one that found no ask; a file a watch, host or page holds is left to it) and after each
tool call; then every tool refuses `handed_over` ("another copy runs it now"). Its
`watch` or `host` service is **parked**: they exit 20 with one line and the unit stays stopped (systemd
`RestartPreventExitStatus=20`; launchd: kept alive only while `<identity>.handed-over` is absent; Windows' task never
restarts). Remove it there: `sigelo-agent service remove`. Running this DID on that machine again is a Reuse, then
`service install`. A unit installed by an earlier release restarts it every 15 s: `service install` again, or remove it.

**Reuse** with a kept handover places the same key: the new agent starts with the old one's contacts and history, and
its contacts see the same DID with nothing to do. With `--rotate` ("Its old copy may still run") the handover still
comes, under its next key (rotation n+1). Without one (the agent was gone, `--no-handover`, or the handover has not
come), it is rotation n+1 and starts with you only: **no handover, its contacts must pair again**. Both are said before
the code is made.

A **cluster** worker (`enrol --cluster`) is reused with its next key by default (`--rotate` implied, said; the app's
switch starts on): its FULL nodes keep its key and cluster keeper, and a `device seat take --force` there would make one
this DID again. `--no-rotate` (the switch off) keeps the key only when the node list its seat last told shows every
FULL node revoked; else `cluster_full`. Its nodes are added again under the new copy either way (CLUSTER.md).

In the app: the agent's page → **Retire** (red, two steps), then Agents → Retired → **Reuse**. Revoke stays as above.

**Revoke** also derives the worker's next key (rotation n+1, as `--restore --rotate`) and publishes the rotation at its
relay by one login: a login there with the old key is refused from then on, a rotation from it is a fork there, and
anyone shown the chain (`--json`: `rotation.bundle`) sees the old key superseded. The roster holds the new key; the index
is still never placed again. Relay not reached: said; `enrol --revoke <i>` again publishes it. Limits: a thief that
rotated first is refused there as `rotated_first` and cut off only by the offline recovery ("Restore, rotate");
another relay, or a place shown only the thief's bundle, takes the thief as the worker until its attestation expires.

In the apps and on the page, **Agents → Enrol** makes the one-time code on the page's own session (`POST /api/agents/enrol-code`, at the seat), then `init --enrol` as above. On the page (`sigelo-agent ui`), **Enrol** on a local agent does `enrol --here` into its own file: worker
i replaces its key (its old files set aside; its contacts must pair again), or, on a worker, renews the
attestation.

## Devices

A phone or a second computer gets a worker of its own by QR, online or offline:
`sigelo-agent device add --name phone`, then `device scan` on it. See [DEVICES.md](DEVICES.md).

**A cluster worker** (opt-in): `enrol --name farm --cluster` (app: Enrol → Advanced → Cluster, off by default) marks
worker i in your roster and in its file (`cluster: true`), so it may run one DID on several nodes, one seat at a time,
failover by hand ([CLUSTER.md](CLUSTER.md#one-did-on-several-nodes-opt-in)). `--restore` keeps the mark. A worker
enrolled without it refuses the device verbs: `cluster_off`; enrol it again with `--cluster`.
