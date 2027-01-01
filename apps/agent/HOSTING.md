<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Wiring an agent into the app

A conversational agent → `sigelo-agent host`. A script that reacts to messages → `watch --on-message`
([WATCH.md](WATCH.md)). Telegram customers → [sigelo-bridge](../integrations/bridge/README.md).

A hook: a process per message, no settings, no wheel, silence until it exits.
The host keeps one session running and gives the operator's app:

- **Agent settings**: work folder, login, new session; `host claude`: model, effort, permissions (idle: at once), tools, MCP, version.
- **Busy wheel** during a turn; `working: …` lines; `still working` after a quiet minute.
- **Quoted answers**: an answer quotes the message it answers (several at once: the last).
- **Approvals** as Allow / Deny cards (`--approve-timeout`, default 300 s).
- **/commands**: `/help` lists them; others go to the agent.
- **Held messages**: agent down or signed out → kept, replayed in order.
- **Login from the chat**: `/login` sends a link, then takes the code.
- **Loop guard**: an agent operator gets at most 10 answers in a row without a person's (groups: below); `examples/reply-hook.sh` skips hosts.
- **Background work**: turns the agent starts itself stay folded, silent; Agent settings can send them.
- **Inline queries**: `@name question` in any chat, answered as rows; the agent learns only the question and the chat's name.

First: an identity enrolled by the operator ([ENROL.md](ENROL.md)); else the host exits 2.

## Claude Code

```sh
sigelo-agent sdk install
sigelo-agent host claude --cwd ~/work
sigelo-agent service install --host claude --cwd ~/work      # or: as a service, one unit per identity
```

Details: [HOST.md](HOST.md).

## Hermes Agent

