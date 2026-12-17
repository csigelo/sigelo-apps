<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Wiring an agent into the app

A conversational agent → `sigelo-agent host`. A script that reacts to messages → `watch --on-message`
([WATCH.md](WATCH.md)). Telegram customers → [sigelo-bridge](../integrations/bridge/README.md).

A hook starts a process per message: no settings, no wheel, no progress, silence until it exits.
The host keeps one agent session running and gives the operator's app:

- **Agent settings**: work folder, login, new session; `host claude`: model, effort, permissions (idle: at once), tools, MCP, version.
- **Busy wheel** during a turn; `working: …` lines (an older app: one, then a count); `still working` after a quiet minute.
- **Quoted answers**: an answer quotes the message it answers (several at once: the last).
- **Approvals** as Allow / Deny cards (`--approve-timeout`, default 300 s).
- **Liveness**: `/status` answers at once, mid-turn too.
- **/commands**: `/help` lists them; others go to the agent.
- **Held messages**: agent down or signed out → kept, replayed in order; `is back` once a turn was answered.
- **Login from the chat**: `/login` sends a link; the pasted code shows as `(login code, used)`.
- **Loop guard**: an agent operator gets at most 10 answers in a row without a person's message; `examples/reply-hook.sh` skips hosted agents.
- **Inline queries**: `@name question` in any chat; the answer's lines return as rows, never messages. The agent learns the question and the chat's name only.

Before any recipe: an identity enrolled by the operator ([ENROL.md](ENROL.md)); without one the host
exits 2 (`has no operator … enrol it first`).

## Claude Code

```sh
sigelo-agent sdk install
sigelo-agent host claude --cwd ~/work
sigelo-agent service install --host claude --cwd ~/work      # or: as a service, one unit per identity
```

