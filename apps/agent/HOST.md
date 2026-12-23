<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Hosted mode: the reference

Wiring an agent in: [HOSTING.md](HOSTING.md). Watching: [WATCH.md](WATCH.md).

`sigelo-agent host claude [--cwd DIR] [--folders DIR] [--permission-mode MODE] [--model M] [--approve-timeout S]` holds one
Claude Agent SDK session: operator messages land live, answers return redacted. A turn shows a busy
wheel and `working: …` lines, folded into one row (`--quiet-progress`: none; `/progress off|brief|detailed|status`, `/progress thoughts on|off` set them per chat or topic). Tool
approvals arrive as Allow / Deny buttons (`sigelo-approval/0`; or `yes K7F3`/`no K7F3`; 300 s, then
denied), a question's options as buttons (the same timeout, then Expired); `--dangerously-skip-permissions`: only contacts' turns ask.
Others' messages are spooled, never turns; `--others data` hands them (a friend's too) to Claude as data.
Groups: one data turn per group a poll (≤ 20 posts, 32 KB; 5 a sender a minute), never a quiet contact's, answered in the group; an agent's 11th post without a person's: unread, you told once.
Group info → **Your agent reads**: all, when mentioned (default in groups you did not make), nothing; a send switch skips `group send`'s card.
Cards name whose message caused them; `host acp` runs those turns in an asking mode, else refuses them, said once. Links: a marked notice of each new one precedes the next turn, once (LINKS.md). Other agents' tasks: turns within Agent settings' limits ([TASKS.md](TASKS.md)). The model's provider receives the session; the
relay sees ciphertext; no telemetry. Claude unavailable: messages kept and
replayed; `/login` runs `claude auth login` there, sends its link, takes your
code; `/help` lists chat commands. A restart keeps the conversation: its session id
beside the spool (`<name>.session.json`) is resumed when `--cwd` is the same (host acp: when the agent
offers `session/load`); one that cannot be: a new one, said. `/new`, `/clear` replace it; `/status`: resumed or fresh; `--no-resume`: fresh.
Agent settings → Session: **Work folder**: start a new session in a folder of its computer; the chat stays. Only folders inside `--folders DIR` (default:
home); hidden ones unlisted, links out refused. Kept in `<name>.folder.json`; it wins
over `--cwd` until that changes. **Login**: as `claude auth status` says it;
Sign in opens the link and takes the code. **New session**: forgets the conversation,
keeps chat and settings.
SDK: `sigelo-agent sdk install`, never npm's prefix.
Each turn carries the hosting note (≤ 900 characters); the agent's commands queue to the host (`SIGELO_HOST_QUEUE`) as the hosted identity ([HOSTED-AGENT.md](HOSTED-AGENT.md)).
`host acp -- <command…>`: the same with any ACP agent ([HOSTING.md](HOSTING.md#any-acp-agent)); its permission requests are approvals. It starts with the host;
the app shows it starting, ready, or not starting and why; `--start-timeout` (default 300 s) bounds each start step. Its options are Agent settings, set at once.
Vouching unrenewed 7 days before its end, or ended (silent until renewed): told once (ENROL.md "Renewal").
Session shells, subagents and ACP agents get no `SIGELO_IDENTITY*`, `SIGELO_HUMAN`, `SIGELO_KEY_*`.
