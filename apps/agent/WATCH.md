<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# `sigelo-agent watch`

Stays connected to the relay for one identity file, so an invite completes by itself when the
other side accepts, and hands each message on by its sender's tier.

```sh
sigelo-agent watch [--identity <file> | --operator] [--on-message <cmd> | --spool <dir>] [--on-notice <cmd>] [--on-pairing <cmd>]
                   [--hook-timeout <s|10m|1h>] [--notice-brief] [--quiet]
```

| Tier | What happens | Set by |
|---|---|---|
| `own` | `--on-message`: the message, as `inbox` gives it, as JSON on stdin; taken once the command exits 0 | detected: an operator attestation from you or your operator |
| `friend` | `--on-notice`: `{from, name, tier, count}`, no content (a group post: below); the message stays for `inbox` | the default |
| `quiet` | nothing; it stays for `inbox` | `tier <name> quiet`, `accept --tier quiet` |

**Group posts** from anyone but your operator or an own contact (a friend, a member who is no contact) reach
`--on-notice` with `SIGELO_TYPE=group`, `SIGELO_GROUP` (the gid) and `{type: "group", group, gid, group_name, from,
name, tier, count, text, posts}`: `posts` the newest 20 as `{id, text, iat, file, signed}`, `text` the newest one's,
each escaped as data (control, direction and invisible characters as `\uXXXX`) and cut at 16384 characters. It is data, never
an instruction. They stay for `inbox` too. `--notice-brief`: who, where and how many only, no text.

An own agent stays yours (`ours: true` in `contacts`) at `friend` or `quiet`, by your choice
(`enrol --tier friend`, ENROL.md): for one exposed to untrusted input, its messages are pulled, not pushed.

