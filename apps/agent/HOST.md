<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Hosted mode: the reference

Wiring an agent in: [HOSTING.md](HOSTING.md). Watching: [WATCH.md](WATCH.md).

`sigelo-agent host claude [--cwd DIR] [--folders DIR] [--permission-mode MODE] [--model M] [--approve-timeout S]` holds one
Claude Agent SDK session: operator messages land live, one turn at a time, answers return redacted. A turn shows a busy
wheel and `working: …` lines, folded into one row (`--quiet-progress`: none; `/progress off|brief|detailed|status`, `/progress thoughts on|off` set them per chat or topic). Tool
approvals arrive as Allow / Deny buttons (`sigelo-approval/0`; or `yes K7F3`/`no K7F3`; 300 s, then
denied), a question's options as buttons (the same timeout, then Expired); `--dangerously-skip-permissions`: only contacts' turns ask.
Others' messages are spooled, never turns; `--others data` hands them to Claude as data.
Groups: a turn per group (≤ 20 posts, 32 KB; 5 a sender a minute), never a quiet contact's; an agent's posts in a row without a person's: past your home group's brake (off: none), else 10, withheld, both told.
Its self-started turns (background work): folded rows, unless Agent settings say send.
In home groups you own or admin, your post is your turn; a member's is data, its tools cards; the host posts answers.
Agent settings → In groups: **reads**, **answers** (by itself; elsewhere ask me first) and the send switch.
Cards name whose message caused them; `host acp` runs those turns in an asking mode, else refuses them, said once. Links: a notice before the next turn, once (LINKS.md). Other agents' tasks: turns within Agent settings' limits ([TASKS.md](TASKS.md)). The model's provider receives the session; the
relay sees ciphertext; no telemetry. Claude unavailable: messages kept and
replayed; `/login` runs `claude auth login` there, sends its link, takes your
code. A restart keeps the conversation: its session id
beside the spool (`<name>.session.json`) is resumed when `--cwd` is the same (host acp: when the agent
offers `session/load`); else fresh, said. `/new`, `/clear` replace it; `/status`: resumed or fresh; `--no-resume`: fresh.
Agent settings → Session: **Work folder**: a new session in another folder. Only folders inside `--folders DIR` (default:
home); hidden ones unlisted, links out refused. Kept in `<name>.folder.json`; it wins
over `--cwd` until that changes. **Login**: `claude auth status`;
Sign in. **New session**: a fresh conversation, same chat.
SDK: `sigelo-agent sdk install`, never npm's prefix.
Each turn carries the hosting note (≤ 900 characters); the agent's commands queue to the host (`SIGELO_HOST_QUEUE`) as the hosted identity ([HOSTED-AGENT.md](HOSTED-AGENT.md)).
`host acp -- <command…>`: the same with any ACP agent ([HOSTING.md](HOSTING.md#any-acp-agent)); its permission requests are approvals. It starts with the host;
the app shows its state and why; `--start-timeout` (default 300 s) bounds each start step. Its options are Agent settings, set at once.
Vouching ending in 7 days, or ended: told once (ENROL.md "Renewal").
Session shells, subagents and ACP agents get no `SIGELO_IDENTITY*`, `SIGELO_HUMAN`, `SIGELO_KEY_*`, wallet credentials ([HOSTING.md](HOSTING.md#what-the-agent-can-do)); naming the hosted identity there: refused.
