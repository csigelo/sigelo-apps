<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Hosted mode: the reference

The commands: [README.md](README.md#hosted-mode). Watching and spooling: [WATCH.md](WATCH.md).

`sigelo-agent host claude [--cwd DIR] [--folders DIR] [--permission-mode MODE] [--model M] [--approve-timeout S]` holds one
Claude Agent SDK session: operator messages land live, answers go back redacted. A turn shows a busy
wheel and up to eight `working: …` lines (`--quiet-progress`: none). Tool
approvals arrive as Allow / Deny buttons (`sigelo-approval/0`; typed `yes K7F3`/`no K7F3` work; 300 s, then
denied), a question's options as buttons; `--dangerously-skip-permissions`: none.
Others' messages are spooled, never a turn; `--others data` hands them (and own contacts' in your
groups) to Claude as marked data. The model's provider receives the session (messages, tool output, files read); the
relay sees ciphertext; no telemetry. Claude unavailable (no SDK, failing, login expired): messages are kept and
replayed; `/login` relays the sign-in link; `/help` lists chat commands. The conversation survives a host restart: the SDK
session id is kept beside the spool (`<name>.session.json`, 0600) and resumed when `--cwd` is the same ("Back. Same conversation.";
one that cannot be resumed: a new one, said); `/new` and `/clear` replace it, `/status` says resumed or fresh, `--no-resume` starts fresh.
The app's Agent settings → Session has three controls. **Work folder**: browse the folders on its computer (Up, a folder,
Use this folder) and start a new session there; the chat stays. Only folders inside `--folders DIR` (default: the host user's
home); hidden folders are not listed, links out of it are refused. The choice is kept in `<name>.folder.json` beside the spool
and wins over `--cwd` until the unit's `--cwd` itself changes. **Login**: signed in as the account `claude auth status` names,
not signed in, not known, or signing in; Sign in opens the link and takes the code. **New session**: forgets the conversation,
keeps the chat and settings; it waits for a running turn. A rename of the agent in the app reaches the host too: its own lines
use that name from then on, kept in `<name>.settings.json` beside the spool.
Service: `service install --host claude`, one unit per identity.
SDK: `sigelo-agent sdk install` (checked; skipped by npm: `~/.local/share/sigelo-agent/sdk`).
`host acp -- <command…>`: the same with any ACP agent; its permission requests are approvals.
Session shells, subagents and ACP agents get no `SIGELO_IDENTITY*`, `SIGELO_HUMAN`, `SIGELO_KEY_*`.