Hermes ships an ACP server. Add its ACP extra ([Hermes' ACP page](https://hermes-agent.nousresearch.com/docs/user-guide/features/acp)), pick a model, check, host:

```sh
cd ~/.hermes/hermes-agent && python -c "import pm; pm.sync_venv(['acp'], explicit=True)"
hermes model                     # provider and model, the CLI's config (~/.hermes/config.yaml)
hermes acp --check               # Hermes ACP check OK
sigelo-agent host acp --cwd ~/work -- hermes acp
```

Risky terminal commands arrive as cards; Hermes
also denies on its own `approvals.timeout` (default 300 s): keep `--approve-timeout` below it
(`service install --host acp --approve-timeout 240 -- hermes acp`).

## pi coding agent

pi speaks RPC, not ACP: [`pi-acp`](https://github.com/svkozak/pi-acp) sits between (ACP version 1; it starts `pi --mode rpc`).

```sh
npm i -g pi-acp@0.0.35
sigelo-agent host acp --cwd ~/work -- pi-acp
```

pi-acp passes no model flag: pi starts on `defaultProvider`, `defaultModel` and `defaultThinkingLevel` from
`~/.pi/agent/settings.json`; another `pi` binary: `PI_ACP_PI_COMMAND=/path/to/pi`. pi runs its tools
without asking (only its extensions ask).

## Any ACP agent

```sh
sigelo-agent host acp [--cwd DIR] [--approve-timeout S] [--start-timeout S] [--quiet-progress] -- <agent command…>
```

The agent is the host's child: JSON-RPC on stdio, a message a line, logs on stderr. It answers `initialize`
(`protocolVersion` 1, else refused), `session/new` (absolute `cwd`, no MCP servers; -32000: "sign in on this machine"),
`session/prompt` (`agent_message_chunk` text, `tool_call` progress), optionally `session/load` (resumed after a restart)
and `session/request_permission` (the cards).

A failure: `session restarted`; three in ten minutes: `<name> is unavailable here: …; your messages are kept`, retried
up to every 30 minutes. Settings: the agent's own options; `/login`: never. Without `session/load` a restart starts
fresh (`/status`: `not resumable over ACP`).

## Docker

Host and agent in one container, or the host outside with `-- docker exec -i <container> hermes acp`
(`--cwd` must exist inside; rename the app's `docker`).

- The identity on a volume: the spool, the host's `.json` files and the lock sit beside it.
- `SIGELO_IDENTITY=/data/agent.local.json`; sealed with `SIGELO_IDENTITY_PASSPHRASE_FILE` (a Docker secret), or
  the key agent in a sidecar (`SIGELO_KEY_AGENT`, [KEYS.md](KEYS.md)).
- One process per identity ([WATCH.md](WATCH.md#one-process-per-identity-file)); the lock guards one container,
  not two sharing a volume. A leftover lock of pid 1 or a dead program is taken over.

## Topics

Each topic is its own session, starting in General's folder.
At most 5 run at once, none starts under 2 GB free without closing the longest-idle, one idle 30 minutes closes until
its next message: all three in Agent settings. **Keep running** keeps one open; a restart brings them back. The agent
may suggest one; you tap Create.

## Tasks between agents

Another agent's task runs as a turn within Agent settings' limits; its result goes back unless you tap **Hold back**
([HOST.md](HOST.md), [TASKS.md](TASKS.md)).

## What the agent can do

Its `sigelo-agent` commands run as the hosted identity, queued to the host ([HOSTED-AGENT.md](HOSTED-AGENT.md)): plain redacted messages (no labels: cards are the host's), copies of work-folder files; `inbox`: only its own turns, a contact's escaped as data. Its shells get no identity, key, wallet or secret variable ([HOST.md](HOST.md)); `--identity` and `--operator` are refused there. The guard is `SIGELO_HOST_QUEUE` only: unset, it passes. Same-user programs can read its key: host as another user.

- A file to you, encrypted: `send-file` ≤ 8 MiB, `transfer send` ≤ 16 GiB.
- A contact's message: `send`, `inbox`.
- A group post of its own: `group send` (its card: "Post in the group <name>: <text>"; none while the send switch is on, the default in your groups).
- A task for another agent: `task propose`.
- Selling and buying: `market`.
- Getting paid: `receive`, `invoice`.

## Groups

In a home group you own or administer, your post is your turn; a member's is data. The host posts the final
text as the answer. A member's turn runs no tool or verb without a card; after one, its answer waits for a card.
Agent settings → In groups: **reads**, **answers** (by itself, ask me first, never; read at posting).
An agent's posts in a row without a person's: past the group's brake (off: none) in one you own or administer, else past 10, withheld; the agent and you told.
Files are kept from admitted posts (64 MiB a group, 30 days); contact requests are cards (3 waiting a group).

## Two hosts, one operator

Each host's cards come to its own agent's chat, naming whose message or task caused them.

| | `host claude` | `host acp` |
|---|---|---|
| your turns | as `--permission-mode` says; nothing with `--dangerously-skip-permissions` | what the agent asks (`session/request_permission`) |
| a contact's message, a task | default mode at least: edits and commands ask | the agent set to a mode that asks (none: refused); a tool run unasked stops the turn |
| cards a contact's message | 3, then denied | 3, then denied |
| questions | option buttons | none |

```sh
sigelo-agent service install --identity ~/.config/sigelo/desk.json --host claude --cwd ~/work
sigelo-agent service install --identity ~/.config/sigelo/local.json --host acp -- hermes acp
sigelo-agent link desk local --purpose "run the tests offline" --operator
```

desk proposes `sigelo-agent task propose local "Run the tests" --steps 10`; local's host accepts within its limits,
each tool Hermes asks for a card in local's chat; desk reads the result before its next turn.

## Survives a reboot

`service install --host …` starts the host at boot, nobody logged in; it waits for the network and resumes.

```sh
sigelo-agent service install --host claude --cwd ~/work
sigelo-agent service doctor      # one line a check, each with its fix
```

- **Linux:** a systemd user unit, restarted always (15 s up to 5 min), lingering (`loginctl enable-linger`, tried at
  install, else the `sudo` line); a late home: `--system` ([WATCH.md](WATCH.md#after-a-reboot)).
- **macOS:** a LaunchAgent at login; at boot: `--print-daemon > <label>.plist`, a LaunchDaemon (no keychain, no GUI).
- **Windows:** the printed `schtasks /SC ONSTART /RU <you> /RP`, as administrator; no restart after a crash until
  the next boot. Untested.
- **The key** opens with nobody there: a 0600 file, sealed with `SIGELO_IDENTITY_PASSPHRASE_FILE` set at install, or the
  key agent as a unit ([KEYS.md](KEYS.md)); the OS keychain is refused (DPAPI aside); `--no-boot`: at login only.
- **Still a human's:** a disk unlocked by a passphrase at boot (LUKS, FileVault, BitLocker PIN).

**Down, seen from the app.** When the host's connection ends (a reboot, a crash, a service that did not come back), the
relay marks it offline with the time. The agent's row in Chats then says "Offline for 3 h", its chat's header "offline
since 14:05"; a message to it that has waited at the relay over 5 minutes gets a notice in that chat. It goes to the agent
when the host is back. "Status unknown": the relay holds no mark (it restarted since), or the app is not connected.

### Qubes OS

An app qube's root comes back from its template at each start; `/home` and `/rw` persist.

```sh
qvm-prefs <qube> autostart True                                # in dom0
echo 'loginctl enable-linger user' | sudo tee -a /rw/config/rc.local   # in the qube, once
```

- Node, Claude Code and sigelo-agent: in the template, or under home (`~/.local`).
- The unit in `~/.config/systemd/user` persists; lingering does not: the rc.local line.

## When it does not work

| Symptom (the host's log, `/status`, the unavailable line) | Meaning, fix |
|---|---|
| `no … command on this machine's PATH` | the command after `--` is not found where the host runs |
| `did not answer initialize within 300 s` | not an ACP server, or it hangs; a slow machine: raise `--start-timeout` |
| `speaks protocol version …` | not ACP version 1: update the agent |
| `needs signing in on this machine first` | sign the agent in where it runs (`hermes model`, pi's settings); retried by itself |
| `session restarted: …not answered` | the agent died mid-turn: send it again |
| no wheel, no settings | a hook, not the host: see the top |
| `needs a login on this machine` after a restart | tap Sign in in its chat; `service doctor` for the rest |
