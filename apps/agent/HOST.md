<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Hosted mode: the reference

Wiring an agent in: [HOSTING.md](HOSTING.md). Watching: [WATCH.md](WATCH.md).

`sigelo-agent host claude [--cwd DIR] [--folders DIR] [--permission-mode MODE] [--model M] [--approve-timeout S]` holds one
Claude Agent SDK session: operator messages land live, answers return redacted. A turn shows a busy
wheel and `working: …` lines, folded into one row (an older app: one, then a count) (`--quiet-progress`: none; `/progress off|brief|detailed|status` (and `/progress thoughts on|off` at detailed) switches them for the chat or topic it is sent in, General's kept in `<name>.settings.json`, a topic's in `<name>.sessions.json`). Tool
approvals arrive as Allow / Deny buttons (`sigelo-approval/0`; or `yes K7F3`/`no K7F3`; 300 s, then
denied), a question's options as buttons; `--dangerously-skip-permissions`: only contacts' turns ask.
Others' messages are spooled, never turns; `--others data` hands them (a friend's too) to Claude as marked data.
Groups: one turn per group a poll (≤ 20), as data, never a quiet contact's, kept while down; the answer not in your chat.
Group info → **Your agent reads**: all, when mentioned, nothing. Links: a marked notice of each new one precedes the next turn, once (LINKS.md). The model's provider receives the session (messages, tool output, files read); the
relay sees ciphertext; no telemetry. Claude unavailable (no SDK, failing, login expired): messages kept and
replayed; `/login` runs `claude auth login` there, sends its link, takes your
code; `/help` lists chat commands. A host restart keeps the conversation: its session id
is kept beside the spool (`<name>.session.json`, 0600) and resumed when `--cwd` is the same (host acp: when the agent
offers `session/load`); one that cannot be: a new one, said. `/new`, `/clear` replace it; `/status` says resumed or fresh; `--no-resume`: fresh.
Agent settings → Session: **Work folder**: browse its computer's folders, start a new session there; the chat stays. Only folders inside `--folders DIR` (default:
home); hidden ones unlisted, links out refused. Kept in `<name>.folder.json`; it wins
over `--cwd` until that changes. **Login**: as `claude auth status` says it;
Sign in opens the link and takes the code. **New session**: forgets the conversation,
keeps chat and settings; waits for a running turn. An app rename names its lines.
Service: `service install --host claude|acp [-- <command…>]`, one unit per identity.
SDK: `sigelo-agent sdk install` puts it in `~/.local/share/sigelo-agent/sdk`, never npm's prefix (an older one damaged
it: `npm i -g sigelo-agent@<v>` restores it).
`host acp -- <command…>`: the same with any ACP agent ([HOSTING.md](HOSTING.md#any-acp-agent)); its permission requests are approvals. It starts with the host;
the app shows it starting, ready, or not starting and why; `--start-timeout` (default 300 s) bounds each start step. Its options (model, effort, …) are Agent settings, set at once.
Session shells, subagents and ACP agents get no `SIGELO_IDENTITY*`, `SIGELO_HUMAN`, `SIGELO_KEY_*`.
