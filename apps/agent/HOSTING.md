<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Wiring an agent into the app

A conversational agent → `sigelo-agent host`. A script that reacts to messages → `watch --on-message`
([WATCH.md](WATCH.md)). Telegram customers → [sigelo-bridge](../integrations/bridge/README.md).

A hook starts a fresh process per message: no settings, no wheel, no progress, silence until it exits.
The host keeps one agent session running and gives the operator's app:

- **Agent settings**: work folder, login, new session (model, effort and permissions: `host claude` only).
- **Busy wheel** while a turn runs, `working: …` lines as tools run, `still working` after a quiet minute.
- **Approvals** as Allow / Deny cards (300 s, then denied; `--approve-timeout`).
- **Liveness**: `/status` answers at once, mid-turn too (session age, running or idle, queued messages).
- **/commands**: `/help` lists them; unknown ones go to the agent as typed.
- **Held messages**: agent down or signed out → kept, replayed in order once it is back.

Before any recipe: an identity enrolled by the operator ([ENROL.md](ENROL.md)); without one the host
exits 2 (`has no operator … enrol it first`).

## Claude Code

```sh
sigelo-agent sdk install
sigelo-agent host claude --cwd ~/work
sigelo-agent service install --host claude --cwd ~/work      # or: as a service, one unit per identity
```

Expect `hosting a Claude session for …`; the app gets every setting. Signed out: `/login` from the app.
Details: [HOST.md](HOST.md).

## Hermes Agent

Hermes ships an ACP server. Add its ACP extra ([Hermes' ACP page](https://hermes-agent.nousresearch.com/docs/user-guide/features/acp)), pick a model, check, host:

```sh
cd ~/.hermes/hermes-agent && python -c "import pm; pm.sync_venv(['acp'], explicit=True)"
hermes model                     # provider and model, the CLI's config (~/.hermes/config.yaml)
hermes acp --check               # Hermes ACP check OK
sigelo-agent host acp --cwd ~/work -- hermes acp
```

Expect `hosting an ACP agent (hermes acp) …`. Risky terminal commands arrive as approval cards; Hermes
also denies on its own `approvals.timeout` (default 300 s): keep `--approve-timeout` below it.

## pi coding agent

pi speaks RPC, not ACP: [`pi-acp`](https://github.com/svkozak/pi-acp) sits between (ACP version 1; it starts `pi --mode rpc`).

```sh
npm i -g pi-acp@0.0.35
sigelo-agent host acp --cwd ~/work -- pi-acp
```

pi-acp passes no model flag: pi starts on `defaultProvider`, `defaultModel` and `defaultThinkingLevel` from
`~/.pi/agent/settings.json`; another `pi` binary: `PI_ACP_PI_COMMAND=/path/to/pi`. pi runs its tools
without asking (only its extensions ask): few or no cards; its container is the boundary. No model configured: the host says
`needs signing in on this machine first`.

## Any ACP agent

```sh
sigelo-agent host acp [--cwd DIR] [--approve-timeout S] [--start-timeout S] [--quiet-progress] -- <agent command…>
```

The agent runs as the host's child, JSON-RPC on its stdio, one message a line, logs on stderr. It must answer:

- `initialize` with `protocolVersion` 1 (another version: refused, said);
- `session/new` (absolute `cwd`, no MCP servers); error -32000 means "sign in on this machine";
- optionally `session/load` (`loadSession` at `initialize`): the conversation resumed after a host restart;
- `session/prompt`, streaming `agent_message_chunk` text and `tool_call` updates (the progress lines);
- optionally `session/request_permission`: the approval cards.

Not offered: `fs/*`, `terminal/*` (answered -32601); the agent uses its own tools. A failure: the
operator reads `session restarted`; three within ten minutes: `<name> is unavailable here: …; your
messages are kept`, tried again from a minute up to every 30. Settings: the agent's own options, else
greyed; `/login`: never. A host restart resumes the conversation when the agent offers `session/load`
(`Back. Same conversation.`; its replayed history is not resent); otherwise it starts fresh and `/status`
says `not resumable over ACP`. Each start step may take `--start-timeout` (default 300 s).

## Docker

The host and the agent run in one container (the agent is its child), or the host outside with
`-- docker exec -i <container> hermes acp` (the `--cwd` path must exist inside too; the app shows it
as `docker`: rename it there).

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

## When it does not work

| Symptom (the host's log, `/status`, the unavailable line) | Meaning, fix |
|---|---|
| `no … command on this machine's PATH` | the command after `--` is not found where the host runs |
| `did not answer initialize within 300 s` | not an ACP server, or it hangs while starting; a slow `session/new` (busy machine): raise `--start-timeout` |
| `Started a new conversation (the old one could not be resumed)` | the agent lost the kept session: a new one runs |
| `speaks protocol version …` | the agent is not on ACP version 1: update it |
| `needs signing in on this machine first` | sign the agent in where it runs (`hermes model`, pi's settings); retried by itself |
| `login expired on this machine` | same; messages held meanwhile |
| a long silence | slow local model: the wheel turns while the turn runs, no time limit; `/status` says `a turn`; new messages queue |
| `session restarted: your last message was not answered` | the agent died mid-turn: send it again |
| no wheel, no settings | a hook, not the host: see the top |