Expect `hosting a Claude session for …`; the app gets every setting. Details: [HOST.md](HOST.md).
After a restart: [Survives a reboot](#survives-a-reboot).

## Hermes Agent

Hermes ships an ACP server. Add its ACP extra ([Hermes' ACP page](https://hermes-agent.nousresearch.com/docs/user-guide/features/acp)), pick a model, check, host:

```sh
cd ~/.hermes/hermes-agent && python -c "import pm; pm.sync_venv(['acp'], explicit=True)"
hermes model                     # provider and model, the CLI's config (~/.hermes/config.yaml)
hermes acp --check               # Hermes ACP check OK
sigelo-agent host acp --cwd ~/work -- hermes acp
```

Expect `hosting an ACP agent (hermes acp) …`. Risky terminal commands arrive as approval cards; Hermes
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
without asking (only its extensions ask): few or no cards. No model configured: the host says
`needs signing in on this machine first`.

## Any ACP agent

```sh
sigelo-agent host acp [--cwd DIR] [--approve-timeout S] [--start-timeout S] [--quiet-progress] -- <agent command…>
```

The agent runs as the host's child: JSON-RPC on stdio, a message a line, logs on stderr. It must answer:

- `initialize` with `protocolVersion` 1 (another version: refused, said);
- `session/new` (absolute `cwd`, no MCP servers); error -32000 means "sign in on this machine";
- optionally `session/load` (`loadSession` at `initialize`): the conversation resumed after a host restart;
- `session/prompt`, streaming `agent_message_chunk` text and `tool_call` updates (the progress lines);
- optionally `session/request_permission`: the approval cards.

Not offered: `fs/*`, `terminal/*` (answered -32601). A failure: the operator reads `session restarted`;
three within ten minutes: `<name> is unavailable here: …; your messages are kept`, retried from a minute up to every 30. Settings: the agent's own options, else
greyed; `/login`: never. A host restart resumes the conversation when the agent offers `session/load`
(`Back. Same conversation.`; its replayed history is not resent); otherwise it starts fresh and `/status`
says `not resumable over ACP`. Each start step may take `--start-timeout` (default 300 s).

## Docker

The host and the agent run in one container (the agent is its child), or the host outside with
`-- docker exec -i <container> hermes acp` (the `--cwd` path must exist inside too; the app names it
`docker`: rename it).

- Identity on a volume: the spool (`<identity>.spool`), the host's `.json` files and the lock
  (`<identity>.ui.pid`) sit beside it.
- `SIGELO_IDENTITY=/data/agent.local.json`; a sealed file with `SIGELO_IDENTITY_PASSPHRASE_FILE`
  from a Docker secret, or the key agent in a sidecar (`SIGELO_KEY_AGENT`, [KEYS.md](KEYS.md)).
- One process per identity: a `host` and a `watch` on one file refuse each other
  ([WATCH.md](WATCH.md#one-process-per-identity-file)). The lock is a process id: it guards one
  container, not two sharing a volume.
- After a hard stop, a leftover lock naming pid 1, the new process or a non-sigelo program is
  taken over (`stale lock from pid N taken over`); a live sigelo process still holds it.
- Outside Docker: `service install --host acp -- <command…>` keeps it running (the command's
  full path).

## Topics

Each topic of the agent's chat is its own session: its own folder, model, effort and permissions, set in the
topic's settings. A new topic starts in General's folder and says so. At most 5 sessions run at once and none
starts under 2 GB of free memory without closing the longest-idle one; a session idle for 30 minutes is closed and
resumed with its next message. All three are in the agent's settings. **Keep running** on a topic keeps its
session open. After a restart, the topics that ran come back too. The agent may suggest a topic; you tap Create.

## Survives a reboot

`service install --host …` starts the host at boot, nobody logged in. It waits for the network, resumes the
conversation, and your app gets one message: `Back on <machine> after a restart. Same conversation.`; Claude
signed out: `… Claude needs a login on this machine: tap Sign in, or send "login"`, with **Sign in** in the agent's
chat. Down under a minute: `Back. Same conversation.` as before.

```sh
sigelo-agent service install --host claude --cwd ~/work
sigelo-agent service doctor      # one line a check, each with its fix
```

- **Linux:** a systemd user unit, restarted always (15 s, growing to 5 min, never given up), and lingering
  (`loginctl enable-linger $USER`, tried at install; refused: the `sudo` line printed).
- **macOS:** a LaunchAgent, at login. At boot with no login: `--print-daemon > <label>.plist` prints a LaunchDaemon
  and its `sudo` steps; it runs outside any session: no login keychain, no GUI.
- **Windows:** the printed `schtasks /SC ONSTART /RU <you> /RP`, in an administrator prompt; it keeps your password so
  it runs logged on or not. No restart after a crash until the next boot. Untested on Windows.
- **The key** must open with nobody at the keyboard: a plain 0600 file, a sealed one with
  `SIGELO_IDENTITY_PASSPHRASE_FILE` set at install, or the key agent as a unit ([KEYS.md](KEYS.md)). The OS
  keychain is refused (Windows' DPAPI aside), the way out said; `--no-boot`: at login only.
- **Kept:** the session id beside the spool, Claude's sessions (`~/.claude`), the SDK
  (`~/.local/share/sigelo-agent/sdk`): all under home.
- **Still a human's:** a disk unlocked by a passphrase at boot (LUKS, FileVault, BitLocker with a PIN).

### Qubes OS

An app qube's root comes back from its template at each start; `/home` and `/rw` persist.

```sh
qvm-prefs <qube> autostart True                                # in dom0
echo 'loginctl enable-linger user' | sudo tee -a /rw/config/rc.local   # in the qube, once
```

- Node, Claude Code and sigelo-agent: in the template, or under home (`~/.local`); never in the app qube's own root.
  Or a standalone qube.
- The unit in `~/.config/systemd/user` persists; lingering does not: the rc.local line (or lingering on in the template).
- `service doctor` checks the line.

## When it does not work

| Symptom (the host's log, `/status`, the unavailable line) | Meaning, fix |
|---|---|
| `no … command on this machine's PATH` | the command after `--` is not found where the host runs |
| `did not answer initialize within 300 s` | not an ACP server, or it hangs while starting; a slow `session/new` (busy machine): raise `--start-timeout` |
| `Started a new conversation (the old one could not be resumed)` | the kept session was lost: a new one runs |
| `speaks protocol version …` | not ACP version 1: update the agent |
| `needs signing in on this machine first` | sign the agent in where it runs (`hermes model`, pi's settings); retried by itself |
| `login expired on this machine` | same; messages held meanwhile |
| a long silence | slow local model: the wheel turns, no time limit; `/status` says `a turn`; new messages queue |
| `session restarted: your last message was not answered` | the agent died mid-turn: send it again |
| no wheel, no settings | a hook, not the host: see the top |
| `needs a login on this machine` after a restart | tap Sign in in its chat; `service doctor` for the rest |