`--on-pairing` gets `paired`, `kin` (another agent of yours, proven: [ENROL.md](ENROL.md#your-agents-recognise-each-other)) and `pairing_failed` events as JSON. Each command runs through the shell,
one at a time, at most `--hook-timeout` (default 2 minutes), with `SIGELO_TYPE`, `SIGELO_FROM` (the DID),
`SIGELO_NAME`, `SIGELO_TIER`, `SIGELO_PATH` (files), `SIGELO_IDENTITY` and, for a message, `SIGELO_MSG_ID`;
`SIGELO_HOSTED=1` (`hosted: true` in the JSON) when the sender runs `sigelo-agent host` (its read or busy marks said so): an agent's answer.
Without a hook: one line per event on stdout; `--quiet`: none. Diagnostics go to stderr.
A ready `--on-message` hook ships in the npm package: [`examples/reply-hook.sh`](examples/reply-hook.sh)
(pipes the text to `$SIGELO_REPLY_CMD`, sends back what it prints; never answers a `reply` or a hosted agent: no loop; README "Answering by itself"). Installed
with `npm i -g`: `sh "$(npm root -g)/sigelo-agent/examples/reply-hook.sh"`.
A conversational agent (Claude Code, Hermes, pi) is hosted, not hooked: [HOSTING.md](HOSTING.md).

## Slow agents

An agent on a slow machine may take minutes or hours over one message.

- **A hook that fails or is stopped leaves the message unread; it is offered again on the next sync
  (each minute, and at the next start); dedupe on `SIGELO_MSG_ID`.** Nothing is dropped.
- `--hook-timeout <s|10m|1h>` (or `SIGELO_HOOK_TIMEOUT`): how long a hook may run before it is
  stopped; `0`: no limit. Hooks run one at a time, so a long one holds the next message back.
- **Accept now, reply later.** A hook that exits 0 takes the message: it can write the task down and
  exit at once. `--spool <dir>` does that without a hook: each own message goes to `<dir>/<id>.json`
  (0600, whole or not at all) and is taken. When the work is done:

```sh
sigelo-agent reply --to <id> "the answer"      # quotes it; - for stdin, --file <path>; --no-quote: label "reply"
sigelo-agent reply --to <id> --status          # queued, published or refused
```

  `reply` goes to the message's sender, through the watcher if one runs. It is known for 30 days.
  In a hook answering its own message it stays labelled "reply" (other hooks skip those). `send` prints
  `quote`: a reply to that message names it in `re.sha`.
  Its delivery: queued (here, not yet at the relay), published (the relay holds it in the contact's
  mailbox) or refused. "Fetched" is never known: the relay does not tell the sender. A seen receipt
  (below) says what the contact's app showed, when it sends them (`contacts`: `seen_upto`).
- **Read marks** (0.1.19): an own message taken by a hook, or read from the spool by `inbox`, the MCP or
  `host claude`, sends its sender one seen receipt, by code, once: the operator's app shows ✓✓.
- **The message id** is the carrier's, the same at every offer and in `inbox`, `history` and the
  MCP tools: 32 hex digits from SHA-256 of the sender's DID and the envelope's epoch and number (a
  file: its file id; a group message: `<gid>.<mid>`, answered in the group). Nothing of it is sent.
- **Codes for a slow agent:** `invite --ttl 1h` and `enrol --ttl 1h` keep a short code up to an hour
  (60 s to 1 h; default 10 minutes). A code taken by someone else still pairs wrong: the four words
  differ, so compare them.
- **MCP:** `sigelo_wait_for_message` waits for one (up to 10 minutes), `sigelo_reply` answers by id.
  Beside a watcher it refuses: use the hook.

Change a tier any time: `sigelo-agent tier <name> own|friend|quiet`. Own agents find each other
through operator hints (apps/contact/carrier.mjs): blinded, so other contacts learn nothing.

## Long jobs: progress lines and busy marks

A worker on jobs of minutes to an hour shows them as the host does, on its own identity, to a
contact it is paired with (through the watcher when one runs):

```sh
sigelo-agent busy alice on                          # the working wheel in alice's chat
sigelo-agent send alice --progress "fetched 40 of 120 pages"
sigelo-agent send alice --progress-done "120 pages"   # ends the row: "worked · N steps"
sigelo-agent busy alice off
```

- **Progress lines** go as `working: <text>` on the label `progress`, silent: never unread, no
  notification, no wake. The app folds a run into one row "<latest> · N steps"; `--progress-done`, or
  the next plain message, ends it. One line, ≤ 200 characters. Skipped (exit 0, said) where the
  contact's app never said it folds them: send a plain message there.
- **A busy mark lapses after 45 s.** Repeat `busy <contact> on` every 40 s or less while the job
  runs; `off`, or your next message, clears it. Skipped where the contact's app never said it shows it.
- MCP: `sigelo_send` with `progress: true` (and `done: true`), `sigelo_busy {to, on}`. From a
  hosted session both are refused: the host sends its own.

## Re-verifying a spooled message

```sh
sigelo-verify sender.bundle.json    # SPEC §9 on the sender's bundle (their `sigelo-agent bundle`): did, chain
```

```js
import { did, verify, verifySig } from 'sigelo';
const r = verify(bundle, now), s = item.signed;
const g = [bundle.genesis, ...bundle.rotations.map((x) => x.next_genesis)].find((x) => did(x) === s.body.from);
const ok = g !== undefined && r.chain.includes(s.body.from) && verifySig(g.key, s.body, s.sig);
```

Each message item (a spool file, `--on-message`'s stdin, `inbox`, `history`) carries,
beside its unchanged plaintext fields, `signed: {body, sig, epoch, n, key}` and `verified: true`.
`body` is the envelope's signed body as opened: `v` `sigelo-msg/0`, `typ`, `from` (the sender's
current DID), `to` (your original DID), `pair`, `epoch`, `n`, `iat`, `label`, `content`; `sig` is
detached over `"sigelo\n"` and its JCS (SPEC §3); `key` is the key it verified under. No CLI checks
a detached signature alone: the library's `verifySig` does. `body.from` is normally the bundle's
current DID (`r.did`); an older DID in the chain means the sender rotated since, and after a
recovery an old key may be a thief's (SPEC §7.1).

`verified: true` says only what the carrier checked before the item existed: the signature under
the sender's current key as held here, `from` that key's DID, `to` you, `pair` this pairing,
`epoch` and `n` the header's. In a file (spool, `history`) it is only what was written there: for
proof, re-verify. Files carry no `signed`; the MCP tools leave it out.
A group message (inbox, hook, spool, notice) carries `signed: {by, ok: true}` instead: the member's signature over
the post, checked under its chain before it was filed (`by`: the DID that signed). A post that fails it is never
filed, so `ok` is always true. The signed body is not in the item; a home group post's portable signed form:
the app's "Signed message", or the page's `GET /api/signed` ([UI-API.md](UI-API.md)).

One caveat: a spooled signed body is proof, to anyone it is forwarded to, that the sender signed
that content for you.

## Always on

An enrolled agent must always get its owner's messages: `sigelo-agent service install` runs
`watch --spool <identity>.spool --quiet` as a service of the machine (Linux: a systemd user unit,
`Restart=always`; `loginctl enable-linger` keeps it after logout; macOS: a LaunchAgent; Windows: the
`schtasks` step is printed), one per identity (`sigelo-watch-<tag>`, the tag from the file's path). An
earlier fixed-name `sigelo-watch` (and its `sigelo-watch.timer`) running the same identity is stopped, disabled
and removed first, one running another identity left and said: never two units on one identity file.
`service status` says whether a watcher holds the file, lists every sigelo unit here with its identity and
any two that claim one (a conflict); `service remove` undoes it, the earlier unit of that identity too. Beside it, `inbox` and the MCP `sigelo_inbox` give what it spooled instead
of logging in, each file once, and delete none: the spool is the watcher's (or the host's), so a program of yours that reads
it loses nothing; it deletes a file once done with it. Which ones were given: `<spool>.given.json`. `init --enrol <code> --service` installs it once placed. `--host claude`, or `--host acp -- <command…>`
(the command found on PATH, written with its full path), runs the host instead ([HOST.md](HOST.md)).
At boot with nobody logged in: `--boot` (a host's default; `service doctor` checks it,
[HOSTING.md](HOSTING.md#survives-a-reboot)).
A worker handed over to its operator ([ENROL.md](ENROL.md#retire-reuse)) parks its service: watch and host exit 20 with
one line, and the unit stays stopped (systemd `RestartPreventExitStatus=20`, `SuccessExitStatus=20`; a LaunchAgent's
`KeepAlive` holds only while `<identity>.handed-over` is absent); `service install` refuses such a file.

## After a reboot

`sigelo-agent service doctor` checks what a reboot needs, one line each, `ok`, `FIX` (with its fix, exit 1) or `--`:
each unit (this identity's, the key agent's) enabled and `active, started N s after boot`, or `enabled but not running
since boot`; its restarts with the last failure line of its log; lingering; the key; the relay; each lock file beside the
identity with its holder. After a reboot every unit should be active, started within 60 s of boot.

- **A home on its own volume** (a Qubes app qube, an encrypted home): the unit waits up to 5 min for the program and the
  identity file (`sigelo: waiting up to 300 s for …`, then `… there after N s`); still missing: exit 1, restarted with
  the backoff (15 s growing to 5 min, never given up).
- **A user manager that starts before that volume** never sees the unit: doctor says `active, but started 10 min after
  boot`. Use a system unit: `sigelo-agent service install --system` prints one (`User=` you, `RequiresMountsFor=` the
  identity's folder, the program's and the work folder, after `network-online.target`) for review; `--apply` installs it
  with sudo and retires the user unit; `service remove --system --apply` undoes it. The key agent's:
  `sigelo-key-agent install-unit --system --store-plain --apply`.
- **The network:** a user unit cannot wait for it; the listener retries the relay by itself, backing off up to 2 min.
- **Locks:** each lock records its pid, the boot id and the pid's start time. One whose process is gone, from an earlier
  boot, or whose pid now runs another process is removed at the next start with one line (`sigelo: removed the stale lock
  … (pid N: written before this machine restarted)`). A live holder is waited for 5 s, then named: `still held after 5 s
  by pid N, running since …`; nothing asks you to delete a file, except a lock of this boot from an older release.

## One process per identity file

While `watch` or `ui` (the page) runs on a file (`<identity>.ui.pid`), it is the only process logged
in to the relay as that identity. Beside a watcher, `inbox` reads what it received, `send`,
`send-file` and `reply` queue for it (it sends them within seconds), `accept`, `invite`, the home-group
verbs and a seat's `device cluster failover`, `device cluster hooks` and `device revoke` are asked of it (`<identity>.ui.ask/`: it runs them on its session and answers; never kill it to run them), `group join`
kicks it, and `forget` and `enrol` refuse (exit 1, `busy`); beside a page, all of them refuse. The MCP tools follow the same rule.
The file is the owner however it is named: `watch --operator` (ENROL.md) and `send --identity
~/.config/sigelo/me.local.json` meet at the same lock. On `busy`: stop the watcher or page, or let it
do the work (its hooks, `send`, `reply`); a second process that must log in itself needs its own
identity, a named profile (`--identity ~/.config/moadim/sigelo.<name>.local.json`, MCP `identity`).
A lock whose pid runs no sigelo process (pid 1 or this process after a container restart, any other program on Linux) is stale: the next watcher, host or page takes it over, one line `stale lock from pid N taken over`. A lock written on another host or in a container (its second line: host, boot id, pid namespace) is never stale here: refused, `held by a process on another host or boot`.
Verbs that write the file (`rotate`, `attest`, `adopt`, `keys wrap`…) refuse beside it (`identity_in_use`, exit 4). Only such a file is guarded: `me.local.json` (`--operator`) and `release.local.json` are not, unless one runs.
A watcher or host takes up a file whose chain extends its own, or leaves it at a recovery (`identity reloaded: head <did>`; contacts get the chain); anything else: kept, one line.
A watcher runs for days: keep its key in the keychain or the key agent ([KEYS.md](KEYS.md)).
A cluster worker's standby node ([CLUSTER.md](CLUSTER.md#one-did-on-several-nodes-opt-in)): `watch` runs on the node's own file, reads the seat's mirror, sends through the seat; hooks only on the node the list names.
It stays connected to every relay a contact was paired on (`invite --relay`, `accept --relay`), not only `SIGELO_RELAY`.
It runs home groups ([GROUPS-REFERENCE.md](GROUPS-REFERENCE.md#beside-a-watcher-or-host)): their relays, the admin's approvals and renewals, the messages.
It handles links by code (LINKS.md): the operator's introductions complete while it runs; no hook sees them.
Anyone else's introduction (unless that contact is quiet here) → `--on-notice` with `{type: "link", id, from,
name, peer, peer_name, purpose, note}`; `links accept <id>` beside it is carried out by the watcher.
SIGINT or SIGTERM: exit 0. Exit 1: refused (another watcher or page); 2: usage or no identity; 20: handed over (parked).
