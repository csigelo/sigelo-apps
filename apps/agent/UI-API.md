<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# `sigelo-agent ui`: the page's JSON API

`sigelo-agent ui` serves one person's page on `127.0.0.1`, a random port, and prints
`http://127.0.0.1:<port>/#t=<token>` (128 bits, hex). The page (`ui.html`, `ui.js`, `ui.css`) speaks
only this API, so a phone shell can replace it.

- **Every `/api/` call** sends `X-Sigelo-Token: <token>`; else `403`. No cookies.
- **`Host`** must be `127.0.0.1:<port>` or `localhost:<port>`; else `403` (DNS rebinding).
- **Writes** are `POST` with `Content-Type: application/json` and `Origin: http://<that host>`;
  else `403`. Preflights are never granted.
- **Errors:** `{"error": {"check", "message", "long"?}}`; `400` bad input, `404` unknown, `409` refused
  (`check` is the carrier's code: `park_unknown`, `code_expired`, `mailbox_taken`, `rate`, …). `long`: a
  short code was spent and failed; accept this long code instead.
- **Strings** are JSON-escaped for C1 and bidi controls; the page shows them by `textContent`.
- **Bodies:** at most 256 KiB a route, else `413 body`; `POST /api/market/assets` takes the base64 of 2 MiB, of 64 MiB
  with `digital: true` (plus 64 KiB of JSON), read into one buffer, its `data` never copied as a second text ("Market").

Identity: `$SIGELO_HUMAN`, else `~/.config/sigelo/me.local.json`, the root identity of your 25 words, made
once by `sigelo-agent keeper --from-words` (ENROL.md); refused inside the agents' directory. Beside it, 0600:
`.history.jsonl` (what the carrier's `inbox()` hands over: messages, pairing events), `.ui.json` (tags, words checked, read marks, seen receipts sent, settings), `.pictures/` (0700, one file 0600 per picture: "Pictures"),
`.ui.pid` (one page or `watch` per file, the only process logged in as it: beside a page every CLI verb and
MCP tool that would log in refuses, `busy`; WATCH.md). **Known limitation:** history and `.ui.json` are plaintext (0600) until the
keychain unlock (K2); "clear" (`POST /api/history/clear`) is the only mitigation (THREAT-MODEL §3.9).

## Routes

| Route | Body / query | Answer |
|---|---|---|
| `GET /api/state` | `since=<seq>` | `{seq, now, me, groups: {mine, contacts}, chats, archive, saved, pending: {invites, paired, blocked_used, answers, failed, public}, events, introductions, transfers, enrol_words, standby, presence_note}` (`presence_note`: `[{did, name}]` once after the calls switch's upgrade, else null: "Calls") (`blocked_used`: `[{id, name, did}]`, codes of mine a contact I blocked used, nothing paired; `failed` holds `pairing_failed` and a public code's reply refused for its four words, `code: "words"`) (`archive`: `{chats, unread}`, the Archive's entry: "Topics") (`saved`: `{did, name, last, count, pinned}`, the chat with yourself: "Saved messages") (`standby`: a standby page's `{seat, waiting}`, else null: "Standby" below) (`transfers`: `{asked, active}`, null where the host moves no files; `enrol_words`: `[{id, name}]`, this page's enrolments whose four words wait for the human, shown on every tab) |
| `GET /api/me` | | `{did, original, words, chain, identity_file, recovery: "set"\|"none", key: "file", relay, retention_days, erase, restored?}`; `restored` `{on, keeper, seat: "here"\|"elsewhere"\|null, created?}` when the identity comes from the 25 words and its keeper file has the day it was made (Me: "Restored from seed on …"); `created: true` when the words were made on this device (keeper `made: "here"`; Me: "Created on …; the 25 words are on your paper"); `words`: four words naming `original` (apps/contact/short.mjs `didWords`, a label for the apps' profile list, not a check) |
| `POST /api/invite` | `{name?, long?, ttl?, group?, renew?, pow_confirmed?}`, or `{public: true, months?, cap?, open?, name?}` | `{id, name, code, exp, short?, short_exp?, relay, group?, renew?}`: `short` parked 10 min; `short_exp` the relay's clock; `renew` (a short person code): it renews itself ("Renewing codes"); `ttl` with `long`: the long code's life, 3600 to 604800 s (else 24 h); `group`: a group code (a gid of mine, else `404 group_unknown`, `409 group_creator`): whoever pairs through it is added to that group as a person. `public`: a public code ("Public code") → `{id, name, code: sgl2…, short: PUB-…, words, link, exp, relay, cap, open, did, public: true}`; `months` 1, 6 (default) or 12, `cap` 1 to 500 (50); `402 public_pro` without Pro |
| `POST /api/public/approve` | `{id}` | `{approved: true, did, name, fingerprint, queued?}`: a request of `pending.public.requests` paired; `404 request` when gone |
| `POST /api/public/refuse` | `{id}` | `{refused: true, did}`: dropped, the joiner told nothing |
| `POST /api/public/set` | `{id?, paused?, cap?}` | the code's state as in `pending.public`: Pause, Resume, the cap (default: the first code) |
| `POST /api/invite/cancel` | `{id}` or `{code}` (a short code) | `{cancelled: true, unparked?, detail?, public?}`: a public code's id too (Stop for good: Revoke for all, pairings made stay); a short code is cancelled at the relay too (`unparked`; false: an older relay or offline, `detail` says so, it runs out there); a renewing code's series ends |
| `POST /api/accept` | `{code, name?, tier?, pow_confirmed?}` | `{status: "connected", contact: {did, name, fingerprint, pair, tier}}`, or `{status: "waiting"\|"pending", did, detail, exp}`; `tier`: `friend` or `quiet` (own is detected) |
| `POST /api/words` | `{contact, match}` | `true`: `{checked: true}`; `false`: forget and block |
| `POST /api/rename` | `{contact, name}` | `{did, name}`; `409 name_taken` if another live contact has it. An own agent that sent its caps is told: `sigelo-host-set/0 {name}` (Agent settings) |
| `POST /api/tier` | `{contact, tier}` | `{did, name, tier, ours}`: `own`, `friend` or `quiet`, kept until changed |
| `POST /api/kind` | `{contact, kind}` | `{did, kind, kind_set}`: the human's choice of the contact's kind (Chat settings → This is), `person`, `agent` or `desk`; `null` gives it back to the page ("Kinds") |
| `POST /api/presence/note` | | `{ok: true}`: the calls switch's upgrade notice read (`state.presence_note` null from now on) |
| `POST /api/presence` | `{contact, allow}` | `{did, name, presence}`: may it see when I am online (`allow`, `deny`; `own` always, deny `409 presence_own`); the app sets a person's through `POST /api/calls/allow` ("Can call me and see me online"), an agent's here |
| `POST /api/block` | `{contact, on}` | `{did, name, blocked}`: Block (`true`) or Unblock (`false`). Blocked: the carrier drops their messages, files, calls, group invites and pairing answers silently (carrier.mjs "Blocked contacts"); the contact and its chat stay, `blocked: true` in state; a send, a file or a call to them `409 blocked`; on a standby `409 standby` |
| `POST /api/tag` | `{contact, tags: [≤ 8, ≤ 20 chars]}` | `{tags}` |
| `POST /api/forget` | `{contact, files?}` | `{forgotten, offline}`: revoked here for good; `files` as for `history/clear` |
| `POST /api/send` | `{to, text, re?, fwd?, topic?}` or `{to, statement, topic?}` | `to` your own DID: kept in Saved messages, never sent ("Saved messages"). Else the history record (`topic`: sent in that topic, "Topics"; `404 topic`, `409 topic_closed`): `{n, at, kind: "out", did, id, text, status: "sent"\|"queued"\|"refused", code?, detail?, label?}`; `at` taken before it is sealed; `re`: the `n` of a message of this chat it answers, quoted by its label `re/<h>/<s\|r>` (apps/contact/carrier.mjs "Replies"; none: `404 message`); `fwd: true`: a forward, labelled `forwarded` ("Forwards"; not with `re` or a statement, else `400 body`); `statement`: a signed statement's portable text, checked (else `400 statement`), sent labelled `sigelo-statement/0` ("Signed statements") |
| `GET /api/messages` | `contact=<did>&since=<n>&peek=1?&topic=<id>?` | one chat's, General's or a topic's ("Topics"; a topic's line carries `topic_card`), or Saved messages (`contact` your own DID: `saved: true`): `{seq, unread_from, pins, saved?, messages: [{n, dir: "in"\|"out", at, iat, text, label, status, code, detail, link, statement?, photo?, file?, re?, fwd?, approval?, question?, task?, call?}]}` (`fwd: true` on a forward, theirs or mine: "Forwards") (`call` on a call's line: `{id, state, secs}`, "Calls"; `file` on a file, mine or theirs: `{name, size, sha256, via, transfer}`, `via` `relay` (`sigelo-file/0`), `direct`, `tor`, or null (mine: its transfer's `path_used` says); `re` on a reply: `{n, dir, text, media?, topic?}`, the message it answers, `n` null when not found in any chat with this contact (`topic`: found in another of them, its topic id or null for General: an older app answers a topic's message in General), `media` `{kind: photo|voice|file, name}` when it is one; `approval` on a `sigelo-approval/0` message (a hosted agent's, sigelo-agent-host.ts "Approvals"): `{code, tool, summary, exp}`, its text one line, answered by a reply `yes CODE` / `no CODE`; `question` on `sigelo-question/0`: `{question, options?, exp?}` (`exp`: a host since 0.1.27; past it Expired, a late reply to it is told so, never a turn); `task` on a `sigelo-task-card/0` message (a hosted agent's task with another agent, TASKS.md): `{id, role: from|to, peer, title, state, steps?, result?, reason?, check?, at?, hold?}`, its text one line, drawn as a card (`check` `task_cap`, `task_contact_cap` or `task_steps`: refused by the operator's limits, Agent settings); `hold` `{code, exp}` on the card at a task turn's end (state `working`, `result` its first line): one button, Hold back, sends `hold CODE` as a reply until `exp`, a later card of that task or an answer (the result then goes: completed; held: failed, `check` `task_held`); `photo` on a `sigelo-photo/0` message: the preview `{type, data, w, h, sha256, size, name}`, the full file the transfer with that sha256; `link`: `{id, purpose}` on a linked contact's, else null; `iat`: the sender's time of one received, else null; `status` `seen` for mine their receipt covers; `statement` on a `sigelo-statement/0` message: `{valid, by, words, text, iat}` or `{valid: false, check}`), last 200; marks them read and sends a seen receipt when one is due ("Seen receipts"), unless `peek=1` (the app: "Read as seen"); `unread_from`: the `n` of the first one unread before this look (the page opens there, "New messages"), else null; `pins`: this chat's pinned messages, newest pin first, `[{n, dir, at, text, media?}]` ("Pins") |
| `POST /api/read` | `{contact, topic?, upto?}` or `{group, upto?}` | `{chat, moved}` (`chat`: a topic's `did#id`): "Read as seen": the chat's read mark moved to the message seen on the screen (`upto`: a contact's `n`, a group's `mid`; `404 message` when not in it), never back, with the seen receipt when one is due; no `upto`: to the newest ("Mark as read"). `moved` false: it was there already. Scope read, as a look is |
| `GET /api/search` | `q=<text>&contact=<did>?&group=<gid>?&topic=<id>\|general?&limit=<n>?` | `{hits: [{chat, kind: "contact"\|"group", name, n, dir, at, text, snippet, mark, topic?}]}` (a contact's hit names its `topic`, General null; `topic=` with `contact` only: "Topics"), newest first, ≤ `limit` (50; 1–200): a substring of the texts and signed messages here (contacts' and groups', not photos, voice or files), case and accents folded; `n` a group's `mid`; `text` ≤ 1000 chars; `snippet` ≤ 120 around the first hit, `mark` `[from, to]` its place there. Reads only: no carrier call, no read mark, no receipt; `400 query` under 2 characters |
| `GET /api/browse` | `contact=<did>` or `group=<gid>`, `tab=media\|files\|voice\|links\|pinned`, `before=<n>?`, `limit=<n>?`, `topic=<id>\|general?` (a contact's: "Topics"; its items name their `topic`) | `{chat, kind, tab, counts, items, older, skip?}`: one chat's media (photos, picture and video files), other files, voice messages, links (`http`/`https` in texts: `url`, `host`; nothing fetched) and a home group's pins, newest first; `limit` 1 to 500 (media 60, its default too); `older` the `before` for the next page, or null; `counts` every tab this chat has (`pinned`: home groups only); `skip` (files) the sha256 of its photos and voice messages (their transfers are not files). A contact's item as `GET /api/messages` gives it; a group's `{mid, dir, name, at, …}` (a group of contacts: `kept` on mine whose copy the app keeps, a file of mine kept or one received by its transfer, `file.transfer`, in Files). Reads only, as search; a contact's index built at its first look, then kept up to date |
| `POST /api/sync` | `{resume?}` | `{synced: true}`: one round now ("Retry now"); a relay down is dialled at once, past the backoff. `{resume: true}` (back in front): `{resumed: true}`, no round: a session believed up pinged, cut and dialled at once when it does not answer within 3 s; the home groups read again |
| `POST /api/history/clear` | `{contact?, topic?, files?}` (`topic`: that topic's messages only, the topic stays: "Topics") | `{cleared: true, contact?}`: all of it, or one chat's messages; `files` (default `true`): the app's copies of its files go too, `false`: they stay, under Files ("Files of a deleted chat") (Chat settings → Clear this chat; Delete this chat too, which also leaves the chat out of Chats on this device until a message comes or goes or it is opened again: the page's mark, nothing told to the contact) |
| `POST /api/notify` | `{chat, level}` (or `{chat, on}`; a topic's: `{chat: did, topic, level}` or `chat: "did#id"`, "Topics", its level also `default`: its own gone, the contact's again, the app's "Same as <name>") | `{chat, notify, notifications}`: a chat's Notifications (a contact's DID or a group's gid; `404` else): `level` `on` (the default: sound and banner as Settings → Notifications says), `quiet` (no notification, no banner, its count grey and out of the Chats tab's) or `off` (no notification, no banner, no count; its messages still received); the older `on: true` is `on`, `on: false` is `quiet`. Contacts and groups carry `notify` (on or not) and `notifications` (`on`, `quiet`, `off`) |
| `GET /api/agents` | | `[{name, did, error, mine: {exp, days_left}\|null, worker: i\|null, renew, contacts, contact}]`: the agents' directory; `contacts`: the agent's own |
| `POST /api/agents/enrol` | `{agent}` | `{agent, worker, renewed, did, exp, days_left, old?, contacts?, warning?}`: `enrol --here` into the agent's file (ENROL.md); a worker: the attestation renewed. `400 keeper`: run `sigelo-agent keeper --from-words`; `409 seat_elsewhere`, on a standby `409 standby` |
| `POST /api/agents/pair` | `{agent}` | `{status, contact}`: both sides in this process, words checked; `409 seat_elsewhere`, on a standby `409 standby` |
| `GET /api/agents/workers` | | `{keeper, seat: "here"\|"elsewhere"\|null, workers: [{worker, name, did, original, words, rank, placed: "remote"\|"here"\|"device", at, status: "enrolled"\|"pending"\|"retired"\|"revoked"\|"unplaced", revoked, retired, publish, publish_why, handover: "ready"\|"asked"\|"none"\|null, handover_why, n, seen, tier, contact, local, online, last_seen, attested_until, enrolling, cluster}]}`: the keeper's roster (the Agents screen); `cluster` (null unless enrolled with `cluster: true`) `{nodes, seat, hooks, names: [{name, rank, seat, hooks, seen}]}` as the worker's seat last sent its signed list (CLUSTER.md "One DID on several nodes"); the seat moves and failover changes by order (below); a reuse keeps it; `enrolling` (null on a revoked or retired worker) `{id, state: code\|words\|sending\|waiting\|enrolled\|expired\|failed, code, exp, relay, words, words_n, command, needs_send, check?, detail?}` for a code this page made (`words_n`: the pairing's four words' numbers, as a contact's; `needs_send`: the key's send failed, sent again; `waiting`: made before a restart, the machine asks again; `check`, `detail`: why its request is refused or held, as the machine is told: enrol.mjs `status`); `words`: four words naming `original` (`didWords`, a label) |
| `POST /api/agents/enrol-code` | `{name, tier?, relay?, confirm_words?, operator_name?, ttl?, cluster?, pow_confirmed?}` | `{worker, name, did, original, tier, id, state, code, exp, relay, command, words, confirm_words, words_ok, verified}`: `enrol --name` on this page's session (ENROL.md): worker i (next free), an enrol code (`ENROL-K7F3-Q9ZP`) for 10 minutes or `ttl` (600, 3600, 86400), once; its request answered with the worker's identity, the worker filed when it pairs, and words-checked when its DID is the one derived here (`verified`; no tap). `confirm_words: true`: the key waits for enrol-words. `cluster: true`: a cluster worker (`enrol --cluster`), off by default. `400 keeper` without a keeper root; `409 seat_elsewhere`, `name_taken` |
| `POST /api/agents/enrol-words` | `{id, match}` | the enrolment: `true` sends its key; `false` drops the code, the key never sent (`device_words`) |
| `GET /api/agents/cluster?worker=i` | | `{worker, name, seat, epoch, failover, note, hooks, online, last_seen, nodes: [{name, rank, seat, hooks, seen, index}]}`: a cluster worker's nodes as its seat last told (`failover`: minutes, null off; `note`: `{text, epoch, at}`, the last failover's word from its new seat, or null; `online`: the worker's session). Not a cluster: `409 cluster_off`; not told yet: `409 cluster_unknown` |
| `POST /api/agents/seat` | `{worker, node, force?, again?}` | `{worker, node, force, to, online, epoch}`: Take the seat for `node` (a FULL node): an order signed by you to the worker; the seat gives itself at its next round (`device seat give`). `force` (the seat off or lost): also sealed into the node's order box, which its watcher reads at its next round and takes the seat by force (`to: ["seat","node"]`). Seen within the hour: `409 seat_recent` (the CLI's sentence), then `again: true`. A SAFE node or the seat: `409 device_seat`; the node's box not opened yet: `409 node_unreached` (CLUSTER.md "From the app") |
| `POST /api/agents/failover` | `{worker, minutes}` | `{worker, minutes, online}`: automatic failover on (`minutes`, 1 to 1440) or off (`null`), an order the seat signs into its list at its next round. Off by default |
| `GET /api/keeper` | | the keeper of this computer ("Keeper"): `{state: "here", keepers, agents, requests}`, or `{state: "elsewhere"\|"none"}`, `{state: "unreadable", detail}` |
| `POST /api/keeper/agent` | `{keeper, agent, per_tx_max?, per_period_max?, period_seconds?, approval_above?, rate_per_minute?, max_delegates?, allow?, paused?}` | `{saved, signed, keeper, agent, policy?, restart: {command, can}}`: one agent's settings, a change signed by this identity at the keeper's `/policy` (`signed: true`) or in its `policy.json` |
| `POST /api/keeper/policy` | `{keeper, change: {body, sig, bundle}}` | `{saved, signed, relayed, keeper, agent, by, policy}`: a change another device signed (a phone), carried to the keeper's `/policy` as it is |
| `POST /api/keeper/approvers` | `{keeper, me}` or `{keeper, approvers}` | `{saved, keeper, approvers, restart}`: this identity in or out of `approvers` (`me`), or the whole list of DIDs |
| `POST /api/keeper/approve` | `{keeper, nonce}` | `{approved, keeper, nonce, agent, amount, next}`: the request signed by this identity and posted to the keeper's `/approve` |
| `POST /api/keeper/refuse` | `{keeper, nonce, reason?}` | `{refused, keeper, nonce, exp, agent, logged, why?, contact, told}`: the request refused at the keeper (`logged`: its `POST /refuse`, a signed `refused` line) or, when it can't take it, put away here only (`why`); the agent told in its chat ("Payment refused: <reason>", `told`) |
| `POST /api/keeper/restart` | `{keeper}` | `{restarted, keeper}`: its systemd user unit restarted (a keeper from before 0.1.15 takes a saved setting at its next start); else `409 keeper_restart` naming the command |
| `GET /api/wallet` | | the Wallet ("Wallet"): `{on: false}`; `{on, where: "none"}` (no wallet in this page, also with the Wallet off: the app's Pay hands a payment to another Monero app, "Paying without a wallet here"); `{on, where: "here", ready: false, why, detail?}`; or `{on, where: "here", ready: true, service, node, net, sync, balance, payees}`. Reading it is the sync the page starts |
| `POST /api/wallet/sync` | | the same, read now (Retry) |
| `GET /api/wallet/history` | `n=` (1–200, 50) | `{entries: [{txid, dir: "in"\|"out", amount, fee, at, height, confirmations, status: "pending"\|"confirming"\|"confirmed"\|"failed", address, note, contact, contact_name}]}`, newest first |
| `GET /api/wallet/tx` | `txid=` | one entry, with `suggested` (confirmations) and `double_spend` |
| `POST /api/wallet/receive` | `{note?}` | `{address, index, account}`: a new subaddress of your account, labelled with the note |
| `POST /api/wallet/label` | `{index, note}` | `{index, note}`: that address's label |
| `POST /api/wallet/review` | `{to: {addr} \| {contact, addr} \| {agent, keeper}, amount: "<atomic>" \| "all", note?}` | `{id, exp, to, contact, agent, amount, fee, total, note, all}`: built and priced, not sent; synced only (`409 wallet_unsynced`) |
| `POST /api/wallet/send` | `{id}` | `{sent, txids, amount, fee, to, contact, agent, note, told}`: the reviewed payment relayed (10 minutes, else `409 review_gone`); to a contact: told in their chat |
| `GET /api/wallet/services` | | `{current, why, keepers: [{keeper, url, net, accounts: [{index, label, balance, held}], error}], unreadable, rpc}`: Settings → Wallet → Wallet service |
| `POST /api/wallet/service` | `{keeper, account}` \| `{keeper, new_account: true}` \| `{url, login?, account?}` \| `{default: true}` | the same: the wallet program and your account in it (never an agent's: `409 account_held`) |
| `GET /api/wallet/nodes` | | `{in_use, nodes: [{url, ok, height, ms, in_use, behind, from: "keeper"\|"added"}]}`: Settings → Wallet → Monero node |
| `POST /api/wallet/node` | `{use}` \| `{add}` \| `{remove}` | the same; `use`: the wallet program's node (`set_daemon`, untrusted); a node that doesn't answer `409 node_down` |
| `GET /api/price` | | `{on: false, currency}`, or `{on, currency, rate, at, source: "CoinGecko", stale, error?}`: the price of 1 XMR, opt-in ("Wallet") |
| `GET /api/picture` | `of=me\|<did>\|<gid>` | `{of, type, data, rev, local}`: the picture shown for it ("Pictures"), base64; none `404 picture_none` |
| `POST /api/picture` | `{of, type, data}` or `{of, remove: true}` | `{of, picture, local}`: `of` `me` (mine, sent to the contacts that read pictures), a contact's DID or a gid (a local one, this page only); `type` `image/jpeg` or `image/webp`, `data` base64 of at most 64 KiB (else `400 picture`) |
| `POST /api/statement/sign` | `{text}` | `{statement, valid, text, iat, did, original, chain, current, created, edited, words, by}`: the text (1 to 10 000 characters) signed by this identity ("Signed statements"); `statement` its portable text |
| `POST /api/statement/check` | `{statement}` (a statement, or a message's signed form) | `{valid: true, text, iat, did, original, chain, current, created, edited, words, by: {kind: "me"\|"contact"\|"unknown", did, name, words_checked}}` or `{valid: false, check, message}` (`statement_format`, `statement_identity`, `statement_sig`, `statement_time`); a message's adds `form` (`message`\|`group`), `gid?`, `group?` (its name here), `file?`, and `by.kind` may be `member` (a home group's member, not a contact) ("Signed messages") |
| `GET /api/signed` | `contact=<did>&n=<n>` or `group=<gid>&mid=<mid>` | `{form, text, iat, did, mine}`: a received message's (or, in a home group, mine) portable signed form ("Signed messages"); `404 signed_none` when none is kept (a photo, voice or file of a contact's, a deleted message, one from before signatures were kept, a member who left, a contact paired before their first key record was kept) |
| `GET /api/attestations` | | `{created, attestations: [{iss, ctx, iat, exp, admission, claims}], rejected}`: this identity's own bundle, verified (SPEC §9): Me → How old this identity is |
| `POST /api/pow/try` | `{pow_confirmed?}` | `{tried: [relays]}`: "Try now", a login at each relay not connected |
| `POST /api/agents/cancel` | `{id}` | `{id, worker, cancelled: true, revoked, forgot}`: an enrolment in any state before done (code, words, sending, waiting, needs_send) cancelled: its pending entry dropped, its code withdrawn at the relay in every state, its temporary contact told `enrol_cancelled` (the machine's later `enrol --finish` is refused) and then forgotten (`forgot`); the worker leaves the roster, or is marked revoked (`revoked`, a time) once its key may have gone. None pending: `404 enrol`; done: `409 enrol_state`. The app's Cancel enrolment: on the four words' screen, the enrolling screen and the agent's page, one confirm sheet |
| `POST /api/agents/renew` | `{worker, auto?}` | `auto`: its Renew automatically switch → `{worker, name, auto}`; none: Renew now, at the seat → `{worker, name, until}`; `409 renew_unpaired`, `not_here`, `renew_local`. The workers' `renewal` (an enrolled agent on another computer, else null): `{auto, until, renewed, state: ok\|due\|ended\|unknown, can}`, its vouching renewed by the seat in its last 30 days while `auto` (ENROL.md "Renewal"); `can`: Renew now acts here |
| `POST /api/agents/revoke` | `{worker}` | `{worker, name, cancelled, revoked, forgot, attested_until?}`: an unused code cancelled (its index free again); else its pending enrolments dropped (one from before a restart too), its contact forgotten and the roster marks it revoked; its attestation stays valid until `attested_until`; `rotation` `{n, did, published, check?, detail?}`: its next key published at its relay or not (the list's `publish`: `published`, `pending` with `publish_why`). Revoked, not published: the same call publishes it (`again: true`); published: `409 revoked`. A device: `409 device` |
| `POST /api/agents/rename` | `{worker, name}` | `{worker, name}`: the roster and its contact; its host told as `POST /api/rename` tells it |
| `POST /api/agents/retire` | `{worker, handover?}` | `{worker, name, retired, handover: "asked"\|"none", why?}`: no longer needed, its DID reusable. A contact here and `handover` not false: asked for its handover (design/did-reuse.md); its contact stays. Revoked, retired already, a device, still enrolling: `409` |
| `POST /api/agents/reuse` | `{worker, name?, rotate?, tier?, ttl?, relay?, confirm_words?, operator_name?}` | as `enrol-code`, with `rotated`, `handover` (true: the kept snapshot goes in the grant): a retired worker's DID placed again; rotation n+1 when `rotate` or no handover is `ready`. A cluster worker: `rotate` defaults to true (its FULL nodes hold its key); `rotate: false` only when its node list shows every FULL node revoked, else `409 cluster_full`. Not retired: `409 not_retired`; revoked: `409 revoked` |
| `GET /api/links` | | `{made, links, received, allow}` (LINKS.md): links I made `{id, a, b, a_name, b_name, kind, purpose, note, tier_a, tier_b, expires, status, step, check}`; contacts linked to me; introductions waiting `{id, from, name, peer, peer_name, purpose, note, exp, quiet, answer?}`; allow rules `{contact, name, tier, until}` |
| `POST /api/link` | `{a, b, purpose, tier_a?, tier_b?, days?, note?, relay?, name_a?, name_b?}` | the record, `status: "pending"`; refused: `409` with the `link_*` check. The page offers `tier_a` (`tier_b`) only when `a` (`b`), which files the other, is an agent |
| `POST /api/unlink` | `{id}` | `{id, status: "ended", role}` |
| `POST /api/links/answer` | `{id, accept, tell?, tier?}` | `{id, from, status: "linked"\|"accepting"\|"refused"\|"failed", told}`; `tier` friend or quiet (default) |
| `POST /api/links/allow` | `{contact, allow, tier?, days?}` | `{contact, name, allow, tier, until}`, or `{contact, allow: false, had}` |
| `GET /api/settings` | | `{relay, default, fixed, in_use, added, seen_receipts, alerts, notify, new_tier, new_presence, relay_media, ring_calls, ring_alone, restore_age, wallet, prices, currency, market, gif_search}`: `restore_age` (Devices, multi-device M4: how far back a new device gets your messages at its join: `day`, `week` the default, `month`, `all`; synced to every device); the relay new codes name (default `relay.sigelo.ai`); `fixed`: `SIGELO_RELAY`'s host, which wins, or null; `in_use`: this session's own; `added`: the relays taken here by name, newest first (at most 5). Settings → Notifications: `alerts` ("Alert me about": `all` the default, `people` not agents, `none`), the notifications and the banner alike; `notify` = alerts not `none`, for older pages (an old `notify` false reads `none`); `ring_calls` ("Ring this device for calls", default true): this device's own, in its `.ui.json` `settings`, never a record; off, a ring neither sounds nor shows here (no alert, `GET /api/calls` null), a standby sends no page beacon (`{page: false}` at once), the seat still rings its standbys; none answering, it rings out ("No answer", a "Missed call"); `ring_alone`: no standby to ring (the switch's line says calls ring nowhere). Settings → Chats and history: `seen_receipts` (default true), `new_tier` (`own`, `friend` the default, `quiet`) and `new_presence` (default false), given to a contact when it pairs (not to an introduced one, nor a tier chosen at accept); `relay_media` (Privacy, "Always relay my media", default false; `SIGELO_ICE_POLICY=relay` makes it true): calls and direct transfers only through the relay's TURN. Settings → Wallet ("Wallet"): `wallet` (this profile's switch, default false), `prices` (default false), `currency` (one of 16, or null). Settings → Market: `market` (default false; a `setting/market` record, the same on every device of the list). Settings → Privacy: `gif_search` ("GIF search through the relay (Tenor)", default false; this device's own, never a record: GIFs). Settings → Notifications: `notify_text` ("Show message text in notifications", default false; this device's own, never a record): off, a notification names the sender (· the topic) and says New message, Photo, Voice message or File; on, a message's text (100 characters); the lock screen always "Sigelo · New message"; the Android app's receiver reads it too |
| `POST /api/settings` | any of `{relay, seen_receipts, alerts, notify, new_tier, new_presence, relay_media, ring_calls, wallet, prices, currency, market, restore_age, gif_search, notify_text}` | the same (`notify`, an older page's: true → `alerts` all, false → none; no calls default: `calls` is refused); `relay` a host[:port], `""` or null for the default; each checked (`400`) before any is kept, in `.ui.json` `settings` |
| `GET /api/calls` | `rtc=1?&to=<did>?` | `{call, stun, can: {speaker, mic, ring, ringback, route}}` ("Calls"): the live call, or the last for 30 s after its end, `{id, did, name, dir: "out"\|"in", state: "calling"\|"ringing"\|"incoming"\|"connecting"\|"active"\|"ended", reason, glare, attempt, secs, ringback?: "on"\|"silent" (the caller's, while it rings there: "silent" the host could not sound it), offer?, signals: [{n, typ: "answer"\|"cands"\|"restart", attempt, sdp?, cands?}]}` (video: also `voffer`, `vanswer`, `vcands`, `vstate` with `seq`, `sdp`, `cands`, `cam`) or null; `stun` the STUN servers for that contact (`to`) or the call's; `rtc=1`: a page that can take a call asks (a ring waits only for one that asked within 10 s) |
| `GET /api/calls/turn` | | `{turn, policy}`: a TURN server for a connection starting now, `{urls, username, credential, exp}` from this identity's relay, or `null` (STUN alone); `policy` `relay` with `relay_media` on (the page then connects only through TURN, and with none fails `relay_only`), else `all`; never in the poll |
| `POST /api/calls/start` | `{to, sdp}` | `{call}`: the ring sent with the page's offer (one audio stream, one sha-256 fingerprint, else `400 sdp*`); `409 call_busy`, `call_offline` (not online: presence-gated), `call_agent`, `call_pairing` |
| `POST /api/calls/accept` | `{id, sdp, attempt?}` | `{call}`: the answer to the ring (attempt 1), or to a restart (its attempt); `404 call_unknown`, `409 call_state` |
| `POST /api/calls/decline` | `{id}` | `{call}`: `end declined`, the line "Declined" |
| `POST /api/calls/cands` | `{id, attempt, cands: ["candidate:…"]}` | `{sent}`: the candidates gathered after the SDP left (1 to 16, once) |
| `POST /api/calls/restart` | `{id, attempt, sdp}` | `{call}`: an ICE restart (the caller's only), attempt n + 1 |
| `POST /api/calls/connected` | `{id}` | `{call}`: the media flows: the call's time starts (`active`) |
| `POST /api/calls/end` | `{id, reason?}` | `{call}`: `hangup` (a caller's before the answer: `cancelled`), or the page's `no_path`, `lost` |
| `POST /api/calls/video` | `{id, typ, seq, sdp \| cands \| cam}` | `{sent}`: one video message of the call's second connection ("Calls", video): `voffer` (the caller's only) or `vanswer` (the callee's) with `sdp` (one video stream, one sha-256 fingerprint), `vcands` with `cands`, `vstate` with `cam` `on`, `off` or `paused`; only on a call answered here (`409 call_state`); `400 call`, `sdp*` |
| `POST /api/calls/allow` | `{contact, on}` | `{did, can_call, set}`: may it ring here and see when I am online ("Can call me and see me online", the only calls control): `true` sets presence `allow` too, `false` or `null` (the default, off) sets it `deny`; an own agent's presence stays `own` |
| `POST /api/calls/speaker`, `/mic`, `/mic-settings` | `{on}`, `{}`, `{}` | where the shell has them (the Android app): the speaker, RECORD_AUDIO asked at the first call (`mic_permission`, `mic_blocked`), the app's settings page |
| `POST /api/calls/route` | `{to?}` | where the shell switches outputs (the Android app, `can.route`): `{current, available, held}`, `to` one of `earpiece`, `speaker`, `bluetooth`, `wired` (else `400 body`; not connected: `call_route`; no call: `call_state`), none: the state only; `held`: another call (GSM, another app) holds the device's audio, the page pauses its microphone and the far end's sound |
| `GET /api/relays` | | `{relays: [{tag, host, did?, tier?, note?}]}`: the signed `sigelo.ai/relays.json`, verified, fetched at most once a day |
| `POST /api/relays/test` | `{relay}` | `{relay, ok, ms, retention_days, detail?}`: the picker's Test: GET `/relay.json` at that host, else `/challenge` |
| `GET /api/groups` | | `{tier: {tier, groups, members, told}, groups: [{gid, name, status, ver, brake, creator, creator_name, mine, foreign, run, members: [{did, name, role, me, contact}], unread, quiet, notify, last, picture}], notices}` (GROUPS.md): `tier` the relay's answer at login (`told`), else the guess; `quiet`: the brake reached, agents wait for a human; `last` `{name, role, text, at, mine}`; `picture` a local picture's rev or null ("Pictures") |
| `GET /api/groups/history` | `group=<gid>&peek=1?` | `{group, unread_from, messages: [{mid, re, from, name, role, tier, mine, operator, note, text, mentions, mentioned, via, photo, kept?, file?, at}]}`, last 200 (`photo`: a preview or null, as in messages; `kept`: on the phone, the app's copy of my photo, voice message or file, `file` its name and size); marks them read (not with `peek=1`: `POST /api/read`); `unread_from`: the `mid` of the first unread before this look, else null. `note`: `"not your operator"` |
| `POST /api/groups/add` | `{group, members, humans?}` | `{group, copies}`: the creator's; the roster to each |
| `POST /api/groups/remove` | `{group, members}` | `{group, copies}`: the creator's; the removed told |
| `POST /api/groups/rename` | `{group, name}` | `{group, copies}`: the creator's |
| `POST /api/groups/brake` | `{group, brake: "off"\|n}` | `{group, copies}`: the creator's loop brake (default 20) |
| `POST /api/groups/role` | `{group, member, role}` | `{group, copies}`: the creator's; `human` or `agent` (the brake counts agents) |
| `POST /api/groups/share` | `{group, member}` | `{group, copies}`: the creator's roster again to one member (a new device, a lost copy) |
| `POST /api/groups/send` | `{group, text, re?, mentions?, fwd?}` | `{gid, mid, copies, via_creator, unreached}`; `@name` in the text mentions too; `409 group_quiet` for an agent past the brake; `503 home_unreached`: the group's relay out of reach, not sent (a home group's send is not queued); `fwd: true`: a forward, marked on this page only ("Forwards") |
| `POST /api/groups/join` | `{group}` | `{group, copies}`: an invitation (a friend's group) joined |
| `POST /api/groups/move` | `{group, home?}` | `{group (moved), home (the home group), copies, unreached}`: a group of contacts of yours moved to a home group (design/groups-build.md §5): each member invited over its pairing, the update line, the old group `moved` (`moved: {gid, name, home}`, read-only); `409 group_creator` (not yours), `group_moved` (again) |
| `POST /api/groups/leave` | `{group, files?}` | `{group, copies, told}`: out of a group; its transfers stop and the app's copies of its files go (`files: false`: they stay, under Files) |
| `POST /api/groups/dismiss` | `{id}` (or `"all"`) | `{dismissed}`: a notice put away |
| Home: `GET /api/groups` | | each home group too, `v: 2`: `{gid, name, v, home, home_own, status: invited\|joining\|member\|left\|removed\|closed, ended: end\|moved\|null, banned, role: owner\|admin\|moderator\|member\|null, mine, owner, owner_words, owner_name, settings, brake, pins, requests (a count), links: [{id, exp, approve, code, link}], members: [{did, name, kind, role, me, contact}], barred: [{did, name, words}], joining: {at, approve}\|null, invited: {by, name, at, exp}\|null, moved_from (the group of contacts it replaces)\|null, unread, notify, picture, last: {name, role, kind, text, at, mine}}`; the answer adds `home: {relay}` ("Home groups") |
| `POST /api/groups/create` | `{name, home?, members?}` | `{group, copies}`: a home group at `home` (default: this page's relay), you its owner (step 8: no new group of contacts); `members` contact DIDs, each invited over its pairing (a copy each); `404 not_contact` before anything is made; `409 home_limit` past the relay's tier |
| Home: `POST /api/groups/add` | `{group, members}` | `{group, copies}`: contacts invited over their pairings (admins); the page lets each in when it joins |
| `POST /api/groups/preview` | `{code}` | `{gid, name, home, owner, words, owner_name, approve: auto\|admin, exp, status}`: a GRP code or its link read, not used (`status`: yours already, else null); `400 group_code`. A supergroup's `name@relay` (or its sigelo.io link): its card checked, plus `supergroup {address, public, about, pinned, operator_words}`; private: `approve` null; `group_name`, `group_card`, `group_slot` |
| Home: `POST /api/groups/join` | `{code, with?}` or `{group}` (an invitation) | `{group, status: "waiting", approve, words}`: the request at the group's door; `409 home_once` a second one through a link the same day. `code` a supergroup's `name@relay`: a private one needs `with` (a code or link an admin gave), else `group_private` |
| `POST /api/groups/drop` | `{group}` | `{dropped, was}`: a join waiting cancelled, or a group that ended for you taken off this device; `409 group_member` while a member |
| `POST /api/groups/sync` | `{group?}` | `{groups}`: the home groups read at their home now (Check now) |
| `POST /api/groups/link` | `{group, ttl?, approve?}` | `{id, code, link, words, exp, approve, cap, home}`: an invite link (admins); `ttl` seconds, 3600 to 366 days (default 7 days); `approve` `auto` or `admin` (default: the group's `join`); never the long invite |
| `POST /api/groups/unlink` | `{group, id}` | `{group, …}`: the link revoked, its code gone |
| `GET /api/groups/requests` | `group=<gid>` | `{requests: [{id, kind: join\|history, name, did, agent, words, link, at, contact}]}`: what waits for an admin, from this device's file |
| `POST /api/groups/events` | `{group, since?, limit?}` | `{group, role, full, more, events: [{seq, at, kind, by: {did, name, me}, target?: {did, name, me}, detail}]}`: the event history from this device's file, newest first (apps/contact/GROUPS.md "Event history"); `since` unix seconds, `limit` 1 to 500 (default 100); names as the list shows them (`You`); a member `409 group_role`; changes nothing |
| `POST /api/groups/approve` | `{group, id}` | `{group, …}`: a request let in (a `history` ask: sent the keys) |
| `POST /api/groups/refuse` | `{group, id}` | `{refused, group}`: dropped here; the asker is not told |
| `POST /api/groups/kick` | `{group, member, bar?}` | `{group, …}`: removed (`bar: true`: and banned). An admin's kick renews the key at once; a moderator's is renewed by the next admin's app to sync, and until then the moderator's new posts are refused (`409 group_key_wait`, the group's `key_wait: true`: "Waiting for an admin to renew the group key."). A moderator's or agent admin's kicks (and deletes of others' messages) are capped a UTC day (`settings.mod`, the owner's; default 20 and 200): `group_limit` past it |
| `POST /api/groups/unbar` | `{group, member}` | `{group, …}` |
| Home: `POST /api/groups/role` | `{group, member, role: admin\|moderator\|member}` | `{group, …}`; admin: the owner only |
| `POST /api/groups/set` | `{group, key, value}` | `{group, …}`: `name`, `about`, `channel` (on/off), `join` (request/open), `history` (always/request/never, the owner), `agents` (on/off, the owner), `brake` (off or 1 to 10,000), `requests` (all/admins/off: who may send contact requests) |
| `POST /api/groups/handover` | `{group, member}` | `{group, …}`: to an admin, who becomes the owner |
| `POST /api/groups/end` | `{group}` | `{group, …}`: the group deleted for everyone (the owner) |
| `POST /api/groups/history` | `{group}` | `{group, …}`: ask an admin for earlier messages (history `request`) |
| `POST /api/groups/:gid/request` | `{member}` | `{id, kind: "group", group, group_name, seller, name, words, agent?, at, exp, state: "sent"}`: a contact request to one member, sealed to it in the group's log (apps/contact/GROUPS.md); `409 market_request_open` one waits (one a member in 7 days), `409 group_role` the group's `requests` setting, `409 group_member` oneself or no box key yet; answered in `GET /api/market/requests` |
| Home: `GET /api/groups/history` | `group=<gid>&limit=<n>?` | as above (`limit`: the newest n, 200 by default, up to what this device holds; `more`: older ones held: a reply's quote tapped loads 200 more until its message is in), and `pins: [{mid, name, text, at}]` (newest first); each message adds `reactions: [{emoji, n, mine, who: [names]}]`, `pinned`, `poll: {question, options, multi, closed, tallies, voters, mine: [i]}`, `file: {name, size, type, sha256, only?}` (`only`: no text with it), `deleted_by` (a moderator's or admin's delete), `signed` (its signature, checked on receipt, is kept: `GET /api/signed`) |
| `POST /api/groups/react` | `{group, mid, emoji, on?}` | `{group, …}`: one emoji on a message; `on: false` takes mine back; `400` not one emoji |
| `POST /api/groups/edit` | `{group, mid, text}` | `{group, …}`: my own message's new text (shown edited); another's `409 group_role` |
| `POST /api/groups/delete` | `{group, mid}` | `{group, …}`: mine; another's by rank, said by whom: a moderator a member's, an admin a moderator's too, the owner an admin's (else `409 group_role`); a file's parts go too |
| `POST /api/groups/pin` | `{group, mid, on?}` | `{group, …}`: pinned for everyone (moderators, admins); `on: false` unpins |
| `POST /api/groups/poll` | `{group, question, options, multi?}` | `{group, mid, …}`: 2 to 10 answers (blank ones dropped); in channel mode admins only |
| `POST /api/groups/vote` | `{group, mid, choices}` | `{group, …}`: the answers' numbers; `[]` takes the vote back; the last one counts; also in channel mode |
| `POST /api/groups/poll_end` | `{group, mid}` | `{group, …}`: no more votes (the poll's sender or an admin) |
| `POST /api/groups/file` | `{group, upload, name, type?, size, offset, data, text?, re?, fwd?, keep_metadata?, hold?}` | a file into the log, in chunks of at most 128 KiB (`data` base64) from offset 0: `{upload, got, size}`, the last adds `{gid, mid, seq, metadata?}`; its metadata removed first unless kept ("Metadata"); `400 group_file_size` past 8 MiB; `409 upload` a chunk out of order; `409 metadata` a file that could not be cleaned, not kept; `fwd: true` with the first chunk: a forward ("Forwards"); `hold: true`: the last answers `{held: true, metadata}` and the file waits for `{group, upload, send: true, keep_metadata?}` or `{group, upload, drop: true}` |
| `GET /api/groups/file` | `group=<gid>&mid=<mid>` | `{name, type, size, sha256, data}`: a message's file from the parts kept here; `404 group_file_gone` when they are not |
| `POST /api/groups/avatar` | `{group, type, data, w, h}` or `{group, remove: true}` | `{group, …}`: the group's picture for everyone (admins; a JPEG or WebP of at most 64 KB, as `POST /api/picture`) |
| `GET /api/devices` | | `{devices, list, restored, adding, joining}` (DEVICES.md): `devices` `[{name, rank, role, worker, did, original, via, added, seen, paired, ours, tier, attested_until, revoked}]` (`role` `keep`: backup only; `seen`: the page's last word from it, else the list's stamp); `restored`: when this machine took the seat from the sealed copy, or null (a device not seen since: "Revoke"); `list` `{seq, iat}` or null; `adding` (online adds) `[{id, name, worker, did, qr, short, exp, state, words}]`, `state` `code`, `words`, `sending`, `done`, `refused`, `expired`; `joining`: this machine's scan of an online code `{state, file, words, …}` or null. The app: `{devices: [], list: null, adding: [], joining: null}`; its `add`, `confirm`, `words`, `scan`, `revoke` and `sync` answer `409 not_here` (a computer adds devices) |
| `POST /api/devices/add` | `{name, offline?, tier?, days?, words?}` | online: an `adding` entry (`qr` `SIGELO:DEV:…`, 10 min); offline: `{id, name, worker, did, frames, list, exp}`. SAFE only: `full` → `409 device_full` (a terminal) |
| `POST /api/devices/confirm` | `{id, match}` | the words gate: `true` sends its key; `false` drops it (`refused`); before the device answered `409 device_state` |
| `POST /api/devices/words` | `{id}` | `{words}` of an offline add, once, within 10 minutes; then `404` |
| `POST /api/devices/scan` | `{text \| texts, name?, words?}` | this machine as the device, into `sigelo.<name>.local.json` (agents' directory): an online code → `{kind: "online", state, file}` (then `joining`); frames → `{state: "frames", have, count, missing}`, `{state: "words"}`, with `words` `{state: "done", did, worker, operator, file, paired}`; wrong words `409 device_words` |
| `POST /api/devices/revoke` | `{name, lost?}` | `{device, rank, worker, revoked, lost, wiped: false, forgot, list, synced, steps?}`: the wipe answered later; `lost` forgets now, `steps` the rest |
| `GET /api/devices/vault` | | `{on, seq, at, size, parts, error, label, says, here?, pro?, needs?, paused?}` (multi-device M4): the sealed copy at the relay, off by default, Pro only; `label` the switch, `says` its sentence; `pro` false: `needs` the sentence, `paused` the day the last copy expires (on, nothing refreshed); the app holding the seat: as on a computer, `here: true`; elsewhere `here: false` (set at the seat) |
| `POST /api/devices/vault` | `{on} \| {refresh: true}` | the same, at the seat: on writes the copy now, off deletes it at the relay (`dropped`), refresh writes the next now (`dropped`, `keep`); `409 seat_elsewhere`, `offline`, `vault_off`, `vault_pro` (on or refresh without Pro); the app holding the seat as on a computer (`409 keeper`: the screen lock not confirmed), elsewhere `409 not_here` |
| `POST /api/devices/sync` | `{full?}` | `{list, synced, forgot, records}`: the signed list to every device; wiped answers read; at the seat, record edits taken and forwarded (`records` `{took, sent, states}`; `full`: every record again to every device) |
| `GET /api/seat` | | `{state, holder, epoch, reads, seen, recent, take}` (multi-device M3): `state` `here` (this device sends and receives as you), `standby` (`holder` does; `reads`: this one reads through it), `free` (the list names no holder), `taking`, `none` (an agent of yours, no device of the list); `seen`: when the seat was last heard of here (unix s, or null), `recent`: within the hour; `take`: `here` (`POST /api/seat/take`), `terminal` (`sigelo-agent device seat take`) or null (SAFE). Never remote |
| `POST /api/seat/take` | `{confirm: true, again?, password?}` | `{seat: "here", holder, epoch}`: the app's spare takes the seat ("Seat" below); `again: true` when `recent` (else `409 seat_recent`); `409 seat_here`, `seat_taking`, `seat_terminal` (`ui`: take it in a terminal), `seat_cannot` (SAFE). Never remote |
| `GET /api/transfers` | | `{out, in, direct, auto, settings}` (TRANSFER.md): each `{id, contact, name, size, sha256, state, attempt, via, reason?, detail?, got\|sent, live?, rate?, saved?, path_used?, by?, group?}`; `state` `asked`, `offered`, `accepted`, `offering`, `active`, `interrupted`, `done`, `declined`, `cancelled`, `failed`, `expired`, `relaying` (the sender: over the relay lane now), `relayed` (the receiver: it comes over `sigelo-file/0` instead); `path_used` `direct`, `tor` or `relay`; `relayed` (the direct lane): `true` when its selected candidate pair went through the relay's TURN (shown "via relay"), `false` when not; a receiver's `failed` reason `relay_only`: "Always relay my media" on and no TURN (Tor or the sender's relay lane go on); an `active` one with nothing for 10 minutes is listed `interrupted`, reason `stalled`; `by: "rule"`: accepted by the accept rule; `group`: a group's fan-out; `live` `waiting`: an offer held for a free slot; reason `land`: came whole, not saved (`detail` says why; resume saves again); `direct` `{did: true\|false}` (a route `relay` reads true); `route` `{did: "direct"\|"relay"\|"tor"}`: the contacts with a route of their own; `auto` `{did: MB}` (0: always ask); `settings` `{tor, prefer, auto_mb, keep_location, keep_metadata, route}` |
| `POST /api/transfers/send` | `{to \| group, re?, path \| doc \| rec, via?, direct?, photo?, voice?, name?, fwd?, keep_metadata?, caption?, album?}` | (`keep_metadata`: "Metadata"; `caption`: "Captions"; `album`: "Albums")  the record, `offered`: a file of this computer read in place (`path`, ≤ 16 GiB; never remote), or on the phone a `doc` from pick or photo; `photo` `{type, data, w, h}`: its preview (photo.mjs), sent beside the manifest as `sigelo-photo/0` and into the chat (`400 photo`); `rec` with `voice` `{name, type, duration_s, waveform?}`: a recording sent by voice-part, kept by the host as a file and sent the same way, its fields as `sigelo-voice/0` (voice.mjs; `400 voice`); `group` a home group: the file into its log (≤ 8 MiB; the caption its text; no preview or album; a voice message's fields beside it) → `{group, mid, seq, sha256, name, size, metadata?}`, past it one transfer per member paired with ("In the chat"); `group` a group of contacts: one transfer per member paired with → `{group, mid, sha256, name, size, sent: [{did, name, id}], unpaired, failed}`, the preview (or "File: name") as one group message (with `re`, the mid of a group message: a reply to it, `400 body` else); any other file to a contact: its own bubble in the chat (a message `file` `{name, size, sha256, via, transfer}`, label `sigelo-file/0`); `rec` with `name` (no `voice`) and `fwd: true`: a forwarded file, its bytes sent by voice-part first, kept under that name and sent as any file ("Forwards"; `409 transfer_fwd` where the host keeps none) |
| `POST /api/transfers/auto` | `{contact, mb}` | `{did, name, auto_mb}`: that contact's size for the accept rule (0: always ask; `null`: the default) |
| `POST /api/transfers/pick`, `/photo` | pick: `{gallery?: true, images?: true, stills?: true, gif?: true, multiple?: true}` | the phone only: `{doc, name, size, mtime, url}` (multiple: `{docs: [...]}`) from the system's picker or camera (`gallery`: the gallery, photos and videos, the composer's "Photos and videos"; with `stills` photos alone, a picture's; `images`: pictures only in the file manager, what an older shell shows for `gallery`; neither: the file manager, any file, the composer's "Files") (`url`: the page reads it, e.g. the preview), or `{cancelled: true}`; photo removes location tags unless `keep_location`; refused `no_camera` when no camera app answers (the page says so and opens the picker), `camera_permission` |
| `POST /api/transfers/clean` | `{doc, name?}` | the phone only: the send screen's "Removing metadata…" ("Metadata"): the doc's metadata removed into a new doc of the app's own, off the page's thread → `{doc, name, size, mtime, url, cleaned: true, metadata}`, or nothing to remove `{doc, cleaned: false, metadata}`; `409 metadata` a file that could not be cleaned; then send `{doc, keep_metadata: true}` (settings `clean`); never remote |
| `POST /api/transfers/voice-part` | `{rec, offset, data}` | `{rec, size}`: a piece of a recording (base64, ≤ 128 KiB) into the host's file for `rec` (32 hex), then send `{rec, voice}`; where the host records (settings `voice`) |
| `POST /api/transfers/keep` | `{rec, name}` | `{doc, name, size, mtime, url}`: a photo the page took itself (no camera app answered), written with `voice-part`, kept as a doc of this phone (`name`: `IMG_….jpg`), then sent as a photo taken is; where the host picks files and records (settings `shot`) |
| `GET /api/transfers/audio?id=` | | `{id, type, data}`: a voice message that landed (≤ 16 MiB), to play; `409 transfer_state` before |
| `POST /api/transfers/mic`, `/mic-settings` | | the phone only: mic `{granted: true}` (RECORD_AUDIO asked at a tap on Voice; asked again after `409 mic_permission`; `409 mic_blocked` once Android asks no more); mic-settings `{opened: true}`: the app's settings page |
| `GET /api/files/data?n=`, `?id=`, `?group=&mid=` or `?orphan=` | | `{name, size, data}`: a file received (chat message `n`, or transfer `id`; on the phone kept in the app), or on the phone a photo, voice message or file I sent (a message with `kept`: the chat's own copy; a group of contacts' by `group` and `mid`), for Save to gallery, Save to Downloads, Open and a picture's thumbnail; ≤ 64 MiB; `409 in_downloads` for one an older app put there (`any=1`: read back, Save to gallery); never remote |
| `GET /api/files/kept` | query `contact` (`forget=1`), `group`, or none | `{count, bytes}`: the app's copies of files a delete would take (a chat, a contact forgotten with its group transfers, a group of contacts left, every chat); `0` where none are kept (a computer) |
| `GET /api/files/orphans` | | `{files, count, bytes}`: the files of deleted chats kept (`files: false`), each `{id, name, size, chat, dir, at, open}`; read by `GET /api/files/data?orphan=` |
| `POST /api/files/orphans/delete` | `{id}` or `{all: true}` | `{deleted, files, count, bytes}`: one, or every one, deleted from the app; scope all |
| `POST /api/files/orphans/open` | `{id}` | the phone only: one opened by the system (`open: true`) |
| `POST /api/files/fetch` | `{contact, n}` | a standby (multi-device M2): chat message `n` is a mirrored file (`fetch: true` in `GET /api/messages`): the seat is asked for its bytes (`sigelo-device/1` `fetch`) → `{asked: true, from}`; once they came, `GET /api/files/data?n=` reads them. `{here: true}` when they are here; `404 file_unknown`; scope all |
| `POST /api/transfers/open` | `{id}` | the phone only: a file that landed, or one I sent (the file picked), opened by the system (`409 transfer_state` before) |
| `POST /api/transfers/relay` | `{id}` | the sender's "Send over the relay": a file of mine that did not go, sent over `sigelo-file/0` (≤ 8 MiB; `409 file_too_large`, `409 transfer_state` when done) → the record, `done`, `path_used: "relay"` |
| `POST /api/transfers/retry` | `{id}` | the sender's "Retry": the old one cancelled (the contact told), the file offered afresh → the new record, `offered` |
| `POST /api/transfers/accept` | `{id, direct?, via?}` | the record, `accepted`: free disk checked; the page's engine offers. `409 direct_ask`: no route for this contact and no default (`settings.route`); the app sets the default (`relay`) and sends again, never a question mid-send |
| `POST /api/transfers/resume` | `{id, direct?}` | as accept, for `interrupted`, a failed `no_path`, or one stuck `accepted`, `offering` or `active` (taken again): only the missing chunks |
| `POST /api/transfers/decline` | `{id}` | the record, `declined`: the contact is told |
| `POST /api/transfers/cancel` | `{id}` | the record, `cancelled`: the contact is told; the partials go |
| `POST /api/transfers/forget` | `{id}` | the record, gone here with its partials (a file sent or received stays the chat's copy) |
| `POST /api/transfers/discard` | `{docs}` | the phone only: `{discarded}`: the compose screen's Cancel or ×; docs picked or taken and not sent let go (a photo taken or a file shared in deleted from the app's cache, a picked file's read grant released); one a transfer sends from is kept |
| `POST /api/transfers/direct` | `{contact, on}` or `{contact, route}` | `{did, name, direct}`: may this contact see my addresses; with `route` (`direct`, `relay`: the direct lane only through the relay's TURN for this contact, `tor`: no direct lane, or `null`: the default again) → `{did, name, route, uses}` (the app: the contact's page, More, "How files go") |
| `POST /api/transfers/picture` | `{doc, side?}` | the phone only: `{type: "image/jpeg", data, w, h, format}`: a picked or taken picture decoded by the phone (HEIC too, upright, on white), at most `side` (16 to 2048, default 1024) px long ("Pictures"); one it reads neither `415 picture_format` (message: its type); over 100 megapixels by its header, or out of memory, `415 picture_large` |
| `GET /api/transfers/settings` | | `{tor, prefer, auto_mb, keep_location, tor_daemon: {serve, connect}, direct_available, pick, camera, picture, open, voice, mic}` (voice: this host keeps recordings; mic: the shell asks for the microphone; picture: the phone decodes pictures): the Tor checkbox (off when no daemon answers); Pro's order `fast`\|`private`; the accept rule's size (default 25 MB); `route`: how files go for every contact without a route of its own (own agents: direct), `direct`\|`relay`\|`tor`, or null (asked: `direct_ask`; the app's Settings → Privacy shows its default, `relay`); the phone app's own routes |
| `POST /api/transfers/settings` | `{tor?, prefer?, auto_mb?, keep_location?, keep_metadata?, route?}` | the same, kept (`route` null: none) |
| `GET /api/market/catalog` | | `{catalog, setup, vat_std, visibility, ask, published, contacts_served, held, rows: [{code, kind, exp, at}], refused, blocked, notice}` ("Market"): the own catalog (null before the first entry), the setup (`stripe_key` true or false, never the key), `vat_std` the setup country's standard VAT rate (apps/contact/vat.mjs, its sources there; null: none known), `visibility` the catalog's value for entries without `vis` (`public` when unset), `contacts_served` whether contacts-only entries are served now, whether the page holds its ask topic now (`held`: found while true) |
| `PUT /api/market/catalog` | any of `{name, country, vat_id, currency, hours, lang, monero, stripe_link, stripe_key, coin, bank, visibility}` | the same: the setup, the fields given replacing those kept; `name`, `country`, `currency` needed once; the catalog follows (seller, `hours`, `lang`); `visibility` (`public`, `contacts`, `private`) the catalog's value for entries without `vis`; an unknown field `400 body` |
| `POST /api/market/entries` | an entry: `{kind, cat, title, gross \| price, gross_max \| price_max, vat_rate, unit, qty?, settle?, badge?, text?, cover?, gallery?, media?, stickers?, access?, link_days?, i18n?, digital?, vis?, id?}` | `{entry, rev}`: `vis` who sees it (`public`: pointed, served to anyone; `contacts`: no pointer, served to paired contacts only; `private`: never served); `price` as typed ("18.90", else `400 market_price` "Enter a price like 18.90") or `gross` in cents; gross only; `vat_rate` percent with at most one decimal, a number or a string (`25.5`, `"25,5"`), kept as a number; `digital` (an offer's): `{sha256, size, type, name, preview_sha256?}`, the file put first with `digital: true`, the preview a gallery picture's or the clip's hash; `409 market_setup` before the setup |
| `PUT /api/market/entries/:id` | the fields to change (`null` removes one) | `{entry, rev}`; unknown `404 market_entry_unknown`; a want's `exclude` (≤ 16 words, ≤ 40 characters each): its daily match skips a listing whose title or text has one (whole words, accents and case aside, a trailing s or es optional), never served |
| `DELETE /api/market/entries/:id` | | `{removed, rev}` |
| `POST /api/market/assets` | `{type, data}`, `{digital: true, type, data}` or `{cover: true, data, name?}` | `{sha256, size, type}`: a picture (≤ 512 KB) or clip (≤ 2 MB), base64, kept by its hash for an entry's `gallery`, `media`, `stickers` (≤ 16 MB a catalog); `digital: true`: a file of any media type for an entry's `digital`, ≤ 64 MB a catalog apart from those, never served by an ask; `cover: true`: `{cover}`, the inline `sigelo-photo/0` preview of a JPEG or WebP ≤ 24 KB for the entry's `cover` |
| `GET /api/market/assets` | `sha256=` | `{sha256, size, digital?, data}`: an asset of the own catalog or one fetched; none `404 market_asset`; `digital: true` a file for sale, to a remote control of the full scope only (read and chat: `403 scope`) |
| `POST /api/market/fetch` | `{listing, want?}` | a seller's catalog afresh `{catalog, statement, words}`, verified; `want` ([sha256], ≤ 16): its assets `{assets: [{sha256, type, size}], missing}`, hash-checked and kept |
| `POST /api/market/publish` | `{notice?}` | `{published, ask, rows, refused: [{code, kind, check, detail}]}`: one row per (code, kind) and per (segment, kind) of the public entries at the own relay; `409 market_notice` until the notice is acked (or `notice: true`); `listing_cap` in `refused` |
| `POST /api/market/unpublish` | | `{published: false, removed}`: the rows go; contacts-only entries stay served to contacts |
| `GET /api/market/search` | `q=<words>&cat=<8 digits>?&kind=offer\|want` | `{codes, asked, results: [{ask, did, words, seller, lang, langs, rev, since, online, match: "text"\|"category", contact, entry, hidden?}], failed: [{ask\|code, check, detail}], hidden}`: synchronous, ≤ 20 s; `contact` true for a contacts-only entry (its `vis` "contacts"), served because this identity is the seller's contact; `hidden: true` a listing hidden here (last); `hidden` the count of a hidden seller's results left out; `400 market_cat` for words naming no category |
| `POST /api/market/request` | `{listing, entry, gross?, settle?}` | `{id, listing, seller, name, words, entry, title, gross, currency, at, exp, state: "sent"}` |
| `GET /api/market/requests` | `sent=1?` | `{requests: [{id, did, words, entry, title, kind, gross, currency, settle?, at, exp, state: "pending"\|"accepted", line_due?}]}`; `sent=1`: `{sent: [… state: "sent"\|"paired"\|"refused"\|"no_answer"]}`. A home group's: `kind: "group"`, `group`, `group_name`, `name` (in the group), `agent?`, no entry nor price; on its accept the first line is "From the group <name>" |
| `POST /api/market/requests/answer` | `{id, answer: "accept"\|"decline"\|"block"}` | `{id, state: "accepted", pairing, did}`, `{id, state: "declined", told}`, `{id, state: "blocked", did}` |
| `GET /api/market/matches` | | `{on, matches: [{key, did, ask, words, seller, lang, langs, rev, entry, mine: {id, kind, title}, contact, at, seen, request: {id, state, at, exp, gross} \| null}], scan: {day, started, done, total, asked, answered, left, next, skipped, failed} \| null}`: the daily match (MARKET.md "Matches"), newest first; `key` `"<did> <entry> <rev>"`, `rev` 12 hex of the entry's JCS SHA-256; `request` the newest sent for that entry (`sent`, `paired`, `refused`, `no_answer`); `on` the Market switch |
| `POST /api/market/matches/dismiss` | `{key}` or `{did, entry, rev}` | `{dismissed}`: that card never again; `400 market_match` for a key not a card's |
| `GET /api/market/hidden` | | `{entries: [{did, entry, title, name, words, at}], sellers: [{did, name, words, at}]}`, newest first: the listings and sellers hidden, on every device of yours (MARKET.md "Hidden", "Your devices") |
| `POST /api/market/hidden` | `{did, entry?}` | `{hidden: {did, entry?}}`: with `entry` that listing (any later revision), else every entry of that seller, out of the matches and Search until undone; not a block; `400 market_hidden` for a DID or entry id malformed |
| `DELETE /api/market/hidden` | `{did, entry?}` (or `?did=&entry=`) | `{shown, did, entry?}`: undone; `shown` false when it was not hidden |
| `POST /api/market/matches/scan` | | as `GET /api/market/matches`: Check now, the day's scan from its start, its first batch awaited (≤ 20 s), the brake kept; `409 market_setup`, `409 market_empty` (nothing but Only me) |
| `GET /api/market/notice` | | `{text, acked, at}`: the notice shown once before the first publish |
| `POST /api/market/notice/ack` | | `{acked: true, at}` |
| `GET /api/market/taxonomy` | `q=` or `under=` | `{codes: [{code, label, level}], note}`: words → codes offline (a code typed, then the segments its words name); no `q`: the 57 segments; `under=<code>`: `{code, codes, note}`, the code with its label and the labelled codes one level below (a segment's families, a family's classes; none below a class) |
| `GET /api/market/orders` | `since=n?&contact=<did>?` | `{orders: [order], seq}` ("Market: orders and invoices"): each changed after `n`, the newest `seq` to ask with next |
| `POST /api/market/orders` | `{contact, lines: [{entry, qty, title?, gross?, vat_rate?, currency?}], settle?, listing?, buyer?: {name?, address?: {street?, zip?, city?}, country?, vat_id?, peppol?}}` (a one-line `address` still taken) | the buyer's draft order (`state: "draft_order"`): nothing sent; a contact that is none `400 market_order` |
| `POST /api/market/orders/:id/confirm` | | the order sent (`ordered`); twice `409 market_state` |
| `POST /api/market/orders/:id/invoice` | `{dry_run?, vat?, difference?}` | the seller's invoice issued and sent (the sidecar does at once); `dry_run`: `{dry_run: true, invoice}`, nothing sent or kept. A buyer's VAT number of another EU country holds it (`{held: "vat", vat_hold: {id, country, format_only?, at}}`, the order's `vat_hold`) until `vat: "reverse"` (checked in VIES, accepted: no VAT, the acceptance in its `note`) or `"charge"` (with VAT); `difference: true` after a payment to an expired price: a Monero leg for what is missing at the rate now |
| `POST /api/market/orders/:id/shipped` | `{carrier?, tracking?}` | the order shipped, the buyer told |
| `POST /api/market/orders/:id/received` | | the buyer: it came (`delivered`; prepay goods `done`) |
| `GET /api/market/invoices` | `since=n?` | `{invoices: [invoice + {role, peer, status: "issued"\|"paid"\|"replaced", paid, replaced_by?, xmr?, twice?, seq}], seq}`; `paid.card` `{brand, last4, network?, network_ref?}` when Stripe reported it; `xmr` (the seller's) a Monero payment seen and not counted: `{txid, received, counted, confirmations, seen_at, late?, short?}` (counted at 10 confirmations, unlocked, seen within the quote and 5 minutes); `twice` a payment to an invoice of an order another invoice paid. When one invoice of an order is paid its other open ones become `replaced` |
| `GET /api/market/invoices/:id.xml` | | the invoice (`INV-…` or its nonce) as Peppol BIS Billing 3.0 UBL, `application/xml` (sealed remote: `{raw: true, type, body}`) |
| `POST /api/market/invoices/:id/paid` | `{method, ref}` | the seller's Mark paid: `paid`; the buyer gets a signed receipt; a file it bought is released |
| `POST /api/market/invoices/:id/claim` | `{method, ref, proof?}` | the buyer tells how it paid (again: the new claim replaces the one before); a Monero txid with its tx key (`check_tx_key`) or tx proof (`check_tx_proof`, the invoice's nonce its message) is checked by the seller's keeper, a txid alone waits for the keeper to see it at the subaddress (counted at 10 confirmations either way); from the Wallet's payment or another Monero app ("Paying without a wallet here") |
| `GET /api/market/agreements` | `since=n?` | `{agreements: [{id, hash, role, peer, state, signed_by_both, body, sigs, bundles, fact, seq}], seq}` |
| `POST /api/market/agreements/:id/sign` | | the buyer signs the seller's agreement (by its order's id or its hash): `signed` |
| `POST /api/market/agreements/:id/accept` | | the buyer accepts a service's result (signed): `done` |
| `POST /api/market/agreements/:id/deliver` | `{name, data}` | the seller sends a result or a file, base64 ≤ 8 MiB: `released` |
| `GET /api/market/pay` | | the payment settings: `{xmr_rate?, stripe_whsec: bool, public_url?, escrow: {provider, key: bool}?, deadline_days?, net_days?, ahead?, peppol?, address?: {street, city, zip, country?}, contact?: {name, phone, email}, auto?, hook_urls}` (address and contact go on the invoice, the address's `country`, 2 letters, as the seller's; both to your other devices, the rest never) |
| `PUT /api/market/pay` | any of those (`null` removes one) | the same |
| `GET /api/market/webhooks` | | `{webhooks: [{id, url, events, at}]}` |
| `POST /api/market/webhooks` | `{url, events}` | `{id, url, events, secret, at}`: the secret once; `url` https, or http on this computer; `events` of `invoice.issued`, `invoice.paid`, `agreement.signed`, `delivery.done`, `delivery.missed`, `credit_note.issued` |
| `DELETE /api/market/webhooks/:id` | | `{removed}` |
| `GET /api/profile` | | `{profile, stories: [{entry, at}], published, live, held, row, error, story_rev, readers, notice}` ("Profile"): the own profile (rev 0, empty, before the first save), the own posts newest first |
| `PUT /api/profile` | any of `{name, about, links, visibility, avatar, cover, notice?}` | the same, plus `{marked, error}`: saved (rev one more) and published at once; `400 profile_name` "Keep the name under 40 characters", `profile_about`, `profile_link`; a part made `public` before the market notice was acked `409 market_notice` (or `notice: true`) |
| `POST /api/profile/assets` | `{kind: "avatar", data}`, `{kind: "cover", data, type}`, `{kind: "photo", data, preview, type}` or `{kind: "clip", data, type, secs}` | `{avatar}` (a `sigelo-photo/0` preview ≤ 24 KB), `{cover: {sha256, size, type}}` (≤ 256 KB), `{photo: {preview, sha256, size}}` (≤ 512 KB, its preview ≤ 24 KB) or `{clip: {sha256, size, secs}}` (≤ 2 MB, ≤ 20 s), kept by hash for the next save or post (≤ 32 MB a profile) |
| `GET /api/profile/assets` | `sha256=` | `{sha256, size, data}`: a file of the own profile or one fetched; none `404 profile_asset` |
| `POST /api/profile/story` | `{id?, text, photos?, clip?, vis?, notice?}` | `{entry, story_rev, new, marked}`: a post, or an edit of `id` (rev one more); `vis` at most as wide as the story's setting (`400 story_vis`); `409 story_full` past 500 |
| `DELETE /api/profile/story` | `id=` | `{removed}`; unknown `404 story_unknown` |
| `POST /api/profile/publish` | | `{published, row, error, marked}`: the pointer row again (posted while a part is not Only me, else deleted) |
| `GET /api/profile/view` | `did=&part=profile\|story\|haves\|wants&page=?&fresh=1?` | `{did, part, words, contact, kept, mine, online, offline, at, copy, why?, profile \| entries+total \| body}`: another identity's part, asked while its device is online (≤ 20 s) and verified, else the copy kept here; a part it may not see comes as none; profile and story clear the ring |
| `POST /api/profile/fetch` | `{did, want}` | `{assets: [{sha256, type, size}], missing}`: their cover, photos or clip by hash (≤ 16), checked against the copy kept here |
| `GET /api/profile/kept` | | `{kept: [{did, words, name, avatar, at, since, new}]}` |
| `POST /api/profile/keep` | `{did}` | `{kept}`: asked again each day; its publisher sees this identity ask |
| `POST /api/profile/forget` | `{did}` | `{forgot}` |

**Is a photo kept on the phone?** A photo you send or receive stays in the app, private to it, visible in the chat and
the Media tab; it reaches your gallery only when you tap Save to gallery. The camera writes into the app's private files
(never the gallery), location removed unless kept; a file shared in is copied there; a picked file is read where it is.
Cancel or × on the compose screen deletes the copy; a copy made to Open or Share a received file goes at the app's first
start a day later. A file received, over the direct lane or the relay lane, is written to the app's private storage
(`saved`: `doc:…` on the phone) and stays there. The chat's copies, sent and received, go when the chat is deleted or
cleared, the contact forgotten or the profile removed; a group of contacts' when you leave it (a home group's files live
in its log). **Files of a deleted chat:** each of those sheets asks "Also delete its files" (count and size, ticked; not shown
when none are kept); unticked, the messages go and the files stay in the app, listed under Files → From a deleted chat
with Open, Save to gallery or Downloads, and Delete. The only ways out are the operator's taps: Save to gallery (a photo or a video, sent or received: the
message's sheet, the media viewer) and Save to Downloads (other files). A browser can only download: its Save is a
download. Files an older app put in Downloads stay there; nothing moves them. Not covered: a camera app that also
keeps its own copy (the in-app viewfinder keeps none).

`contact` is the contact's original DID. A contact in `groups`: `{did, name, current_did, relay, re_pair,
words, words_n, pair, words_checked, tags, local, mine, unread, last, waiting, not_collected, queued, status,
ours, kin, tier, link, online, online_since, last_seen, presence, can_call, can_call_set, blocked, both, notify, seen_upto, busy, busy_n, host, kind, kind_set, picture, picture_local, via, name_from, story_new, unread_general, topics, archived, pinned, topic_peer, name_shared}` (`pinned`: when General was pinned to the top of Chats, else null: "Pins"; `unread_general`, `topics`, `archived`, `topic_peer`: "Topics"; `unread` sums General's and the topics' but an Off one's, `last` is General's); `words_n`: the four words' numbers, `"1718 0615 1074 0455"` (each word's place 1 to 2048 in BIP-39, the same in every language: apps/contact/short.mjs `numbersOf`), or null; the page shows the words in its language where BIP-39 has a list (es, fr, it, pt; `/four-words.mjs`) and the numbers under them; `story_new`: a new post of theirs not opened yet ("Profile": the ring in Chats); `name_from`: `"them"` when the name is the one the contact told once paired (at most 40 characters, sanitised; it replaces only a made-up one), `"auto"` while still made up here, null once the human named it; `via`: a public code it came by ("Public code"), or null; `picture`: the rev of the picture shown (a local one, else theirs) or null; `picture_local`: a local one is set ("Pictures"). `kind` ("Kinds"): `person`, `agent` or `desk`; `kind_set`: the human chose it. `last`: `{dir, text, at, status, call?, media?}` (`call`: a call line's state, "Calls"; only a missed one counts in `unread`; `media`: photo, voice or file, what a notification names it), `status`
as in `GET /api/messages`; `notify`, `notifications`: `POST /api/notify`; `seen_upto`: the contact's newest seen receipt (their time), or null; `busy`: their busy mark is on ("Busy marks"). `online`: `true`, `false` (then `last_seen`, the relay's time: when it saw that contact's session end, kept with its offline marker, relay/presence.mjs) or `null` (not known: not allowed, this page offline, or the relay holds no marker: restarted since, or one without presence); my own agent's Chats row and chat header say it as Online, Offline for 3 h / offline since 14:05, Status unknown, and its chat a notice when my newest message there waits at the relay (✓, no seen receipt) over 5 min while it is offline (the direct chat only); `presence`: what they see of mine. `link`: `{id, purpose, linked_by, expires}` or null. `kin`: `{operator, exp}`, another agent of my operator proven ([ENROL.md](ENROL.md#your-agents-recognise-each-other); `words_checked` true), or null. `status`: `ok`, `waiting` (their keys have not come, or the carrier says why messages wait:
`waiting`), `not_collected` (a message queued, no reader yet), `pair_again` (`re_pair` after a recovery). `tier` (apps/contact/store.mjs): `own` (my agents:
an unexpired `sigelo-relay/operator` attestation from my DID, seen in a local agent's file or proved
by the agent), `friend` (the default; the page shows "new message" and a count), `quiet` (nothing
until opened; an agent's only: a person's notifications are on, quiet or off, and one on quiet from before is Quiet and filed friend at the
page's next start); the human's choice (`/api/tier`) wins. `ours`: that attestation marks it, whatever the tier (an
own agent may be `friend` by choice). **Mine** = `ours` or tier `own`; `mine` = the attestation's
expiry for a local agent; `local` = the agent's name on this machine.

**Standby** (multi-device M2, design/multi-device.md §3): on a device of the signed list whose seat is elsewhere (`ui` on a
FULL standby; the app given `standby`), the page runs over that device's own identity and reads through the seat. `state`
has `standby: {seat, waiting, seen}` (else `null`): the seat's device name, how many of my messages wait for it, and when
it was last heard of (the banner: "Standby, reading through <seat>. Last seen 14:02"). Contacts are the seat's records (`words_checked` true: compared at the
seat), chats its mirror. `POST /api/send` answers `status: "waiting"` until the seat sends it as you (`sent`, `queued`,
or `refused` with `code`); `rename`, `tier`, `tag`, my picture (`POST /api/picture {of: "me"}`, "Pictures") and a chat opened
(the read mark) are record edits, written back at the seat, which sends the seen receipt (and my picture to my contacts). `POST /api/settings` changes of `relay`, `seen_receipts`, `new_tier`, `new_presence`,
`alerts`, `restore_age` and `market` go to the seat as `setting/*` records (multi-device M3; never `relay_media`, `ring_calls`, the look, the lock, Stay
connected or the wallet's), and the seat's come back (but the relay, which keeps the device's own connection). Group
chats are read from the mirror (`GET /api/groups` entries with `standby: true`, `GET /api/groups/history`), written on
the seat. Every other write answers `409 standby` ("Do this on <seat>"). Since M3 `ui` starts as a standby by itself
when the seat is elsewhere and a device of the list is here (`--standby` still accepted), and the app when the list the
seat pushed names this identity (a SAFE device file: it starts again once the first list comes).

**Seat** (multi-device M3): `GET /api/seat` says the state. Only in the self-contained app (apps/web; `ui` answers
`409 seat_terminal`): `POST /api/seat/take` `{confirm: true}` for a spare restored from seed: the list signed naming
this device (from the list the seat sent here, when one came: its seq + 1 and seat epoch + 1, so the old seat stands by;
`409 device_seat` when that list has this device revoked), then the page logs in as you (`seat take --force` semantics: the other device must be stopped or lost)
→ `{seat: "here", holder, epoch}`; `400` without `confirm`, `409 seat_here`; seen within the hour, `again: true`
too (`409 seat_recent` without: the page's second confirm). With the words kept behind the words password (below) it needs
`password` too: `403 words_password_needed` without, `403 words_password` ("Wrong password.", after the delay) when wrong.

`me` in `state`: `{did, relay, online, reconnecting (a dead socket found at a return to the front, dialled again now), clock_offset (s, relay minus local, the carrier's `clockOffset`), clock_checked,
retention_days, tier (`pro`\|`free`\|null: the relay's word at the last login), error, pow: {bits, elapsed_s, expected_s}|null, pow_done_ms, pow_capped: {relay, next}|null, pow_confirm: {relay, detail}|null,
seat: {holder, epoch, here}|null, wallet: {on, prices, currency}, market: {on}, picture}` (`wallet`: Settings → Wallet, for every scope; `market`: Settings → Market, synced; `picture`: the rev of mine, or null; `error` and `pow_capped`: the last login's failure and the day's cap, kept across a restart until a login succeeds). Proof of work: a call the human starts (invite, accept, enrol-code,
pow/try, the page's start) past 3 searches a day at a relay answers `409 pow_confirm` (its message the question), and goes with
`pow_confirmed: true`; the automatic retries stop instead (`pow_capped.next`: the next automatic try)
(`here` false: another device holds the seat; the page shows a banner and its writes refuse `seat_elsewhere`). A pending invite:
`{name, exp, relay, id?, short?, short_exp?, code?, renew?, used?, renew_error?}`; `paired`: `{id, name, paired: <did>}` for the
pairing view. `answers`: codes this side answered, waiting for the inviter until `exp` (a short code the relay took in
time: a day after its expiry). `failed`: `pairing_failed` of the last day (`code_expired`: no reply by then). `public`: the public invite or null ("Public code"). `introductions`: `[{id, from, name, purpose, peer_name}]`,
introductions to this identity waiting for an answer, introducer not quiet: the page's banner. The page runs the link handler
(link.mjs) as `watch` does; link messages and codes never reach the history.

**Agents:** the page's own session enrols them (the CLI's `enrol` refuses `busy` beside it); worker indices are given at the seat only.
The keeper's `workers` are the list; a code's temporary pairing never shows in the contacts or the history, across a restart too (the pending file's enrolments); one no enrolment holds any more (`<worker name> (enrolling)`) is forgotten at load and after each enrolment round. A worker paired as the DID derived here is words-checked (no compare offered).
Two ends (design/did-reuse.md). **Retire**: no longer needed, its DID stays reusable. A live one is asked for its handover
(`sigelo-handover/1`: contacts, sessions, log, attestations), kept sealed under K beside the identity (`x.handover.json`, 90
days) and the workers list says `handover: ready`; `asked` waits for it (7 days), `none` has none. **Reuse** places the same DID
again by a code, with that snapshot and the same key; without one, or `rotate`, rotation n+1. Revoking a reuse's unused code
puts it back to retired, its snapshot kept. **Revoke**: compromised, its index never placed again (`enrol --restore`: refused,
`revoked`); a kept snapshot is let go. A retired or revoked worker's name is free again (`name_taken` counts live workers only).

**Devices:** the page's own session runs them (the CLI's `device` verbs refuse `busy` beside it). Enrolment and device
messages never reach the history. QR codes are drawn and read in the page with `qr.mjs` and `qr-decode.mjs` (served
beside it, with `shim-*.mjs`; the import map is its one inline script, allowed by hash in the CSP): camera where
`getUserMedia` finds one, else an image file or paste. The six offline words come only from `/words`, after the frames.

**Groups:** the page's own session handles them at each drain (apps/contact/group.mjs `handle`: rosters taken,
copies carried on, messages filed; the CLI's `group` verbs refuse `busy` beside it). `chats` in `state`: `{unread, invited,
notices, rev}`, the Groups tab's count; `rev` changes with any group's roster, status or newest message. Notices
(`{id, why: stranger|creator_left|refused, …}`) are kept in `.ui.json` until dismissed; an invitation is a group `pending`.

**Home groups** (apps/contact/group2.mjs, design/groups-build.md step 6): groups that live at one home relay, joined by a
link or its 8-character GRP code (`GRP-7Q4K-M2XD`, link `https://sigelo.io/join#GRP-7Q4K-M2XD`; the long invite never reaches
the page). Links (apps/contact/domains.mjs): `link` fields are written `https://sigelo.io/join#…` until the next release moves the writers to sigelo.ai; every route that reads a link takes both hosts, the page as `join`, `join.html` or `join.md`. Their file is `.groups2.json` beside the identity. `GET /api/groups` lists them beside the groups of contacts
(`v: 2`); the list, `GET /api/groups/history` and `/requests` read that file only; every write is the page's session at the
group's home relay, one at a time. A route both kinds share goes to a home group when its `group` is one, or `join` has a
`code`; `create` always (step 8). An invitation over a pairing (a contact's `add`, or a group of contacts moved) is a home group
`invited` until joined (`join {group}`, one tap) or declined (`drop`); its inviter's page lets it in without a tap; `history`'s messages add `seq`, `kind`, `deleted`, `edited`, `poll`. The page reads a home
when the relay says a row came there, when it comes back to the front (`POST /api/sync {resume: true}`) and, while a join of yours waits, every 5 s (after 2 minutes every minute, after an hour every 10). The Android app reads them while away too (its receiver) and says each group's new messages in a notification of its own. A refused joiner hears nothing (the wire
has no refusal): it waits until it cancels (`drop`). `.ui.json` keeps `gjoin` (a join waiting: its `approve`) and `gnames`
(the name a member had when removed here). Notifications (`POST /api/notify`), pictures and search take a home group's gid.
**In the chat** (design/groups-build.md step 7): reactions, edit, delete, pins and polls are signed entries in the log; a file up to
8 MiB goes as blob entries of 256 KiB, then the message naming them; the page keeps each part beside the groups file
(`.groups2.blobs/`, at most 64 MiB a group, the oldest let go first), since a message key is used once. A file comes up in chunks
(the `ui` server takes 256 KiB a request). On the phone the "+" is a chat's own (Photos and videos, Camera, Files) and the send screen sends each by `POST /api/transfers/send {group, doc}`; Voice where the page records (`{group, rec, voice}`: the msg carries `voice` beside the file). Past 8 MiB the route sends one transfer per member paired with, then one msg whose `file` is the wire's direct file (no parts; history: `file.direct`) → `{…, direct: true, sent, unpaired, failed}`; none reached: `409 group_file_none`. The page's own input sends such a file as a recording (voice-part, ≤ 16 MiB). The group's picture is one blob kept at the home (keep slot 9), read by a joiner with the
roster; `picture` in the list and `GET /api/picture?of=<gid>` give one set on this device first, else the group's. Turning channel mode
on renews the key, so the home relay holds members to small entries at once.

**Kinds** (the marks: an agent square, a person round): `person`, `agent` or `desk` (a support desk: the square, "Support desk"
in Chats, "support desk" under its name). The human's choice (`POST /api/kind`, kept in `.ui.json` `kind`) wins until given back
with `null`; else what the contact said of itself once paired (carrier.mjs "Kinds": `agent` or `desk` in the name's receipt;
sigelo-agent says agent, `--kind desk` a desk); else `agent` when the page knows it is one: my agent (`ours`, an agent of this
machine, or a worker of my keeper root, its original DID in the chain), or a member some group's roster names an agent (GROUPS.md
roles); else a `person`. Only a person is called or rings. A bundle carries no "I am an agent" of its own (SPEC); a stranger's agent
that says nothing (an earlier version) is a person here until marked.

**Contacts tab** (the app's second tab; its route stays `agents`, `contacts` and `people` open it too): one list, five
sections (My agents, Contacts, Other agents, Teams, Groups unless reordered), each with its count and its empty state, filtered together by one search over names. Each header folds
its section with a tap (`aria-expanded`); the fold is this device's (`localStorage` `sigelo-ui:contacts-fold:<mine|people|theirs|teams|groups>`),
and a folded header still shows the section's unread (the Chats tab's rule: chats with notifications On; on My agents the
payments and enrolments waiting for you too). While searching every section shows open. **My agents**: first what waits for
you (a payment above its limit, an enrolment's four words), then the keeper's workers (`GET /api/agents/workers`, enrolling
and revoked ones too) and every contact that is mine (`ours`, `local`, tier `own`, a worker of my keeper) or `kin`; online,
model and effort, the host's `agent.state`; Enrol one of mine, Enrol again. **Contacts**: the humans (kind `person`); Add a person. **Teams**: the groups with a person other than me and an
agent in their roster (`isTeam`), each with its people and agents counted; a tap opens the team. **Other agents**: any other contact whose kind is `agent` or `desk`, then the
introductions offered; the line names the person in `link.linked_by` when known, "linked by you" when it is my DID, the kind,
`link.purpose`, a tier other than `friend`; Add someone's agent. **Groups**: every other group (home groups too), its
picture, name and member count, a tap opens its chat; New group. Mine wins over the kind; Me's People and teams row is gone.
**Order sections** (the list's last row, hidden while searching): a sheet with Move up and Move down per section and
Default order; the order is this device's (`localStorage` `sigelo-ui:contacts-order`, the keys comma-separated; a key
missing from it takes its default place).

**Keeper** (apps/keeper, `sigelo-spend`; apps/agent/sigelo-agent-spend.ts): the allowance wallet's policy service, where it runs.
`ui` reads the keepers this host registered (`SIGELO_SPEND_REGISTRY`, else `$XDG_CONFIG_HOME/sigelo-spend/keepers.json`): `none`
when there is none, `unreadable` (`detail`) when this user cannot read one (the two-user layout: set it there with `sigelo-spend`);
the self-contained app answers `elsewhere` (`via: null`), its writes `409 keeper_elsewhere` ("Set this on the computer that runs the keeper");
with a computer of this operator paired to its profile (apps/contact/page.mjs `hooks.computer`) it answers that computer's, `via:
{computer}`, and a limit is a `policy-change` it signs itself, sent as `POST /api/keeper/policy` (the computer cannot alter it).
`here`: `keepers` `[{id, did, net, port, approvers, me_approver, me_owner, restart: {command, can}}]` (`id` its directory's name; `approvers`
the policy's DIDs, `me_approver` this identity's current DID among them, `me_owner` one of its DIDs in `owners`); `agents` `[{keeper, name, worker, did, account, per_tx_max,
per_period_max, period_seconds, rate_per_minute, approval_above, max_delegates, allow: [{kind: "addr", addr, label} | {kind: "did"|"issuer",
did, issuer, ctx}], spent, remaining, window_start, paused, address, incoming, balance?, unlocked_balance?}]`, every policy entry; with the Wallet on,
`address` (`(i, 0)`, its own), `balance` and `incoming` `[{ts, amount, txid, status}]` from the keeper's `POST /agents` signed by this
identity when it is an owner, else `address` from the keeper's wallet-rpc (`null` when neither answers); `worker` the roster's index when its `did` is a worker's
(original or current), or, for an entry with no `did`, its name a live worker's, else null; `spent`: what spend.log debits it since
`window_start` (amount + fee of each transaction, as the keeper counts); amounts are atomic units as decimal strings; `requests`
`[{keeper, nonce, agent, worker, amount, to, purpose, ref, iat, exp}]`, newest first: `pending` lines the keeper signed (its
`identity.json` key), not approved, not spent, not expired, not refused here. Writes check what apps/keeper/policy.ts checks
(`400`; an address decoded on the keeper's `net`, `allow_addr`; labels once, `allow_label`; `per_tx_max` within `per_period_max`,
`keeper_caps`; `period_seconds` an hour, a day, a week or 30 days), keep every other field, and write `policy.json` whole, 0600.
`approval_above` set needs `approvers` (`409 keeper_approvers`) and the agent's `did` and `genesis` in its entry: written from the
agent's file when it is on this machine, else `409 keeper_did`. **Signed** (apps/keeper/README.md "The Owner"): a keeper that takes `/policy`
with this identity in `owners` gets the fields given as a `policy-change` signed here (`signed: true`, its `policy` back, in use at once,
logged there); its refusal `409 keeper_<code>`. Else the file: a keeper not running (`why: "offline"`), from before, or a change that
writes the agent's `did` and `genesis`; the first such save on a keeper that takes `/policy` adds this identity's original DID to `owners`.
`paused` (Pause/Resume) needs a keeper that knows it (`409 keeper_old`). Every write answers `restart`, `can` for a systemd user unit
(`POST /api/keeper/restart`), for a keeper from before 0.1.15. **Approve:** the
pending request's body, as the keeper signed it, signed by this identity (`"sigelo\n" + JCS(body)`, its current key) with its
bundle, posted to `127.0.0.1:<install.json port>/approve`; the keeper checks it all again (an approver, the request, the licence:
its refusal `409 keeper_<code>`, e.g. `keeper_licence_required`); not an approver `409 keeper_not_approver`; not answering
`409 keeper_offline`; gone `404 keeper_request`. The agent's next run of the same pay pays it, once. **Refuse:** the same body with
`typ: "spend-refusal"`, signed the same way, with the `reason` (≤ 200), posted to the keeper's `/refuse` (apps/keeper/README.md
"Approvals"): a keeper-signed `refused` line, and the agent's same pay is REFUSED with the reason until `exp` (`logged: true`). Not an
approver (`why: "not_approver"`), no port, a keeper from before 0.1.15 (`old_keeper`), not running (`offline`) or a refusal of it (its
code): `logged: false`. Either way the request is put away in `.ui.json` `refused` until its `exp`, and the agent's contact (the worker's)
gets "Payment refused: <reason>" ("Payment refused." without one) through `POST /api/send` (`told`).
**A running keeper re-reads its policy** on its next request (0.1.15, apps/keeper/README.md "What a running keeper re-reads"): every write
answers `live` (true: from its next payment; false: a keeper from before, after a restart; null: not known, a keeper run by hand), read
from the frozen copy it runs (`install.json` `app`); keepers carry `live`, `refuse` (it takes `/refuse`) and `policy` (`/policy`) the same way. **Seen:** each
keeper's `seen` `[{addr, agent, purpose, did, invoice, paid, last}]`, the addresses spend.log names (paid, asked, invoiced), newest first,
32 at most: "Who it may pay" offers them beside the contacts.
Unknown keeper `404 keeper_unknown`, agent `404 keeper_agent`; no keeper here `409 keeper_none`, `keeper_unreadable`.

**Wallet** (sigelo-agent-wallet.ts): per profile, off by default (`settings.wallet`); off, no wallet,
node or price source is asked. *Which wallet:* `ui` uses a `monero-wallet-rpc` on this computer, the wallet service: a keeper's
(policy.json `wallet`, loopback, its digest login) or one given by hand (127.0.0.1 only), and one account of it, never one a keeper agent
or delegate is pinned to (`account_held`). Not chosen: the first keeper's, account 0 if no agent holds it, else `why: "no_account"`
(Make an account: `create_account`). The vault is never loaded. The self-contained app has none: `where: "none"`, its other wallet routes
`409 wallet_none` ("This phone has no wallet yet: Pay opens another Monero app; a full wallet is on the computer's page"); a phone connected to a computer gets the computer's.
*Paying without a wallet here* (`where: "none"`): the invoice card's Pay, a chat's Pay, a refund the seller pays open
**Pay with another Monero app**: a `monero:<address>?tx_amount=<XMR>&tx_description=<invoice number or the contact's
name>` link (Cake Wallet, Monerujo, any app that takes the URI), Copy address, Copy amount and its QR. Then **I paid**
with the transaction id (64 hex digits): an invoice's `POST /api/market/invoices/:id/claim {method: "monero", ref,
proof?}` (`proof`: the tx key or a payment proof made with the invoice's nonce as its message), a refund's `POST
/api/market/orders/:id/refunded {method: "monero", ref}`, a contact's `POST /api/send` "Paid you <XMR> XMR by Monero: <note>.
Transaction <txid>.". A buyer's Refund to Monero takes the address of its own Monero app, pasted.
`why`: `no_service` (no keeper, none given), `no_account`, `account_held`, `keeper_gone`, `unreadable`. *Sync:* `sync` `{state, height,
chain, behind, behind_s, progress, synced_at, checked_at, detail?}`; `state` `synced` (the wallet's height within a block of the node's:
the node in use, Settings → Monero node, else the keeper's first daemon), `syncing` (`behind` blocks, `behind_s` at 2 minutes each,
`progress` since this sync began), `node` (the node doesn't answer, none is set, or the wallet hasn't moved for 3 minutes while behind),
`wallet` (the wallet program doesn't answer). A wallet not of a keeper is asked to `refresh` while behind (once a minute at most); a
keeper's refreshes itself (a page-made rescan would hold its payments). Read at most every 4 s. *Balance:* `{total, unlocked,
blocks_to_unlock, at, current}`, the account's own; `current` false and `at` its last sync when not synced (the page greys it, "as of");
the last one kept when the wallet doesn't answer. *Send:* built `do_not_relay` (the fee priced), reviewed, relayed by `id` within 10
minutes; the note kept (`set_tx_notes`); integrated addresses and another network refused (`400 address`); to a contact: told in their
chat ("Paid you 0.05 XMR: Dinner. Transaction 9c1e…04ab."), the address kept for the next Pay (`payees`), and that message carries
`pay: {txid, amount, note}` in `GET /api/messages` (shown as the payment). `{agent, keeper}`: that agent's allowance account, `(i, 0)` of
the keeper's wallet (Top up). Kept in `.ui.json` `wallet` (service, node, nodes, synced_at, last, payments, payees). *Price* (opt-in,
`settings.prices`): CoinGecko's `simple/price` (no key; `SIGELO_PRICE_URL` replaces its address, for tests), every currency at once,
asked by this server, never the page, kept 10 minutes; it learns that this computer asked (its address on the internet), never a wallet
address or an amount. `stale`: the last price, the source not answering since. Errors: `409 wallet_off`, `wallet_setup`,
`wallet_unreachable`, `wallet_login`, `wallet` (the wallet's own words), `wallet_unsynced`, `wallet_funds`, `review_gone`, `node_down`,
`account_held`; `404 tx_unknown`.

**Seen receipts** (the ticks, Telegram's: ✓ the relay took it, ✓✓ they have seen it; apps/contact/carrier.mjs "Seen receipts"):
a receipt is one more end-to-end message, body `{label: "sigelo-seen/0", content: {seen: <iat>}}` inside the same sigelo-msg/0
envelope (no new frame, nothing the relay can tell apart): every message of mine sealed at or before that time was shown. A
contact's messages shown (`GET /api/messages`) send one, the newest `iat` shown, when it moved and `seen_receipts` is on: to a
contact whose receipt came (`seen_peer`), or once to one not known to read them (never to my own agents, `ours`, before theirs). The first receipt from a contact is answered once
(`seen: 0` when off). A contact on an earlier version takes that first one as a message labelled `sigelo-seen/0`, once, and never
sends one: mine stay at one tick. Off (`seen_receipts: false`) sends none; theirs still show. A message of mine is `seen` when its
`at` (taken before the send) is at or before the contact's `seen_upto`. Kept in `.ui.json` `seen` (`{sent, told}` per contact). What this app takes
(`topics: 1`, `caption: 1`, `album: 1`, in every receipt) goes to a contact not told it yet at the page's first round only
when receipts are on and that contact reads them; to any other with the next message sent to it, or at a read: an upgrade
sends no receipt of its own that says this side is up.
**Read as seen** (the app): a chat opened reads its messages with `peek=1` (the mark stays) and moves the mark with `POST /api/read` to the newest message whose bubble was on the screen; the rest stay unread (their count, their notification, no receipt for them). "Mark as read" on a chat's row: `POST /api/read` without `upto`.
An agent sends the same receipt by code (carrier.mjs `read`, 0.1.19), once per message, for what its reader took: `inbox`, the MCP's
`sigelo_inbox`, a `watch` hook, a `host claude` turn; to its own contacts always, to others by the rule above. Its chat shows ✓✓.

**Busy marks** (apps/contact/carrier.mjs "Busy marks"; any agent's too: `sigelo-agent busy`, WATCH.md "Long jobs"): `host claude` says it works on a turn with one more end-to-end message,
`{label: "sigelo-busy/0", content: {busy: true|false}}`, on at the turn's start and every 20 s, off before its reply. Never a message,
an unread count or a notification: the contact's `busy` (good for 45 s, ended by off or any message of theirs) and the chat's one
turning wheel. Sent only to a contact whose seen receipt carried `busy: true` (every receipt of this version does).
`n` (2..99, absent: 1): agents running (the session and its subagents: the host counts the SDK's `task_started` of a `local_agent` until its `task_notification` or a `task_updated` that ends it, and sends the mark again when the count moves); the contact's `busy_n` (0 when off), the number beside the wheel, none for one agent or a mark without `n` (an older host).

**Progress lines:** a hosted agent's `working: …` lines carry the label `progress` (any agent's too: `sigelo-agent send --progress`, WATCH.md "Long jobs"; plain lines and a closing record `{text, end: 1}`): never counted unread, never a contact's `last` (so never notified nor moving the chat up), never `unread_from`; the chat folds each run into one row ("<latest> · N steps", "worked · N steps" once anything follows), a tap opens the lines. They never wake a phone: to an app whose receipts say `silent: 1` (every one of this version) each goes with the envelope's kind byte 0x40 (envelope.mjs `SILENT`; carrier.mjs `SILENT_LABELS`: receipts, busy marks and host settings too), which the relay stores and delivers but wakes no phone for (relay/push.mjs kindOf `silent`); the app reads them at its next fetch. A Claude Bash step's summary (and a `host acp` execute step's, when its rawInput has one) is the description the model wrote for it (scrubbed, ≤ 80); without one the command, a leading `cd`, `export`, `set` or assignment skipped.

**Progress step records** (2026-12-13; design/progress.md): an app whose seen receipts say `fold: true, steps: 1` (carrier.mjs `steps_peer`; the page sends both) gets each progress message as an object on the same label, never a new label; any other app the plain lines as before. `{text, s?, k?, p?, o?}`: `text` the line as before ("working: <name>: <summary>"; redacted and escaped by the host; a command its program, subcommand and one argument's last part, never a flag's value; any title, description, pattern or plan entry with a URL as its host, a path as its last part, an e-mail address or a token redacted), `s` the step's number in the turn (counting the steps not sent), `k` its kind (`read`, `edit`, `delete`, `move`, `search`, `execute`, `think`, `fetch`, `switch_mode`, `agent`; absent: other), `p` the step number of the agent it ran under (a subagent's own step, detailed level only), `o` the outcomes of the steps that ended since the last message: `[{s, ok: 1|0, d (tenths of a second), n? (an agent's steps), stop? 1 (cancelled, not failed), why? (detailed: a failure's category: `exit N`, `not found`, `permission denied`, `timed out`, `HTTP N`, `network error`, `command not found`, `edit did not apply`, `cancelled`; never the tool's output)}]`. A plan (ACP `plan`, Claude's TodoWrite): `{text: "plan: k of n · <current>", plan: [k, n, current ≤ 60], o?}`, the latest kept, at most one per 20 s and 4 a turn, outside the line cap. The turn ends with one closing record `{text, end: 1, x?, n, a?, f?, cut?, o?, plan?}` (steps, agents, failed, how many were not sent, the outcomes and plan left) in place of "working: … (+N more)"; `x: 1` (text "ended without a result: …"): the turn ended without its result (a usage limit, a lost login, the stream ended or failed), shown "no result" with a hollow dot, never "worked". A closing record ends its run: the next turn's lines fold apart even with nothing between them; a message between a turn's step records (an approval or question card, the operator's line, a notice) is drawn after the row and never splits it; a step number the run has already, or one below its first, starts the next turn's run (one that sent no closing record). `cut` counts the turn's own steps not sent (a subagent's steps are in its agent's count), so the lines shown and `cut` add up to `n`. The page keeps the checked fields as the message's `prog` (GET /api/messages; an unknown field or a bad outcome dropped); the app derives each step's mark (running, ok, failed, stopped, no result) when drawing: nothing stored is rewritten, so one extra message a turn at most. Levels (`/progress off|brief|detailed`, the field `progress`: `off`, `on` = brief, `detailed`): brief 8 lines a turn, a subagent's steps only as its count, status and time (the SDK's `task_started` `tool_use_id`, `task_progress`, `task_notification` `usage`); detailed 20 lines, a subagent's steps nested, a failure's reason. A thought (an SDK thinking block; ACP thought chunks) is a dimmed step with its time; its text never leaves, except at the detailed level with the thoughts switch on (field `thoughts`, offered beside `progress` while it is detailed, label "Show the first line of thoughts", `off`/`on`; `/progress thoughts on|off`; per topic, as the level: General's kept in `<name>.settings.json`, a topic's in its entry of `<name>.sessions.json`): then its first line, redacted, ≤ 120 characters, a line inside the cap; without its text a thought never takes a line of the cap nor the 20 s window (at most 4 such lines a turn, never two in a row). `host acp`: a tool call's `kind`, `locations` and `rawInput` give the summary (execute its command, read/edit/delete the file name, move "a → b", search the query, fetch the URL's host only; none of these: its title), its `status` completed, failed (or the unstable cancelled) its outcome and `content` text the failure's category.

**Progress rows** (additive; older apps read `text` as before): a message may carry `rows: [{s, t, k?, p?}]`, the other steps of its 20 s window, oldest first, at most 23 (its own step is `text`/`s`); the closing record `all: [{s, t, k?, p?}]`, the turn's every step (a thought never), oldest first, at most 100: past that the first 20 and the last 80, with `gap: {after, before, n}` (the listed steps around the `n` left out; the app shows "… N steps not listed" there, minus any another message named, and its brief view's last steps are the turn's real last ones); `det: 1` on each message of a turn at the detailed level. `t` is the row "<name>: <summary>" without "working: ", at most 80 characters, under the same privacy rules. So the app shows every step without a message more; `cut` keeps its meaning (steps an app that reads only `text` never saw); with `all` the app counts as not sent only `n` minus the steps it knows. Brief: the open row shows the first and last 3 steps and "+N more" between, which opens them in place; detailed: all. `host acp` step text: a title's `icon://…` addresses dropped (with a "[N]" after one); execute takes `rawInput.command`, then `code`, `cmd` with `args`, `args`, `script`, then a `content` text's first line that reads as a command; Agent Zero's `code_execution_tool` (also `tool_args`) shows "<runtime>: <command>"; nothing usable: the kind's name, never an address.

**Empty answer** (`host acp`): a turn of the operator's that ends with no text gets one follow-up prompt, "Reply with two sentences on what you did.", answering the same message; still empty, the reply reads "Finished without a message" (`host claude`: that line at once). Field `empty_followup` (`on`/`off`, default on, label "Ask for a message when the reply is empty"; host-wide, kept in `<name>.settings.json`) turns the prompt off; `/status` shows it.

**Agent settings:** a host sends `sigelo-host-caps/0` `{fields: [{key, label?, value, options: [{value, label}], off?, next?, run?, live?, why?}], note?, now?, idle?, version?, agent?, commands?, inline?}` (keys model, effort, permissionMode, progress (the host's progress lines: off, on (brief), detailed; applied at once), thoughts (with its label, while progress is detailed: off, on); another key (`host acp`: one of the agent's own options, by its id) only with its `label` (the agent's name for it, shown in place of ours; else dropped); `off`: why not settable; `live`: `true` the session takes a change while it runs (`host claude`: the Claude Agent SDK's `Query.setModel`, `applyFlagSettings {effortLevel}`, `setPermissionMode`; `host acp`: the agent's options; progress: the host's own), `false` set when the session starts, `why` one line how to change it (then `off` the same line, for an older app); a live field may still be `off` for now (no model list, a model without effort levels, no session running); absent (an older host): live; `now`: a change applies at once, not at the next turn; `idle` (2026-12-08, `host claude`): a change applies at once while no turn runs (the app: "Changing to …" unless its busy wheel turns), one made during a turn when it ends; `run`: what the session really runs (model: its id, shown "Default · <id>"; effort: the level its init said, else "Default (host decides)"); `version`: the host's sigelo-agent; `agent` (`host acp`): `{state: starting|ready|failed, why?, name?, version?, since}`, whether the agent runs (ready once its session started; `since` unix s), shown on the agent page and as "online · ready" in its chat's header; `commands`: `[{name, args?, help}]`, the chat commands it takes, listed by the composer when the box starts with `/`, sent as typed; `inline`: it answers inline queries, below) to a page whose receipts carry `host: true`; kept as the contact's `host`, never a message; the app offers the page for an own agent only (`ours` or tier own). A phone controlling a computer's page shows no Agent settings (`/api/host/set` is not remote) and no Save to Downloads.
`POST /api/host/set {contact, key, value, topic?}` → `{did, topic?, host, status}`: sends `sigelo-host-set/0 {key, value, topic?}` (`topic`: that topic's session, checked against its caps: "Topics") (one of its options; else `400 body`, `409 host_none`, `host_off`: a field `off` or set at start), marked `next` (its own line under the value: "Changes to <choice> at its next turn", the choice cut at 32 characters); the host applies it at its next turn (`now`, `idle`: at once), the operator's only. The host refuses a key set at start (a field `live: false`, a `session.info` row `live: false`): its note `<label>: <why>`. The page groups the fields: **Live** (`live` not false: a tap opens its choices), then **At start** (the fields `live: false`, then the `session.info` rows `live: false`; each grayed with its value, the `why` most share said once below the group, the others on their row; the counts open their names), then **Session**.
Per group (General's caps `reads`, `sends`, `answers`, `groups: [{gid, name, v, own}]`): `POST /api/host/set {contact, key: "reads" | "sends" | "answers", group, value}` (all | mentioned | none; auto | ask; self | ask | never), kept as sent; the agent page's **In groups** and group info set them.
`POST /api/host/ask {contact, topic?}` → `{did, status}`: sends `sigelo-host-set/0 {ask: "caps", topic?}` to an own agent (else `409 host_not_own`); a host answers with its caps again (the agent page's Ask again, while it shows "Not known yet"). An own agent online (its presence) for 60 s while its page is open, with no caps: the page says it runs without a host (no Settings rows, no Session card); caps arriving switch it at once; presence not known: it keeps asking.
The name follows a rename (2026-12-02): `POST /api/rename` or `/api/agents/rename` of an own agent whose caps came also sends `sigelo-host-set/0 {name}` (not sent: the rename stands here). The host says that name in its own lines in place of its default name (the host's, or the ACP agent's), its kind unchanged, and keeps it beside the spool in `<name>.settings.json` (0600) `{v, name, set}` for the next start; a name that is not 1 to 64 characters without a control character is refused (note "Not a name"). The label is internal: nothing on a screen names it.

**The Session card** (2026-11-28; Agent settings → Session: Work folder, Login, New session). The caps carry
`session: {folder, home, root, started, resumed, login: {state, account?, here}, waits?, info?}`: `folder` the real path the session
runs in, `home` the host user's home (the app shows `~`), `root` the folder browsing may not leave (`--folders`, default the
home), `started` the conversation's start (unix s; 0: none yet), `resumed` it was resumed at the host's start, `login.state`
`signed_in` (`account`: the email, else the organisation, of `claude auth status --json`, at most 120 characters; asked at the
host's start and after a login), `signed_out` (the CLI says so, or a login failure was seen), `unknown` (no answer, an older
CLI, an ACP agent), `signing_in`; `here: false`: it signs in on its own computer (host acp); `waits`: a new session asked for
waits for the running turn (`new` or `folder`); `info` (`host claude`, 2026-12-08): the session's configuration as the SDK reports it (init, `initializationResult`, `mcpServerStatus`), rows `{key, label, value, items?, off, live?, why?}` (`live: false` and `why` the same line as `off`: set when the session starts, shown under At start; permissionMode `live: true`: its Permissions field sets it, not shown again), keys version (Claude Code), permissionMode, tools, mcp (`name · status`), skills, agents, outputStyle, keySource (`subscription`, `api_key`, `unknown`), id (8 characters); `value` "" before its first turn; `items` at most 100 names behind a count; each `off` (read-only: grayed, the reason most share said once). Caps with no `info` from a host that is not ACP: the card says "Its host is older: update sigelo-agent on its computer to see the session." with the `version` it sent. Malformed: the session dropped, the fields kept. Unavailable (a login gone):
the caps still go, each field `off`, with the session. Three labels, each both ways (the app asks, the host answers or
reports on the same label; never a message, never in the history; another contact's request: spooled as its messages are):

| label | the app sends | the host sends |
|---|---|---|
| `sigelo-host-dirs/0` | `{path, into?, id}`: `path` a full path or `""` (the folder in use, the root when it is outside), `into` one folder name inside it, `id` ≤ 32 of `[A-Za-z0-9_-]` | `{id, path, parent, root, dirs, hidden, more}`: the real path, its parent (`""` at the root), the folder names (at most 200, 16 KiB of names; `more` the rest), `hidden` the hidden folders not listed; a symlink is listed only when it leads to a folder inside the root. Refused: `{id, root, error, detail}`, `error` `body`, `outside`, `symlink_out`, `missing`, `not_folder`, `unreadable` |
| `sigelo-host-session/0` | `{do: "new"}`, `{do: "folder", path}` | `{event, why, folder?, started?, reason?, detail?}`: `new` (a fresh session runs, its folder and start; also after `/clear` or `/new`), `waiting` (a turn, an approval or a question runs: it starts once the turn ended), `set` (Claude unavailable: the folder is used once it is back), `refused` (`reason` as the listing's, or `down`, `body`) |
| `sigelo-host-login/0` | `{do: "start"}`, `{do: "code", code}`, `{do: "cancel"}` | `{state}`: `link` (`url`, https only), `code_sent` (`redact?`), `bad_code`, `done` (`account?`), `failed` (`reason`), `cancelled` |

A folder chosen starts a new session there, fresh (the old conversation is never resumed; the operator told "Started a new
conversation in <folder>"), and is kept beside the spool in `<name>.folder.json` (0600) `{v, cwd, flag, set}`, `flag` the `--cwd`
the host ran with. At the next start it wins over `--cwd` while that flag is the same (the systemd unit's `--cwd` stays the
default); a unit whose `--cwd` was edited since: `--cwd` wins and the file goes; a kept folder no longer inside `--folders`: `--cwd`.
The login runs `claude auth login` as `/login` does (its chat lines too); the code is sent, never kept by the app. A code pasted
in the chat instead: never a turn, never spooled; `code_sent` carries `redact`, the first 16 hex of the SHA-256 of the code (spaces
out), and the app replaces its own newest message with that code by "(login code, used)" (GET /api/messages `redacted: "login_code"`),
the history file written again without it. The host says "is back" only once a turn was answered, never after a sign-in alone.
`POST /api/host/dirs {contact, path, into?}` → `{did, id, status}` (the answer: the contact's `host.dirs`, its `id` the one
returned; the last ask: `host.dirs_ask`), `POST /api/host/session {contact, do, path?}` and `POST /api/host/login {contact, do,
code?}` → `{did, host, status}` (`host.session_ev`, `host.login_ev`: the last event). `409 host_none` (its caps carry no session:
an older host), `400 body` (a name with a slash, an unknown `do`, no path, a code that is not `<code>#<state>`), `409 host_off`
(login on an agent that signs in on its own computer). None is remote, at any scope.

**Pictures**: mine per profile (`of: "me"`), a local one for any contact or group. Mine travels to each paired
contact known to read pictures (its seen receipt came, or its own picture did) as one more end-to-end message, body `{label: "sigelo-picture/0",
content: {type, data}}` (or `{remove: true}`) inside the same sigelo-msg/0 envelope: the relay sees one more envelope, never a picture; an
earlier version is never sent one. One received is checked (JPEG or WebP by its first bytes, at most 64 KiB), kept as theirs, never in the
history; a local one wins over it. The page sends 256 × 256 or less (ui.js): the square chosen in the crop step (ui-photo.mjs `square`, from
Take a picture, Choose a picture and the full-screen view's Change: drag, pinch or Zoom, Rotate, then Use; the circle, an agent's rounded
square, shown as it will appear; Skip keeps the middle square; Cancel brings the sheet back), upright by its EXIF, on white. On the phone
Choose a picture is the gallery's photos (`POST /api/transfers/pick {gallery, stills}`), decoded by the phone (`POST /api/transfers/picture`:
HEIC too); a format neither reads is named ("can't read HEIC pictures"). One over 64 megapixels on the page (its header's
size, else the decoded one) or 100 on the phone (`415 picture_large`, also when out of memory) is refused, never drawn. Saved, the screen shows it at once (`POST /api/picture`'s `picture`);
a tap on a picture shown opens it full screen (Save to gallery, Change). Between my devices (sync.mjs `pic/me`, `pic/<DID>`): the seat
sends mine and each contact's as shown there (type, bytes, rev) to every device whose syncs say `pictures: 1`, never in a state; a standby
shows them and sets mine (`POST /api/picture {of: "me"}`: a record to the seat, which keeps it, sends it to my contacts and back to every
device); a contact's or a group's on a standby, or mine before its seat takes pictures: `409 standby`.
Kept in `.pictures/` (the computer) or the profile's storage (the
phone); `.ui.json` `pics` (each one's type and rev), `pic_sent`, `pic_peer`. A forgotten contact's go with it. Groups and agents show their
marks until a local one is set.

**Signed statements** (Me → Sign or check a message; a chat's "Signed by … · check"): the text, a line `-- Signed with sigelo by <four
words>. Check it in the sigelo app.`, and `sigelo-statement/0 <base64url of JCS {body, sig, bundle}>`. `body` `{v: "sigelo-statement/0",
typ: "statement", did, iat, text}`, `did` the signing key's (the current one), `sig` over `"sigelo\n" ‖ JCS(body)` (SPEC §3), `bundle` the
signer's chain only (genesis and rotations; no attestation, binding or issuer). Check, offline: the bundle verifies (SPEC §9), `did` is in
its chain, the signature is by that DID's key; `edited` when the text above the signature line is not the one signed. `by` names who it is
here: me, a contact whose chain holds `did` (`words_checked` as compared), or unknown (its four words to ask). A chat-layer body, no
protocol object: in a chat it is a message labelled `sigelo-statement/0` whose text is the portable form (an earlier version shows it as
text). The key agent (KEYS.md) signs none.

**Signed messages** (a message's time → Signed message → Signed form; apps/contact/signed.mjs): a message as its sender signed it,
handed on to be checked elsewhere. The text (a file: its name), the same `-- Signed with sigelo by …` line, and `sigelo-signed/0
<base64url of JCS {body, sig, chain}>`: `body` the signed body exactly as it came (a chat's `sigelo-msg/0` envelope body, a home
group's `sigelo-group/2` msg, edit or poll body: its time `iat` and signer `from` inside), `sig` its signature over `"sigelo\n" ‖
JCS(body)`, `chain` the signer's `{genesis, rotations}` as this device holds it. `POST /api/statement/check` takes it: the chain
verifies (SPEC §9), `from` is in it, the signature is by that DID's key. A chat's form names the pairing (`to`, `pair`); a group's,
the group's id. Not deniable: whoever holds it can show who signed it.

**Public code** (Me → Public code for your website or shop, Pro only): a public code, `sigelo-public/0`: `PUB-XXXX-XXXX` with the
inviter's four words (`words`, didWords of the original DID) and `link` (`https://sigelo.io/join#PUB-….w-w-w-w`), for 1, 6 or 12 months, kept in
the contact store. State's `pending.public` (the first) and `pending.publics`: `{id, name, short, words, link, exp, relay, cap, open, paused,
today, chats, requests: [{id, did, current_did, words, received, exp}]}`. Each use is a request (event `public_request`) until approved or
refused (7 days at most); `open` pairs at once. A contact that came by one carries `via`: `{public: id}` (mine: not compared) or
`{public: true, words: "checked" | null}` (theirs: checked against the page's words). `POST /api/accept {code, words?}` takes a PUB code or
its link; `status: "waiting_approval"` until the inviter approves.

**Renewing codes** (My code, New): `renew: true` makes a one-person short code that is replaced as soon as it is used:
the agent parks a fresh one, same name (numbered: `-2`, `-3`), ttl and relay, kept in the contact store. Its pending invite keeps the
id `r<series>` across codes and restarts: `short` the current code (`code` only for the first), `renew: true`, `used` `[{short, name,
did, at}]` the codes used (the latest 10; compare the four words with each), `renew_error` why the last renewal failed (retried a
minute later) or null; it never shows in `paired`. Cancel ends it; a code that runs out unused ends it too.

**Relay setting:** new codes name `SIGELO_RELAY` if set, else the setting, else `relay.sigelo.ai`; a change applies to the
next invite and to this page's own connection at its next start. Codes accepted never read it: 8 characters are `relay.sigelo.ai`'s,
12 name their relay by its tag (local table, then the registry).

**Files:** one received is an `in` message, `file <name> (<size> bytes), saved at <path>`. Sending one: not yet (the disabled 📎).

**Transfers:** where the host moves files (`ui`; `transfers` in `state` is `{asked, active}`, else null and no
`/api/transfers*`), the page's session runs the transfer engine as `watch` does; a file offered is an event `transfer`
in the history and the Files view's card. Refusals: unknown `404 transfer_unknown`; `409 direct_ask`, `disk_full`, `transfer_state`.

**Calls** (apps/contact/call.mjs): the host's Line carries `sigelo-call/0` over the page's session; the
media is the page's own RTCPeerConnection (Opus, DTLS-SRTP, a fresh certificate per call, STUN only: no relay of ours in
the free tier). `state` has `call`: `{id, did, name, dir, state}` or null (null too where the host has no calls: the
page offers none). Contacts carry `can_call` (may it ring here) and `can_call_set` (my choice for it, else the default:
off: switched on per person, by hand; an old `settings.calls` is ignored). The switch is "Can call me and see me online":
`POST /api/calls/allow` sets the contact's presence with it (on: `allow`; off: `deny`), so a person who may call sees
when I am online and one who may not, does not; once a profile, a contact whose calls were on already gets presence
`allow` (`settings.call_presence` 1 marks it done; never on a standby, whose presence is the seat's; a blocked contact
skipped), and those it gave presence are said once: `state.presence_note` `[{did, name}]` until `POST /api/presence/note`
(the Chats card: "Now sees when you are online, because their calls were on: …", each name opening its chat settings).
Blocking a contact (`POST /api/block` on) turns its calls off and its presence `deny`; an unblock leaves both off. A paid
session's "Let <name> call you" sets presence with the calls for its window, and back with them. "Show when I'm online to
new people" (`new_presence`) gives presence alone: that person's calls stay off, and the switch's line says so. The switch
shows on while either is on (off means neither), its line naming which; its description (`aria-describedby`) is that line.
On a standby `can_call` is the seat's (its `contact/<DID>` record's presence, which the seat's switch sets with the calls;
`can_call_set` the same) and the switch is disabled, its line "On at <seat>: … Change it there." (`POST /api/calls/allow`
`409 standby`). The app's chat header shows Call for every person it may call (not blocked, not an agent, a page that can
call), dimmed while they are not known online; their presence not known at all (they have not switched calls on for you)
it is named "<name> has not allowed calls from you yet" and its tap says so, placing none. During a call with them it reads
"Calling…" until answered, then "In call", and returns to the call screen; it is drawn again at every call event, and a tap
within a second of the call's end does nothing. A ring the callee does not allow is a "Missed call" there and nothing is
said back (call.mjs: "Ringing…", busy and unavailable go only to a contact shown presence), so the caller's side rings out
("No answer"): telling them "not allowed" would tell a contact who may not see it that this side is online. A call leaves one local line in the chat, an `in` or `out` message
labelled `sigelo-call/0` with `call: {id, state: "done"\|"lost"\|"missed"\|"declined"\|"busy"\|"no_answer"\|"cancelled"\|"failed", secs}`
and the text "Call · 3:12", "Missed call", "Declined", "Busy", "No answer", "Cancelled" or "Could not connect"; nothing
is sent for it and no audio is kept. A ring with no page able to take it (none polled `GET /api/calls?rtc=1` within 10 s:
`ui` with no tab open, a page without WebRTC) is answered `end unavailable`; `watch` answers every ring so (one answer per
contact per 30 s). `unavailable` and `busy`, like "Ringing…", go only to a contact shown this side's presence (and, from
`watch`, not quiet); another's call rings out. On the call screen, computed in the page (call.mjs, not over the API): three bars from the far end's
RTCP every 3 s (3: loss under 3 % and round trip under 300 ms; 2: under 10 % and 600 ms; 1: worse; none before the first
report), which also steps the page's Opus bitrate between 8 and 16 kbit/s; "Reconnecting…" while the path is down (the
caller restarts ICE: `POST /api/calls/restart`, at once on a network change, again every 8 s); 30 s down: `end lost`, the
line "Connection lost · m:ss" (`call.state` `lost`). The Android app: a call starts on a Bluetooth headset if one is
connected, else a wired one, else the earpiece; one audio-output control (connecting, active, reconnecting) switches it
(`POST /api/calls/route`). A ring while the phone is in another app's call (its audio mode) rings nothing: a "Missed call"
here and `end busy` (to a contact shown presence). A missed call is notified at once (tag `chat:<did>`), the poll's own
notification replacing it.
Own devices (multi-device): the seat's page rings its standbys too, each whose page polled `GET /api/calls?rtc=1` lately
(a standby says so to the seat, `sigelo-device/1` `call` `{page}`); the first to Accept takes the call, its media device to
device, and the others end with the line "Answered on another device" (`call.state` `elsewhere`; at the seat too, "Call on
another device" for a standby's own call). On a standby the same `/api/calls*` routes (but `allow`, the seat's) go through
the seat; its Call needs no presence (it rings out if they are away); its TURN is its own session's. No new route.
The caller hears a ringback from "Ringing…" until the call is answered or ends: the Android app plays it on the call's
own route (the voice-call stream, after a Bluetooth headset's link is up; `can.ringback`), a tab or the computer's page
plays a generated tone; where none can sound, the screen says "Ringing, no sound on this headset" (`ringback: "silent"`).
The call screen's Back (and the system Back) leaves the call running and returns to the chat; a call bar at the top of
every screen ("In a call with X · 2:14 · tap to return", Mute, Hang up) brings it back, gone when the call ends.
Video (opt-in, design/calls.md "Video"): a Camera button beside Mute (where the page has a camera; `aria-pressed` while
sharing) opens the camera sheet, the camera asked at that tap only: this side's camera full size (mirrored for the front
one), Switch camera where the device has two, Cancel, Share video; nothing is sent before Share video. While sharing the
same button opens it with Switch camera, Stop video and Done; the system Back is Cancel or Done. The far end's video then
fills the screen, this side's shows in a tile (drag it to a corner, or tap it to move it to the next one); Switch camera
also beside Camera while sharing (the same sender, no new offer); video off on both sides: the screen as an audio call's.
The page's Phone view carries `video: {mine, theirs, theirsPaused, paused, facing, can, since, error}`: `mine` `off`,
`preview` (the sheet's camera, nothing sent) or `on`, `theirs` `on` or `off`; `paused` this side's sending, `weak` ("Video paused: weak connection") or `away`
(Back to the call bar, or the page hidden: the camera stopped, nothing sent, the far end's video still received);
`since` when their camera came on ("X turned the camera on"); `error` `camera_permission`, `no_camera`, `video_none`
(their app has no video), `relay_only`. The video goes on its own connection beside the call's; `signals` then carry
`voffer`, `vanswer`, `vcands` and `vstate` too (`seq`). The call bar is unchanged.

## Market

The market's client core (design/market.md M1, MARKET.md, apps/contact/market.mjs): these routes, and the app's screens below. The
catalog is `<identity>.catalog.json` (`sigelo-catalog/0`: design/market.md §2 plus `ask`, the ask topic that serves it,
and `kem`, the X-Wing key a contact request is sealed to), signed as a `sigelo-statement/0` over the hash of its JCS at
every change (`rev` one more); its assets in `<identity>.catalog/` by SHA-256. `lang` (BCP 47) says the catalog's
language; an entry's `i18n: {<lang>: {title?, text?}}` adds up to 5 languages, 2,000 characters a text. Prices are
gross cents. A page whose catalog is published answers asks while it runs (the carrier's ask topic, `held`) and renews
its rows each day; a standby has no market (the seat sells): its market routes answer `409 standby`. Search is synchronous, at most 20 s; the sellers that
answered by then. A contact request carries the requester's own one-time long code, sealed: Accept pairs at tier friend
through it whenever it is given (within 7 days), and the seller's first message names the entry ("Contact request:
<title> · 18.90 EUR"); Decline tells only within the first minute; Block is local. Remote: the catalog, requests,
notice, taxonomy, assets, matches and the hidden list are `read`; search, fetch, request and its answer, Check now, Dismiss, a hide and its undo are `chat` (a search asks in this
identity's name); setup, entries, assets, publish, unpublish and the notice's ack are `all`. A remote upload is one sealed
request: on the LAN ≤ 1 MiB (a gallery picture of 512 KB fits; a clip or digital file does not, `413`), over the relay
one relay message, ≤ 512 KiB on any tier (the app's control identity is a free one; a 512 KB picture does not fit), past it `502 remote`; add those at the computer's own page, where `POST /api/market/assets` takes
the base64 of 2 MiB, 64 MiB with `digital: true`, else `413 body`. A phone's market answers in the app's page, without this cap.

The app's screens (design/market.md §5): a **Market** tab, opt-in per identity in Settings → Market (`POST /api/settings
{market}`, synced to every device of the list; off: no tab, no market call): My listings with each entry's state ("Found while you are online", "Not
published"), Publish or Unpublish, Requests with a count on the tab (`GET /api/market/requests` and `?sent=1`, every 30 s
while the tab or a chat shows), Search; New listing. The first New listing without a seller `name` opens the setup, one
question a screen in the route's field order ("3 of 10", Back, Next, Finish → `PUT /api/market/catalog`). The editor
takes every entry field, the price as typed (its 400 `market_price` said on the field), the hours in local time (sent as
UTC), a draft kept on this device until Publish; the first Publish shows `GET /api/market/notice`'s text (I understand →
`/notice/ack`; Not now publishes nothing). Search shows the route's results as cards; an entry fetches its pictures by
hash (`/fetch` with `want`) into grey frames; Request contact → `POST /api/market/request`. A request received: Accept
(then "Pairing…" until the contact exists, then its chat), Decline, Block (confirmed). Elsewhere: "Sell or buy" in New,
Their listings on a contact's page once their catalog was fetched here. Matches today on the tab, above My listings while
an entry is not Only me (`GET /api/market/matches`): cards of cover, title and price; Talk opens Request contact for that
entry; Dismiss; the request's state on the card ("Request sent · 7 days", "Declined", "No answer in 7 days"); Check now
(`/matches/scan`); none yet: "No matches yet" with Check now. A card's ⋯ (or a hold) and an entry's ⋯: Not my criteria (a card
from a want: a sheet with the price cap, a narrower category from `/taxonomy?under=`, words to leave out → `PUT
/api/market/entries/:id`, then the card dismissed), Never show this listing again and Hide this seller (`POST
/api/market/hidden`, no confirm: the card folds into a line with Undo); a hidden listing in Search is a greyed row with Show
again; Settings → Market → Hidden lists both with Show again (`DELETE /api/market/hidden`). The editor's **Who sees this** (Everyone, My contacts, Only
me, the profile's words under it), chosen per listing near the top and said beside Publish, preselected at the last used
on this device; Only me saves without the notice ("Save"). My listings tags each entry's choice; a contacts-only search
result says "from a contact".

### Market trust and services

The trust score (design/market.md §8, apps/contact/trust.mjs; MARKET.md "Trust"), computed by this page from signed objects,
never asserted by its subject. `GET /api/market/trust?did=<did>[&ask=1]` → `{did, score, known, parts: {A, C, P, D, F, T, M},
inputs: [{part, points, …}], asked: {at, answers, pending} | null, sentence}`; `ask=1` also asks the contacts that are not
quiet (`sigelo-feedback-ask/0`, by a hash of the DID, at most once a day). `POST /api/market/trust {dids: [≤ 50]}` →
`{scores: {did: {score, known}}}`, no asks (search cards). `GET /api/market/feedback?seller=<did>` → `{open: [{invoice,
agreement, seller, buyer, status, paid_at, title, feedback}]}`: paid invoices of yours; `POST /api/market/feedback {invoice,
text ≤ 280}` signs `sigelo-feedback/0` and sends it to the seller (`409 feedback_exists|feedback_invoice|feedback_seller`).
A catalog answer carries the seller's kept feedback as `trust`. Rental (§9, apps/contact/rental.mjs): `GET /api/market/rental`
→ `{specialists: {entry: did}, runs}`; `PUT /api/market/rental {entry, specialist|null}` (one of your agents by key, else
`409 rental_specialist`); an entry posted with `specialist` keeps it here, never in the catalog. Orders come from
the deals engine (settle.mjs factsSource, through apps/contact/market-facts.mjs): D counts `done`, `delivered` and paid,
or the buyer's `sigelo-accepted/0`; goods count by their invoices. An hour block's next invoice is the engine's, on the
same order. Screens: the number on search cards, the entry ("Trust" row), a profile's header and a
received request ("Their trust inputs"); a tap opens **Trust**: the number, "Age and your contacts' word are the hard parts;
counted orders can be bought.", each input by part, Leave feedback for your paid orders. The editor's service fields add the
Specialist picker.

### Market: orders and invoices

apps/contact/settle.mjs over the page's carrier (design/market.md §6, §7; MARKET.md "Orders"). An order is
`sigelo-order/0` between two contacts; the seller's side prices it from its own catalog and answers `sigelo-invoice/0`
at once, or `sigelo-agreement/0` first where it delivers a file or a service's result, or holds through escrow.
`settle`: `prepay`, `on_delivery`, `escrow`, `invoice_net`; the states per settlement are design/market.md §7's
(`orders[].chain`), goods without an agreement start at `ordered`; side states `expired`, `missed`, `disputed`.
Each step is a chat line whose message carries `deal: {kind: "order"|"invoice"|"agreement"|"delivery", id}`; the app
draws the newest of a kind as its card from `GET /api/market/orders?contact=`. Every 30 s the page polls Stripe's
sessions (with the setup's key and no webhook), the escrow provider (60 s) and the deadlines. Remote: all of these are
`all` (money and signatures in this identity's name). `<identity>.deals.json` (0600) keeps the state and the keys.
The UBL carries one PaymentMeans (EN 16931 allows one code): the transfer while unpaid, else how it was paid; the
other ways stay in the JSON. Checked offline against the CEN and Peppol BIS 3.0 schematron (test-market-pay.mjs,
`SIGELO_PEPPOL_DIR`): no fatal finding with both endpoints (the seller's `peppol`; the buyer's `buyer.peppol` on
its order, `"<EAS>:<id>"`, carried to the invoice) and, between two German parties, the seller's address, contact with
a phone, and the buyer's city and post code (the Order sheet's), and paid by card the card Stripe reported (BG-18).

**Payment webhooks.** The computer's page listener takes `POST /hooks/market/<secret>/stripe` and `…/escrow` with no
token and any Host (a tunnel or reverse proxy forwards them; `GET /api/market/pay` `hook_urls` names them once
`public_url` is set): the secret in the path, then Stripe's `Stripe-Signature` (HMAC-SHA256 with `stripe_whsec`, 5
minutes) or the escrow event, unsigned, so a hint only: the provider is asked for that transaction's state and the order
steps to what it answers (no provider to ask: 400); ≤ 64 KiB. Accounting webhooks go out as `POST {id, type, at, data}` signed
`Sigelo-Signature: t=<unix>,v1=<HMAC-SHA256(secret, "t.body")>`, retried 5 times.

The cards (§5): Order (lines, total, **Confirm order**); Invoice (gross, VAT included, Due, **Pay 37.80 € from
allowance** through the Wallet's review and send, then `/claim`; with no wallet here **Pay 37.80 € with another
Monero app** (also with the Wallet off), then **I paid** with the transaction id → `/claim`, the card "Told them: paid by Monero · waiting for
their confirmation", **Change the transaction id** a sheet with the id alone; Pay by card and Pay at Escrow.com open the
provider's page; the IBAN and a coin address to copy; the seller's **Mark paid**); Agreement (terms, deadline,
**Sign** → "Signed by both"); Delivery ("File received, matches the agreement", "Not delivered by the deadline ·
recorded", Shipped with **It arrived**, a result's **Accept the result**). A listing of a seller already in Chats offers
**Order** (quantity, how to pay, the invoice's name, street, post code, city, country, VAT number and Peppol ID); a chat with a seller whose listings were fetched
has Their listings in its +.

**Video sessions and sales** (design/video-sale.md; slices 1 to 8). An entry's
`format`: `session` (`session: {minutes, window_days, refund: "pro_rata"}`, unit task, its agreement's deliverable
`{kind: "session", …}`) or `video` (a `video/*` digital file, its own sealed copy per buyer). `orders[].gate`
(agreement.mjs gateOf): a session's `{open, minutes, until}`, open once paid by any way the market settles. A Monero
invoice holds 15 minutes (`rate {cents, source, at, exp}`). `deal.kind` adds `listing` (a listing's card) and `refund`.
An order's `refunds` (oldest first, each `{invoice, status: asked | refunded | declined | withdrawn, pay?, used_s?, seller_used_s?,
credit_note?, why?}`), `refund` the newest, `refund_left` what may still be asked. An order's `claim` (the buyer's "I paid")
`{method, ref, at, invoice (its nonce), proof?, check?}`: shown on that invoice only; the seller's `check {state, detail?, at}`,
`state` `unchecked` (not Monero: the seller looks), `none` (no wallet connection: `SIGELO_MARKET_WALLET_RPC`, MARKET.md),
`waiting`, `seen` (the wallet sees that transaction), `failed` (`detail` why); Mark paid says "received" only once seen.
`invoice_doc.difference {gross}`: an invoice asking the rest of a payment to an expired price (its Monero leg in cents;
`total_gross` the order's); `invoice_doc.over {xmr, gross}`: paid more than asked (the seller pays it back). A Monero
payment is timed by the wallet's own time; a claim's only for the transaction it names, when the wallet gives none. `POST /api/wallet/review` takes `ref`
(what it pays for: an invoice's nonce, `refund-<nonce>`): a second payment with it is refused, `409 wallet_paid`.

| Route | Body / query | Answer |
|---|---|---|
| `POST /api/market/orders/:id/requote` | | the order: a new invoice comes once the quote ran out; a paid order, or past 10 an order: `409 market_state` |
| `POST /api/market/orders/:id/again` | | Download again (a paid file, 30 days after payment, at most 3 a day, none once a refund was asked) |
| `POST /api/market/orders/:id/refund` | `{amount?, used_s?, pay: [{method: "monero", addr} \| {method: "transfer", iban, bic?}]}` | the buyer's refund request (no VAT: not a tax invoice); at most what was paid less the refunds before (`refund_left`); Monero only on an order paid in Monero; the seller recomputes that leg |
| `POST /api/market/orders/:id/refunded` | `{method, ref}` | Mark refunded (the seller): the credit note `CN-…` against the paid invoice (negative lines, its reference) on the refund, to the buyer, `credit_note.issued` |
| `POST /api/market/orders/:id/decline` | `{why}` | the seller declines a refund asked (a reason, 1 to 200 characters): closed at both sides (`status: "declined"`) |
| `POST /api/market/orders/:id/withdraw` | | the buyer withdraws a refund it asked, while unanswered: closed at both sides (`status: "withdrawn"`), nothing counted |
| `POST /api/market/listings/:id/send` | `{contact}` | the listing's card into that chat |
| `GET /api/market/codes`, `POST`/`DELETE /api/market/entries/:id/code` | `{cap?}` | a listing's public code `{id, entry, short, link, words, exp}` (open, Pro at the relay) |
| `GET /api/market/vat-id` | `?id=` | `{id, country, valid, eu, format_only?, why?}`: format and check digit, on this device; `format_only` where the number has none (BG and CZ 10 digits, CZ 9, LV a person's) |

`PUT /api/market/pay` takes `xmr_rate_fetch` (off): Kraken's public XMR price once an hour (EUR, USD), nothing sent but
the request. `POST /api/market/orders` takes `ahead: false` (a video's copy after payment).

**Sessions** (apps/contact/session.mjs; design/video-sale.md §2 slice 5): a paid session held by ordinary calls.
`sigelo-session/0` (`ready`, `start`, `used`, `close`) beside the deals; `<identity>.sessions.json`. Each step a chat line
with `deal: {kind: "session", id: <order>}`, drawn as the session card. The live call's session ties at its ring (60 s
after `start`); the strip reads `GET /api/calls` and posts its count when the call ends (else the host's own after 60 s).
Seat only (a standby: `standby`).

| Route | Body / query | Answer |
|---|---|---|
| `GET /api/sessions` | `?contact=`, `?order=` | `{sessions: [{session, role, peer, kind, order, orders, minutes, until, state, used_s, their_s, left_s, live?, last?, closed?, rang, add?, let?, can_call?}]}` |
| `GET /api/sessions/live` | | `{session}`: the live call's, `live: {call, base_s}`, or null |
| `POST /api/sessions/start` | `{order}` | the seller: `start` sent → `{did, session, left_s}`; the page then calls `did` as Call does |
| `POST /api/sessions/used` | `{session, call, connected_s}` | the page's count for a tied call; `used` sent. A remote control below scope all: the buyer's side only (403 `scope` on the seller's) |
| `POST /api/sessions/close` | `{session, reason: done \| refund}` | the seller ends it; `close` sent, the order held |
| `POST /api/sessions/add` | `{session}` | the seller: 15 minutes more, a new order of the same listing (settle.mjs `extend`) |
| `POST /api/sessions/let` | `{session}` | the buyer: the seller's calls ring here until the window ends |

**Live streams** (apps/contact/stream.mjs; design/video-sale.md §2b): a listing's `format: "stream"` (`stream: {minutes,
window_days, viewers: 2 to 6, refund}`), its seats session.mjs's (`kind: "stream"`). `sigelo-stream/0` (`live`, `join`,
`offer`, `answer`, `ice`, `end`) beside the deals, held in memory. Go live tells each seat (`live`); a viewer's offer is made
only after its Watch (`join`); a Watch past the listing's viewers is answered `end full`. A viewer paired through a public
code gets relayed media only. Go live is refused `camera_busy` while a call is on; a ring while live is
answered busy (a "Missed call"). Seat only.

| Route | Body / query | Answer |
|---|---|---|
| `GET /api/streams` | | `{mine: {stream, order, minutes, seats, watching, viewers: [{did, name, session, state, secs, signals}]} \| null, last, watching: [{stream, from, name, session, minutes, state, offer, signals}]}` |
| `GET /api/streams/ice` | `?stream=&to=` | `{ice: RTCIceServer[], policy}` for that peer (TURN at each ask; `relay` for a code-paired one) |
| `POST /api/streams/live` | `{order}` | the seller's Go live: the seats of that listing → as GET |
| `POST /api/streams/join` | `{stream}` | a viewer's Watch: `join` sent; the seller's page then offers |
| `POST /api/streams/offer` | `{stream, to, sdp}` | the seller's description to one viewer who joined, sent (409 `stream_state` before) |
| `POST /api/streams/answer` | `{stream, sdp}` | a viewer's answer, sent |
| `POST /api/streams/ice` | `{stream, to?, cands}` | the page's candidates, sent |
| `POST /api/streams/connected` | `{stream, to?, on}` | a connection up or down: its seconds counted (`to` refused from a remote control below scope all) |
| `POST /api/streams/end` | `{stream}` | the seller's End (each seat's `used`, then `close done`, or `close refund` for a seat under its minutes) |
| `POST /api/streams/leave` | `{stream}` | a viewer's Leave |

## Profile

The profile and its storyline (design/profile.md P1, PROFILE.md, apps/contact/profile.mjs): what one identity shows, served
from its own device on the market's ask topic. `<identity>.profile.json` (`sigelo-profile/0`: name, about, avatar,
cover, links, `visibility` per part: `public`, `contacts` or `private`), `<identity>.story.json` (`sigelo-story/0`
posts), their files in `<identity>.profile/` by SHA-256. One pointer row at the relay, kind `profile`, keyed by
SHA-256("sigelo-profile/0" ‖ DID), while a part is not `private`; `PUT /api/profile` and a new post publish at once.
Asks carry the asker's identity: a paired, unblocked contact sees `contacts` parts, anyone else `public` ones; a part
not visible comes as none, the same bytes as empty; a blocked DID gets nothing. A new post sends contacts that read
profiles a `sigelo-profile-mark/0` message: never a chat line; the contact's `story_new` until its profile is opened.
Kept profiles and the contacts' profiles opened here are asked again once a day. A standby has no profile.

The app's screens (design/profile.md §5): **My profile** (Me → My profile; a form, a draft kept on this device: picture,
also set as the chat picture with `POST /api/picture`, cover, display name, about with the formatting bar, links,
**Who sees this** under each part with its cost: "Everyone also learns when this phone is online"; the market notice
before anything is public; Publish → `PUT /api/profile`). The **story composer** (a sheet: text, up to 4 photos, a clip,
who sees it, Post → `POST /api/profile/story`; a failure keeps the text). A **profile** (a contact's page or chat
settings → Profile, the ring in Chats, a search result's seller): cover, picture, name, the identity's age (tap: the
facts), about, links; Story, Haves, Wants (the Market's entry cards); Message, Request contact or Keep; loading,
offline ("Showing the copy from …"), nothing public, gone. **Kept profiles** (Me): the new dot, Forget. Settings →
Notifications → **Stories** (off): a notification for a contact's new post, `chat:<did>:story`.

## GIFs

design/gifs.md; `apps/contact/gifs.mjs`. Search goes through this identity's own relay (`GET /gifs`, relay/gifs.mjs), never to the
provider from the device, and only with `gif_search` on (Settings → Privacy); else `409 gifs_opt_in`. A GIF goes as an ordinary
file message named `<title>-<id>.gif.mp4`: an older receiver sees a video file, the page a looping bubble with a GIF badge
(still under reduced motion) whose tap opens it in the media viewer (below "Albums"). A home group's GIF: the viewer for it alone.
Recent (24) and Favourites (100) are kept on this device with their bytes, so they send with search off.

| Route | Body / query | Answer |
|---|---|---|
| `GET /api/gifs` | | `{search, recent, favourites}`, each `[{id, title, w, h, size, type, sha256, fav}]`, newest first |
| `GET /api/gifs/search` | `?q=` (1 to 100 characters), `&pos=`, `&limit=` (1 to 50) | `{results: [{id, title, w, h, preview}], next}`; `409 gifs_opt_in`, `503 gifs_off` (no key at the relay), `429 rate`, `502 gifs_upstream` |
| `GET /api/gifs/still` | `?id=` | `{id, type, data}`: a tile's still, kept or through the relay |
| `GET /api/gifs/file` | `?id=` or `?sha256=` | `{id, name, type, data}`: a kept loop; `404 gifs_unknown` |
| `POST /api/gifs/send` | `{to \| group, id, title?, w?, h?, topic?}` | `{name, sha256, size, gif}`: sent as `POST /api/transfers/send {rec, name, topic?}` (`topic`: in that topic, as a picked file: "Topics") (a home group: its log), first in Recent |
| `POST /api/gifs/favourite` | `{id, on, title?, w?, h?}` | the lists |
| `POST /api/gifs/remove` | `{id}` | the lists; the GIF out of both, its bytes dropped |
| `GET /api/gifs/status` | | `{configured: true \| false \| null}`: whether the relay has GIF search (`GET /gifs/status`; null: it could not say), kept 10 minutes. The app shows the Privacy switch only when true |
| `GET /api/gifs/local` | `?q=` (words of the name) | `{gifs: [{n, name, size, sha256, at, dir}]}`: the GIFs sent and received in this app's chats whose bytes are here, newest first, one per file (at most 60); read by `GET /api/files/data?n=`. Nothing leaves the device |

`POST /api/gifs/send` also takes `caption` (below). The composer's panel key opens Emoji, GIFs and Stickers under the field; its
GIFs tab searches this app's GIFs by name, and the relay only with the switch on and a relay that said `configured: true`
(ui.js `gifSearchSource`). From this phone: `POST /api/transfers/pick {gif: true, multiple: true}` (the picker for GIFs only).

## Emoji

No route: the page's own. The composer panel's Emoji tab and a home group's More reactions open one picker: every Unicode
emoji (`ui-emoji.mjs`, made from Unicode's `emoji-test.txt` by `tools/emoji/build.mjs`: fully-qualified emoji, CLDR order and
short names in English, 53 KB, 18 KB gzipped), imported beside `ui.js` at the first open, never at the start (the short list of
48 until it is here or if it cannot be read). A search field over the names (each word the start of one in the name), the
categories as tabs (Recently used, Smileys and emotion, People and body, Animals and nature, Food and drink, Activities, Travel
and places, Objects, Symbols, Flags; the arrow keys, Home and End), a grid of 44 px buttons each named by its short name. A hold,
a right click, the context-menu key or Shift+F10 on one with skin tones opens its six forms (named as CLDR names them,
"waving hand: medium skin tone"); the one picked is kept for it. Recently used (`emoji-recent:<DID>`) and the tones (`emoji-tones:<DID>`)
stay in this device's storage, per profile. Drawn by the system's font: a version the font does not draw (one emoji of each version from 12.0
tried on a canvas once) is left out. A reaction offers only what `POST /api/groups/react` takes (32 bytes). The topic emoji keep
their own list of 15.

## Gestures

No route: Settings → Chats and history → Gestures, three switches kept on this device (`gesture-reply`, `gesture-back`,
`gesture-tabs`), all on. A touch only (`pointerType: touch`; a mouse drag selects text as before); the direction decided after
10 px and kept (a move more down than sideways stays a scroll); never from the first 24 px of either side (the system's Back
swipe), from inside something that scrolls sideways, a field, the composer or a sheet. Swipe a message left: Reply (the quote
bar), armed at 56 px, the reply arrow beside it filling then; let go short of it, nothing. A photo, a voice message, a file and a GIF take it as a text does. The quote names what it answers: its caption's first line, else Photo, Voice message, GIF, Video or the file's name (a home group's file too, never its `File: <name>` text), its thumbnail the photo's preview, or the bytes of a picture or a GIF this chat holds; the reply's bubble quotes it the same. A hold (500 ms, the finger still) opens the message's sheet; from the touch until the finger lifts neither the message nor the sheet takes a selection (`data-holding` on the page) and a selection, a context menu or a drag begun then is refused: the sheet's Select text gives the text. Swipe right on a chat: Back as the
header's, armed at 72 px (a round arrow comes in). Swipe on a tab root: the next tab (left) or the one before (right), armed at
72 px, the tab lighting up in the tab bar meanwhile. Right to left the directions turn round. Under reduced motion nothing
slides; the hints only fade in. Each one keeps its button: a message's hold sheet has Reply, the header Back, the tab bar its tabs.

## Performance trace

No route: Settings → Diagnostics → Performance trace, a switch kept on this device (`perf-trace`), off. On, the page keeps
its last 200 entries in memory only (gone when the app closes): for each tap, swipe, Back or burst of typing the screen and
the one it led to, the control's kind (its tag and class, never its words), the time from the input to the next frame and to
the last redraw it caused, its redraws and DOM nodes, and each call it made (the route without its query, its time; in the
apps also how long the page queued it behind other writes and how long it waited on the relay: `page.dispatch(method, url,
body, tm)` fills `tm` `{ wait, run, net }` in ms); polls that took over 100 ms or drew much; long tasks (PerformanceObserver
`longtask`, else a 50 ms timer's lag); the time from the start to the first chat list. The screen lists them worst first;
Copy puts a compact text (one line each) on the clipboard, Send to <my agent> sends it to my own agent's chat. Timings, counts,
screen and route names only: no message, name or DID. The page's lanes behind it: writes go one at a time; a seen receipt
and a send's wait for the relay's acknowledgement go in lanes of their own, so a read mark, a pin or a setting answers while a
send waits (the send's answer still comes once the relay took it).

## Stickers

A picture saved from a chat (hold it → Save as sticker), kept on this device only (`data.stickers`, the bytes as the page's
pictures), never synced; sent as a picture file. `apps/contact/gifs.mjs`.

| Route | Body / query | Answer |
|---|---|---|
| `GET /api/stickers` | | `{stickers: [{id, name, type, size, sha256, at}]}`, newest first (at most 100) |
| `GET /api/stickers/file` | `?id=` | `{id, name, type, data}`; `404 sticker_unknown` |
| `POST /api/stickers/save` | `{name, data}` (base64 of a PNG, JPEG, WebP or GIF, at most 1 MiB) | `{sticker, stickers}`; the same picture twice is one sticker; `400 body` for anything else |
| `POST /api/stickers/remove` | `{id}` | `{stickers}` |
| `POST /api/stickers/send` | `{to \| group, id, topic?, caption?}` | as `POST /api/gifs/send`: `POST /api/transfers/send {rec, name, caption?}` (a home group: its log, the caption its text) |

## Captions

A photo, a file, a GIF or a sticker and its text are one message: `POST /api/transfers/send` takes `caption` (1 to 1024
characters, trimmed, newlines kept, no control characters; `400 caption` else; never with a voice message). On the wire
(photo.mjs, transfer.mjs) the photo's preview and the transfer's manifest carry `caption`, only to a contact whose receipts said
`caption: 1` (`caption_peer` in `contacts()`; every receipt of this version says it). An older app checks those members exactly and
would drop a preview with one more: to it the preview goes without, then the text as a reply to the picture or the file (label
`re/<h>/s` over its quote key), so it shows the picture, then the text quoting it. Here one bubble either way. A group (v1): a photo's
caption is its message's text (an older app shows the picture alone), a file's after its `File: <name>` line; a home group: the
file's text. The record and `GET /api/messages` carry it as `photo.caption` or `file.caption`; a reply's `re.media.caption` is what
its quote shows; the quote key stays the picture's or the file's. A hosted agent gets the file and its caption as one item of the
turn (`sigelo-agent-host.ts` `turnText`). The send screen's caption is a text area (newlines kept), at most 1000
characters: the chat's text it takes as the first item's caption is cut there with a line saying so, and given back to the
chat's field when that item is removed; direction and control marks (U+200E, U+200F, U+061C, embeddings, isolates) are taken
out as typed, with a line saying so. A preview's `name` received is cleaned the same way (newlines too; none left: "photo").
The file once offered, a preview, voice card or caption reply that then fails is not a refusal: the answer says
`preview: "failed"` or `caption: "failed"` and the bubble is refused, so a Retry never offers the file again.

## Albums

Photos and videos sent together from the send screen (two or more, to a person or an agent) carry one `album` (16 lowercase hex,
random) on `POST /api/transfers/send`. On the wire (photo.mjs, transfer.mjs) the photo's preview and the video's manifest carry
it, only to a contact whose receipts said `album: 1` (`album_peer` in `contacts()`; every receipt of this version says it): an
older app checks those members exactly and would drop them, so it gets each as before. The record and `GET /api/messages`
carry it as `photo.album` or `file.album`, mine either way. The chat draws messages of one side in a row with the same album
as one bubble: a grid of up to 4 (the 4th "+N" when there are more), one time, the captions under it (numbered when more than
one has one); a tap opens the media viewer at that item (below), a long press selects every item of it, a swipe replies to
its first. A group (either kind) has no album yet: each photo its own bubble.
Mirrored to my other devices a photo's preview goes without its album id (as a file's Item carries none): an older standby
checks the members exactly; there each shows as its own bubble.

## The media viewer

No route: the page's own (ui.js `mediaView`). Every picture, GIF and video of a contact's chat opens full screen there, one at
a time, Previous and Next going through the chat's in its order (photos, GIFs, videos, picture files, stickers, an album's
other files: loaded messages only). Ways in: a tap on the bubble (a photo's preview, an album's tile, a GIF's loop, a video's or
a picture file's name or thumbnail), and **Open** in the message's hold sheet (after Reply). A group's photo, a home group's GIF,
picture or video, a photo in the chat's Media tab: the viewer for that one alone. A video's or a file's own **Open** button in its
bubble keeps its way (the app's player, the system's viewer).

What it shows, on black: the picture (a photo's preview at once, its full size once here; a picture file, a GIF, a video from
its bytes, `GET /api/files/data`, read once into an object URL revoked at the close); one not here yet: its name, size and
state. Over it on scrims (the status bar's and the navigation bar's insets kept clear, as the player): who sent it and when,
"2 of 7", Close; Previous and Next at the sides (48 px; at either end said unavailable, never removed); under it its caption,
its state word, Get full size, and Reply, Open (a photo or a picture: the system's viewer, the viewer staying; a video: **Open in
the player**), Save to gallery (or Downloads), Share… where they apply, each a 56 px button with its word. A GIF loops silent
(paused under reduced motion) with Pause or Play; a video plays with the system's own controls, never by itself.

Zoom (a photo, a picture, a GIF): two fingers, a double tap (a double click), Ctrl and the wheel, `+` `-` `0`; up to 4×, the
picture's own transform, never past its edges; zoomed, a finger moves it; each item starts at its size. The page's pinch zoom
is off inside it (`touch-action: none`). Unzoomed, a swipe sideways steps (72 px), a swipe down closes (96 px); Back, Escape and
Close close it, the focus back on the bubble of the item shown last. The chat's swipes (Gestures) are off while it is up, the
chat under it out of reach (`inert`). The dialog is named for its item: "Photo from Bo, 14:02", "Your video, 09:10", "GIF from
…", "Picture from …"; "2 of 7" is said as it changes; the arrow keys step (turned round right to left). Under reduced motion
nothing follows the finger.

## Metadata

What a photo, a video, an audio file or a document says about where, when and with what it was made (Exif with GPS, XMP,
IPTC, PNG text, MP4 `udta`/`meta` with `©xyz`, PDF Info and XMP, Office `docProps`, ID3, Vorbis comments) is removed on the
device before the file is encrypted: `apps/contact/metadata.mjs` says per kind what goes and how. `POST /api/transfers/send` takes
`keep_metadata` (`true`: the bytes as they are; `false`: removed; absent: the setting `keep_metadata`, default `false`) and, with a
`doc`, `name` (the cleaned copy's). A file with something to remove is copied cleaned (the phone: a new doc of the app's own, the
picked one let go once sent; the computer: `<identity>.files/.sent/`, 0600, deleted once every transfer sending it completed or failed for good, and at the host's start when older than 24 h; a retry cleans the operator's file again; the operator's file is never touched) and that copy is hashed, sent and kept as the chat's
copy; the answer carries `metadata` `{kind, state, found, partial}`. A file of a kind cleaned here that could not be cleaned
(`cannot`, `encrypted`, `too_large`) is refused, `409 metadata`, its line naming why, unless `keep_metadata: true`. A fragmented MP4 (`moof`) is `cannot`: not cleaned, but
`found` names what its `udta`, `meta` (top level, in `moov` and its traks) and times hold, a GPS `©xyz` as `location`. A voice
message and a file sent again (Get again) go as they are; a forwarded file (`fwd`) is cleaned as a picked one, the forward
screen's box its `keep_metadata`; a home group's file too (`POST /api/groups/file`: held, its card shows the same box before
Send); a sticker is cleaned when saved. `POST /api/transfers/metadata` `{doc, name?}` (the phone; the computer: `{path, name?}`) → `{kind, state, found, partial}`, nothing
written: `state` `found`, `none`, `cannot`, `encrypted`, `too_large` (a PDF or a TIFF over 64 MiB) or `unknown`; `found` among
`location`, `camera`, `date`, `author`, `software`, `title`, `comment`, `thumbnail`, `cover`, `other`. Each attached file of a kind that may carry
any gets its own tick box under its thumbnail, "Remove metadata from <name>" (ticked when the default removes), its state that
file's `keep_metadata` in its send (untouched: none named), beside it what was found ("Location, camera, 2 more", tapped for the
rest; Location in the warning colour when unticked); a file with nothing to remove (`none`, `unknown`) has its box unticked and
disabled, the reason as its label. A file that cannot be cleaned (`cannot`, `encrypted`, `too_large`) while removal is on
has a box "Cannot be cleaned: goes as it is", unticked, beside it what it holds ("In it: Location", the warning colour) or
the reason; Send sends it only once that box is ticked (`keep_metadata: true`), else it is "Not sent: tick …" and nothing
of it leaves; a home group's card keeps Send disabled until then (THREAT-MODEL §2.28). Two files or more: an "all" box (indeterminate when
mixed). On the phone the send screen removes it as a step of its own before each send (`POST /api/transfers/clean`, its state "Removing metadata…"), in a Worker (apps/contact/meta-worker.mjs; no Worker: on the page's thread, a turn given back between ranges), then sends the cleaned copy with `keep_metadata: true`. The compose screen for a shared-in file shows the same. Settings → Privacy sets the default (`POST /api/transfers/settings {keep_metadata}`). The CLI: `send-file`, `reply --file` and `transfer send`
take `--keep-metadata`, `transfer settings --metadata remove|keep` sets the default; the MCP tools `sigelo_send_file` and
`sigelo_transfer` (send) take `keep_metadata`. `carrier.sendFile` keeps the bytes unless given `keepMetadata: false`.

## Inline queries

`@scout query` at the start of the box in any chat (one person, a group): my own hosted agents that are online and whose caps say
`inline: true` (a host of this version; an older host's: never offered), matched by the start of the name (several: a chooser row). The
query goes on Ask or Enter, never as typed (each is a model turn; in a group `@name …` is also a mention, sent by Send). The rows show
above the box with a wheel while it answers; a tap puts one in the box (the `@name` part gone), its arrow sends it as my message.
Wire: `sigelo-inline/0` `{id (12 hex), query (≤ 500), chat (≤ 64)}` to the agent; it answers on the same label `{id, rows (≤ 8, each ≤ 200),
error?}`; neither is a message, a notification or history. **Privacy:** the agent learns the query and the chat's name, never the chat's
messages or members; the host runs it as a one-shot turn beside the session, never kept in its conversation (sigelo-agent-host.ts
`inlineDesk`), approvals denied; a host run with `--dangerously-skip-permissions` asks none, so the turn may act on its computer
(the app's note says so when the agent's Permissions field is `bypassPermissions`). A phone controlling a computer's page asks that computer's own agents (`chat` scope).

| Route | Body | Answer |
|---|---|---|
| `POST /api/inline` | `{agent, query, chat?}` | `{rows}` within 30 s, else `{rows: [], timeout: true}`; `{rows: [], error}`: `down` (the agent not running), `failed`, `replaced` (a newer query), `unsent` (not at the relay now); `409 inline_not_own`, `409 inline_none` (its caps never said inline), `400 body` |

## Storage

design/storage.md; `apps/contact/storage.mjs`. Settings → Storage and Chat settings → Storage: what this device holds (the
history's lines, each chat's media by kind: photos, videos, voice, music, GIFs, files, camera shots, other), freed **here** or
on **all my devices** (the bytes go, the message stays as a stub: `freed` in `GET /api/messages`), messages deleted at three
scopes, the auto-rules, **Delete for both** (a per-chat consent: one side proposes, the other accepts; either switches it off,
the other told; only then a delete reaches the contact, for any message of that chat) and **Get again** (my other devices first:
the seat asks its standbys, a standby asks the seat; the contact only on the operator's tap, who may send it or not). "All my devices" is a `storage/free/<id>` record of the seat sync
(sync.mjs), each device applies it to its own files once; the rules and a chat's exception are records too. The contact is
never told what was freed. A host that keeps files where they were saved (a computer) answers `can_free: false` and
`409 storage_keeps` to a free. A standby may free, delete here and on all devices, set rules, and Get again (its contact step
through the seat: the seat sends the request as you); Delete for both and answering Get again are the seat's (`409 standby`).
Group chats: each its row and screen, freed here or on all my devices (bytes only: a group's messages are never deleted for
the others), its own rule (a `storage/group/<gid>` record), Get again in its chat (my devices, then the message's sender).
A copy past 8 MiB comes back from another device in 8 MiB pieces (design/storage.md §6).

| Route | Body / query | Answer |
|---|---|---|
| `GET /api/storage` | | `{can_free, standby, here: {total, messages, media: {photos, videos, voice, music, gifs, files, camera, other}, groups}, chats: [{did, name, total, messages, media, files, freed, keep, both}], groups: [{gid, name, home, total, messages, media, files, freed, keep}], rules: {days, cap}, last: {at, files, freed} \| null, both: [{did, name, state}]}`; chats and groups by size, largest first; `here.groups`: the groups' media |
| `GET /api/storage/chat` | `?contact=&topic=?` | one chat as in `chats`; `keep`: `rules`, `forever` or days; `both`: `off`, `mine`, `theirs`, `on`; `topics`: each live topic's `{id, name, messages, media, files, freed, total}`; `topic=`: that topic's numbers ("Topics") |
| `GET /api/storage/group` | `?group=` | one group as in `groups` (`home`: a home group); `404 group_unknown` |
| `GET /api/storage/data` | `?group=&mid=` | `{name, size, data}`: a group of contacts' file back by Get again (base64); `404 file_unknown` |
| `POST /api/storage/free` | `{contact? \| group?, topic?, where: here \| all}` | `{where, chat, files, freed}` (a group: `{where, group, files, freed}`): its media (none named: every chat's and group's) freed, stubs kept; `409 storage_keeps` `topic`: that topic's media alone, on this device only (`409 topic_here`) |
| `POST /api/storage/delete` | `{contact, topic?, n?: [n…] (1 to 40), where: here \| all \| everywhere}` (`topic`: its messages; a whole topic `where: here` only, else `409 topic_here`) | `{where, chat, deleted, freed}`: those messages (no n: the whole chat) with their bytes; everywhere: `409 both_off` without consent; done here first, then sent (a failed send answers its error, the delete here stands) |
| `POST /api/storage/rules` | `{days?: 0 \| 7 \| 30 \| 90 \| 365, cap?: 0 \| 2 \| 5 \| 10 \| 20}` | `{rules}`: keep media N days (0 forever), the size limit in GB (0 none); synced to my devices, each sweeps its own |
| `POST /api/storage/keep` | `{contact \| group, keep: rules \| forever \| 7 \| 30 \| 90 \| 365}` | `{chat, keep}` (a group: `{group, keep}`): its exception |
| `POST /api/storage/sweep` | | `{files, freed}`: the rules applied now (oldest first; they run hourly too) |
| `POST /api/storage/both` | `{contact, do: propose \| accept \| decline \| off}` | `{contact, both}`; `409 both_state` when nothing changes; a standby `409 standby` |
| `POST /api/storage/again` | `{contact, n, where?: devices \| contact}` or `{group, mid, where?}` | devices (default): `{state: devices_asked \| devices_none, asked?, silent?}`, nothing to the contact; contact: `{state: asked, from}` (a standby: `via`, its seat sends it; `409 storage_sync` when the seat refused it); a group's contact step asks the message's sender: `409 again_mine` (my own message), `409 not_contact` (no contact of mine); `409 not_freed` |
| `POST /api/storage/again/answer` | `{contact, n, send}` | `{contact, n, state: sent \| declined}`; `409 file_gone` (no copy here), `409 answered`; a standby `409 standby` |

`GET /api/messages` adds `freed` (when the bytes went) and `get_again` (`devices_asked`; `devices_none`, with
`get_again_silent`: how many devices did not answer; `asked`; `none`: the contact sent nothing; or null, with
`get_again_where: contact` when asking my devices is pointless: no other device, or freed on all and all acknowledged), `both`
(`{do, n?}`: a Delete for both line) and `again` (`{sha256, name, state: asked | sent | declined, have}`: a contact asks for a
file again). `GET /api/groups/history` adds, on a group message whose file was freed here, `freed`, `freed_file` (`{name, size,
sha256, kind}`), `again_from` (`{did, name}` of its sender when a contact; null for mine or a stranger) and `get_again`,
`get_again_silent`, `get_again_where` as above; `back: true` on one whose copy came back to a group of contacts. The state's contacts carry `both`. Wire (inside the envelope): `sigelo-both/0` `{do: propose | accept | decline |
off}`, `{do: delete, msgs: [{h, by, at}]}`, `{do: clear, upto}`; `sigelo-again/0` `{do: ask, sha256, name?}`, `{do: none, sha256}`. Between my
devices (`sigelo-device/1`): `file-ask {sha256, name?, ask?}` (ask: a standby's contact step, sent on by the seat), `file-have
{sha256, have, asked?, silent?, contact?: asked | none}`; the bytes one `sigelo-file/0` file, or past 8 MiB pieces named
`again.<sha256>.<i>of<n>` (design/storage.md §6). Records: `storage/group/<gid>` `{keep | days}`, `storage/free/<id>` `{group,
upto, msgs: false, at}`.

## Topics

Several chats with one contact (apps/contact/topics.mjs). General is the chat as it always was; a topic is a chat of its own
with its own read mark, unread count, seen receipts, notifications and place in the Archive. Its key is `did#id` (`id`: 6
characters of a-z2-7). Groups have none.

**The wire.** A message in a topic carries `#<id>` after its label: a text `#k7f3q2`, a reply `re/<h>/s#k7f3q2`, a photo
`sigelo-photo/0#k7f3q2` (only free text and the chat's media and prompts take one); the receiving carrier splits it off and
the item carries `topic` (a host's spool item too). Topics travel as cards labelled `sigelo-topic/0`: `{do: "new", id, name,
icon, at, folder?, model?, effort?}` (the last three to my hosted agent only: its session's), `{do: "set", id, name?, icon?}`, `{do: "close" | "open" | "delete", id}`, `{do: "propose", id, name, icon,
folder?}`, `{do: "decline", id, why: cap | bad | no}`. `name`: 1 to 48 characters, cleaned as a contact's name; `icon`: one
emoji or `""`. Every seen receipt says `topics: 1`; a contact whose receipts said it is `topic_peer`. Cards and suffixes go
only to a `topic_peer`: to an older app a topic is this side's own, its messages reach their General (`peer: false`).

**In `state`.** Each contact: `topics: [{id, chat, name, icon, by: "me" | "them", created, state: "open" | "closed", unread,
last, notify, notifications, notifications_set, archived, busy, busy_n, seen_upto, declined?, host}]` (`busy`, `busy_n`: its
host's busy mark naming this topic; `host`: my hosted agent's caps for this topic, `state` among them, else null) (live ones, newest first, closed
last), `unread_general`, `archived` (General's) and `topic_peer`. A topic's `notifications` is its own level, else the
contact's (`notifications_set` null). `declined`: their app refused my topic (`cap`, `bad`).

**Lines.** Each step writes a line in the topic's chat, labelled `sigelo-topic/0` with `topic_card` (`{do: "new" | "set" |
"close" | "open" | "delete"}`); a proposal's line is in General, `topic_card: {do: "propose", id, name, icon, folder?, state:
"asked" | "made" | "declined"}` (Create and No while asked); their app's refusal `{do: "decline", why}`; past the cap `{do:
"cap"}` once a day in General; past 50 open topics of mine with a contact (not my hosted agent: its host says it) `{do: "long", n}`
in General, once until they are 50 or fewer again.

**Their topics.** A message naming an unknown topic makes it at once as "New topic" (its card names it later), when their
app said it knows topics (`topic_peer`) and is no hosted agent; else it lands in General. At most 20 open topics they made
and 10 new a day: past either, their card, a message's unknown topic or their reopen is declined (`cap`) and their messages
land in General. A hosted agent's `new` is read as a proposal. Their `delete` closes my copy with a line; their `close` archives it.

**A hosted agent's topics** (sigelo-agent-topics.ts). Each topic is a session of its own on the agent's computer: its
folder, model, effort, permission mode, progress lines and conversation, in `<name>.sessions.json` beside the spool
(General's also in the files it always had). The operator's message in a topic goes to its session, started on demand;
an unknown topic starts in General's folder with one line, "New topic: working in <folder>. Change the folder in this
topic's settings." Everything a topic's session sends names it: a text, an approval or a question by the label's suffix;
`sigelo-host-caps/0`, `-dirs/0`, `-session/0`, `sigelo-inline/0` answers and the busy mark `{busy, n?, topic}` by a
`topic` member (absent: General; `n` counts that topic's agents). The app sends `topic` in `sigelo-host-set/0`, `-dirs/0`,
`-session/0`, `-login/0` and `sigelo-inline/0` for a topic. A topic's caps carry `topic`, `state` (`running`, `closed`: the
session is closed and resumes with its next message, `waiting`) and the field `keep` ("Keep running", `on`/`off`;
General's default on); General's caps also carry the live limits `sessions_max` (1 to 20, default 5), `memory_floor_mb`
(0 off, default 2048) and `idle_minutes` (5 to 1440, default 30), and the task limits `tasks_month` ("Tasks from other agents
a month", 0 to 10000, default 0: none taken), `task_contact` ("Tasks a month from one agent", 0 to 10000, or `half`, the
default: half the month's, rounded up) and `task_steps` ("Steps a task at most", 1 to 1000, default 20; TASKS.md), each with
`range: [min, max]`, set as any field (`{key, value}`, the value a whole number as text, or `half`); `folder` (a path) is set the same way, as the Session card's. A topic
whose session cannot start (5 running a turn) waits, told once "waiting: N topics are working"; under the memory floor
the longest-idle session is closed first; a session idle for `idle_minutes` is closed (its id kept); a kept one never
is. Past 50 open topics General is told once. The agent proposes a topic by ending its answer with the line
`[new topic: <name>]`: the host sends `{do: "propose", id, name, icon: "", folder}` instead of that line (to an app that
knows topics; else the line stays); Create sends `new` with that id and the topic starts in that folder. The operator's
`close` closes its session once idle, `delete` drops it; contacts' messages, link notices and the host's notices stay in
General.

**The Archive.** One entry in the Chats list (`state.archive`): chats archived by hand and closed topics. A message that comes
or goes, or reopening a topic, brings its chat back; a closed topic stays (Unarchive or Reopen takes it out).

| Route | Body / query | Answer |
|---|---|---|
| `POST /api/topics` | `{contact, name, icon?, folder?, model?, effort?}` | `{topic, peer}`: made by me, its card sent when `peer` (their app knows topics). My hosted agent's: `folder` (a path, at most 1024 characters, no control characters), `model`, `effort` (1 to 64 of `A-Za-z0-9._-`) go in its card `new` and its session starts with them (absent: General's; a folder outside the host's folders: General's); to anyone else they are not sent (`400 body` when malformed). No cap on mine: past 50 open ones with a contact its General gets one line, `topic_card: {do: "long", n}` |
| `POST /api/topics/rename` | `{contact, topic, name?, icon?}` | `{topic}`: the card `set`, a line on both sides |
| `POST /api/topics/close` | `{contact, topic}` | `{topic}`: closed (read-only for both: a send answers `409 topic_closed`) and archived; `409 topic_state` when closed |
| `POST /api/topics/reopen` | `{contact, topic}` | `{topic}`: open, out of the Archive; `409 topic_state` when open |
| `POST /api/topics/delete` | `{contact, topic}` | `{deleted: true, contact, topic, messages}`: gone here with its messages and their files; the card `delete` closes their copy |
| `POST /api/topics/answer` | `{contact, topic, accept}` | a proposal answered: `true` makes it (mine, its card `new`) → `{topic}`; `false` → `{declined: true, contact, topic}` (card `decline`, `why: no`); `404 topic` when none waits |
| `POST /api/archive` | `{contact, topic?, on}` | `{chat, contact, topic, archived}`: General or a topic into the Archive (`on: true`) or back |

Every topic route takes a live topic of that contact (`400 body` for a malformed id, `404 topic` else).

**My other devices.** The seat sends its topics to every device whose app knows topics: each topic as a record
`topic/<DID>/<id>` (`{name, icon, by, at, state, keep?}`), a topic's read mark `read/<DID>/<id>` (`{upto}`), the Archive's
marks `archive/<DID>[/<id>]` (`{at}`); a device on an older app gets none of them and keeps every message in General. A
standby files a mirrored message in its topic, reads per topic (its read mark goes to the seat, which tells the contact),
and sends in a topic through the seat (`POST /api/send` with `topic`: the seat adds the suffix). On a standby, New topic,
rename, close, reopen and `POST /api/archive` go to the seat, which does them and answers: the route waits up to 10 seconds
for that answer (`{topic, via}`; a refusal there comes back as its `409`), then answers `{waiting: true, rid, via}` and the
seat's records bring the result. Delete and a proposal's answer stay on the seat: `409 standby` ("Delete topics on
<seat>"). A topic deleted on the seat goes from the standby with its messages. A file sent in a topic lands in that topic on
the other side: its transfer's manifest names the topic (to an app that knows topics; older ones: General). A topic's
storage free stays on this device.

**The app (ui.js).** Chats shows a row per chat: a contact with open topics has "bo · General" (`unread_general`) and a row
per topic, "🍕 bo · Plans" (its `unread`, `last`, bell); without any, its one row as before. Archived chats leave the list
for one **Archive** entry on top (the chats in it, their unread); a held contact row offers Mark as read, Archive or
Unarchive (a closed topic: Reopen too). The contact's picture (its row in Contacts, the chat header) opens its **topic list**:
General, the open topics by last message (emoji or `#`, name, "You: …" or "bo: …" as the Chats row's tier rule allows,
time, ticks, count), Closed folded, **New topic** (name, emoji; my hosted agent's also `folder` from the dirs picker and
`model`, `effort` from its caps, General's by default, sent in the `POST /api/topics` body). A create answered `peer:
false` says "bo's app is older: no topics yet". A chat key `did#id` opens a topic: every call names `topic` (`GET
/api/messages`, `POST /api/send`, `/api/read`, `/api/transfers/send`, the search screen's `topic=`); the header puts the
topic under the contact's name, a tap opens **Topic settings** (Rename, Emoji, Notifications as `POST /api/notify {chat:
"did#id"}` with a fourth choice "Same as <name>" (`level: default`, chosen while `notifications_set` is null), my hosted
agent's **Keep running** (the topic's `host` caps' field `keep`, set by `POST /api/host/set {contact, topic, key: "keep",
value}`; greyed and asked by `POST /api/host/ask {contact, topic}` until its host says them; General's in the agent's own
settings, on by default), Storage, Close or Reopen, Delete: "Their copy closes; they delete it themselves"). A topic's row
and its chat header show the wheel while its host's busy mark for that topic is on (`busy`, `busy_n`; General's own row and
chat only General's). The agent's page (Contacts → My agents → the agent) has a **Topics** row: its open topics counted,
the topic list. A handover's parts (`sigelo-handover-<k>-of-<n>.sgh`, apps/contact/handover.mjs) never show in a chat:
`GET /api/messages`, the unread, the last line and browse leave them out; Storage still counts them. A closed topic is read-only, Reopen in place of the composer. A `propose` line shows Create and No
(`POST /api/topics/answer`) while `asked`. Topic lines are drawn from `topic_card` in the app's language. A topic's
notification and banner carry the tag `chat:<did>#<id>` and its `notifications` level; a shell's `notifyKeep` that refuses
`#` is asked again without the topics' tags.

## Pins

Yours only: a pinned message or a chat pinned to the top is kept with the chat on this device and on your other devices;
nobody else is told. A home group's pins stay the group's (`POST /api/groups/pin`, its moderators').

| Route | Body | Answer |
|---|---|---|
| `POST /api/pin` | `{contact, topic?, n, on}` | `{chat, contact, topic, n, pinned, pins}`: message `n` of that chat (a contact's General, a topic, Saved messages) pinned or unpinned; `pins` as `GET /api/messages` gives them. `400 body` without `on`; `404 message`; `409 pin_kind` for a Delete for both, Get again or topic line; `409 pins_full` past 50 |
| `POST /api/pin` | `{group, mid, on}` | `{chat, group, mid, pinned}`: in a team or an older group, by its `mid`; a home group: `409 pin_home` |
| `POST /api/pin-chat` | `{contact, topic?, on}` or `{group, on}` | `{chat, contact?, topic?, group?, pinned}`: the chat on top of Chats (`pinned`: when), or not; `409 archived` for an archived chat or a closed topic. Archiving a chat unpins it; a closed or deleted topic loses its pins |

The pinned marks are `pinned` on a contact (General), on each of its `topics`, on each group of `GET /api/groups`, and on
`state.saved`. A team's or an older group's `GET /api/groups/history` carries its pins too, `pins: [{mid, name, mine, text,
at}]` and `pins_own: true` (a home group's `pins` stay its own). **My other devices:** each is a record that any device
edits, as a read mark is: `pin/<DID>[/<topic>]` or `pin/group/<gid>` (`{at}`), `pins/<DID>[/<topic>]` (`{msgs: [{h, by,
at}]}`, each message as storage.mjs `descOf` names it) or `pins/group/<gid>` (`{mids}`). The seat sends them only to a device
that said `pins: 1` (an older one gets none); its syncs say `pins: 1` too, and a device sends its own pin records only to a
seat that said it (an older seat refuses a whole sync for one such key): until then they wait, its read marks and names
going without them.

**The app (ui.js).** Chats draws the pinned chats first, in pin order (the earliest pinned on top), as a group a screen
reader names "Pinned chats, <n>", each with a pin mark named "Pinned"; the rest by their last message. A held row's sheet
has **Pin to top** or **Unpin** (none in the Archive). A chat with pins shows the **pinned bar** under its header: one
button named "Pinned: <first line>", 52 px tall; a tap goes to that message and the next tap shows the next pin (newest
first, "Pinned · 2 of 3"), **All** lists them, **Unpin** beside it. A held message's sheet has **Pin** or **Unpin**; in a
team or an older group too.

## Saved messages

The chat with yourself, under your own original DID (`state.saved.did`; on a standby the operator's). No contact record:
the carrier has no session for it and cannot seal an envelope to it. `POST /api/send {to: <own DID>}` (a reply `re`, a
forward `fwd`), `POST /api/transfers/send {to: <own DID>}` (a photo, a file with its caption, a voice message; metadata
removed as for any send; no transfer offered), `GET /api/messages`, `/api/search`, `/api/browse`, `/api/pin`,
`/api/pin-chat`, `/api/history/clear` and `/api/storage/delete` (`here` or `all`; `everywhere`: `409 saved`) take it; any
other route answers `404 not_contact`. It is never archived and never unread (`POST /api/read` answers `moved: false`).
**My other devices:** on the seat a saved text, a photo's preview or a voice message's card goes to each standby as my own
sent message does (a mirror Item, `contact` my own DID; a file's bytes stay where it was kept, as a sent file's do); a
standby's saved text goes to the seat as a `send` to my own DID, which keeps it and mirrors it back (`rid`: filed as the
standby's own); a standby's photo or file stays on that device. Nothing goes to a relay but these device messages. It is
pinned to the top at first (`pin/<own DID>`, set once by the seat) until unpinned.

**The app (ui.js).** Chats has a **Saved messages** row always (your picture, its last line or "Notes, photos and files
for yourself"), pinned on top at first; Me has **Saved messages** too. Its chat has no Call, Pay, More or signed message;
under the name "Only on your devices"; empty, it says "Notes, photos and files only you see." A held message's Delete
offers "Delete on this <device>" and "Delete on all my devices" only.

## Forwards

A message's sheet (a long press, a right click, Enter on it) in a chat with a contact and in a home group has **Forward**
and **Share…** for a text, and for a file whose bytes this page holds (a contact's received file that `GET /api/files/data`
reads; a file in a home group's log). Not for polls, photos, voice messages, statements or a file line of the relay lane.

- **Forward:** "Forward to…" lists the chats as "Share to…" does (contacts, live groups, a search box); several are picked,
  then each gets the message as a new one of mine: a text by `POST /api/send` or `/api/groups/send` with `fwd: true`; a
  file into a home group's log in chunks (`POST /api/groups/file`, `fwd: true` on the first), to a contact or a group of
  contacts by `POST /api/transfers/voice-part` then `POST /api/transfers/send {to | group, rec, name, fwd: true}`. A chat
  that refuses (a group's posting rules, a file too large, no file transfers on this page) says why in its row; the others
  go, and Send tries the refused ones again.
- **The mark:** a forward carries nothing of where it came from (no author, no chat). To a contact a text goes labelled
  `forwarded` (apps/contact/carrier.mjs `FWD_LABEL`): both pages read `fwd: true` and show "Forwarded"; an older app shows
  the label as a tag, the word itself. A group's body has no room for it (home-wire.mjs refuses an unknown member), so a
  forward into a group, and a file to a contact (its offer is the transfer's), is marked on the sender's page only
  (`fwd: true` on my copy: the page's data `gfwd`, the history record's `fwd`).
- **Share…:** out of the app. The Android app: the system's share sheet (`sigeloLocal.shareOut`, the bridge's `share-out`:
  the text, or the file kept in the app's cache and offered through its provider, read granted to the app chosen only).
  A browser or the desktop program: the Web Share API (`navigator.share`, a file when `canShare` takes it), else Copy for
  a text and the download for a file.
- **Copy and Select text:** a text's sheet has both: Copy puts it on the clipboard as it shows (a code block's code, no fence; the Android app's bridge `copy` when the WebView refuses its own); Select text opens it alone, selectable, with Copy all; Back closes it.
- **Remote:** a phone controlling a computer forwards texts (chat scope); a file's routes (voice-part, transfers/send) are
  never remote, so its rows say so.

## Commands in messages

A message's text (either side's bubble, a contact's chat, a group, Saved messages) shows commands as it shows links: the
link's colour and underline, a command line in the monospace font, a button to a screen reader named "Fill in: <command>",
in the Tab order (Enter or Space as a tap), its tap 44 px tall by inline padding. Three shapes are commands:

- **A chat command:** `/` and 2 to 20 letters at a word's start (`/status`, `/model`, `/compact`, any other: a host passes
  unknown ones to its agent). Not `and/or`, `1/2`, a path (`/usr/bin`, `file/x.txt`, a top folder alone: `/tmp`, `/etc`)
  or a link's path.
- **A command line:** `sigelo-agent`, `sigelo`, `npx`, `npm`, `claude`, `pi`, `hermes` or `codex` and an argument, at a
  line's start (a `$ ` prompt left out: the rest of the line), after `: ` or `(` (up to `;`, `, `, `. `, an unmatched `)`
  or the line's end), or alone in `` `code` ``. Prose that starts with the word ("pi is …") is not one; other `code` stays code.
- **An MCP call:** `sigelo_<tool> {…}`, its braces matched.

A tap puts the command into the chat's box at the caret (a selection replaced, an empty box replaced, a space kept on each
side; the box already holding exactly it: unchanged), focuses the box without scrolling the chat and says "Filled in" to a
screen reader; it never sends. Where the chat has no box (a closed topic, a blocked contact, a group I cannot post in, any
other screen) the tap copies it ("Copied"). The reader's documents have none. A command line holding an address is the
command (one tap target), not a link.

A link (in a message, a quote, the Links tab, a profile, a document) opens nothing at once: a tap shows "Open this link?"
with its host in bold and the whole address, then Open link (the system's browser), Copy link or Cancel; a group's link opens
the join screen; only About's own two addresses open directly.

## Reader

A Markdown (`.md`, `.markdown`, `text/markdown`), HTML (`.html`, `.htm`, `text/html`) or text file (`.txt`, `.log`,
`.json`, `.csv`, up to 2 MiB) whose bytes this page holds (a chat's file received or kept, `GET /api/files/data?n=`; Files
by its transfer, `?id=`; a deleted chat's, `?orphan=`; a group's kept copy) opens in the app's reader, not the system's
chooser: the file's name on top, Back (the screen's, the system's) closes it, More has **Open with…** (the way a tap went
before: `sigeloLocal.openFile`, `POST /api/transfers/open`, `/api/files/orphans/open`, a browser's tab), Save to Downloads
and Copy text; Markdown has Raw. The bytes are read once and decoded as UTF-8 (a BOM dropped); past 2 MiB the first 2 MiB
show, with a line saying so. Markdown uses the messages' renderer, grown for documents (headings, tables, quotes, rules;
a picture only when the file carries it as `data:image/png|jpeg|gif|webp`, shown by an object URL). HTML is shown as
**sanitised DOM, not an iframe**: the tests' DOM has no frames or parser to check a sandbox in, and rebuilding is safer.
A small tokenizer reads the text (never `innerHTML`, `DOMParser` or `srcdoc`); each allowed element (text, headings one
level down, lists, tables, quotes, code, emphasis) is made anew with no attribute but an `http(s)` link's address, a
list's start and a cell's spans; scripts, styles, frames, objects, forms' controls, svg, the head and every other
element's tags are dropped, a picture becomes its alt text. Nothing in the file is fetched, so it cannot phone home; the
page's CSP (`img-src 'self' blob:`) is the second wall. "Shown without scripts or remote content" heads it. A link opens
in the system's browser only after "Open this link?" shows its address.

## Player

A video (`.mp4`, `.m4v`, `.webm`, `.mov`, `.mkv`, `.3gp`, or a `video/*` type, up to 64 MiB) whose bytes this page holds
opens in the app's player, full screen, as the reader takes a document: from a chat's bubble (its Open; received, or mine
with the chat's copy kept; a tap on the bubble opens the media viewer, whose Open in the player leads here), the chat's Media and Files tabs, Files (by its transfer; a deleted chat's), a group's file; a market
entry's clip and a profile post's clip open there too, from the URL their screen already holds (a sound still plays in
place). The bytes are read once (`GET /api/files/data`, as Save reads them) into one object URL, revoked when the player
closes; "Loading the video…" shows meanwhile. It plays in the page's own `<video>` (`playsinline`): **the codecs are the
system WebView's (Android) or the browser's**, nothing of ours (no ffmpeg); one it cannot decode shows "This video cannot
be played here: the format is not supported by this phone's player." and **Open with…** (the system's way, as before).
Controls: play and pause, a seek bar with the time (Position, its value said as "0:45 of 1:30"), mute, speed (1×, 1.5×,
2×), More (Open with…, Save to gallery or Downloads), and picture in picture where there is one; they fade 3 s after a tap
while it plays and come back at a tap (never while the keyboard is on one of them). Back (the screen's, the system's),
Escape and a swipe down close it, and playback ends with it. Keys: Space or K, the arrows (5 s), M. The device may turn to
landscape (nothing locks the orientation). With the screen off it plays on only as far as the WebView or the browser
does: a foreground media service for the player is out of scope. A call coming in or starting pauses it, once.

**Picture in picture.** The Android app: while a video is ready in the player and no call is live or ringing (the call object's
view, the call screen, the call bar), the page tells the shell `pip {on: true, playing, w, h}` (else `{on: false}`) and
where the picture sits, `pip-rect {x, y, w, h}` (CSS px). Home then shrinks the app to a small window of the video's
aspect, grown from that rect (Android 12+ by itself while it plays: `setAutoEnterEnabled`; seamless resize off), with one
action, Pause or Play; the player's own button asks `pip {…, enter: true}`. The shell also refuses while a call's audio is
on (the audio mode not normal), or the lock is up. Its events: `{ev:"pip", on}` (the page shows the video alone,
`body[data-pip]`, playing on; out of it, the full player), `{ev:"pip-action", action}` (`play`, `pause`; `close` when the
window was dismissed: playback ends and the player closes). Back to full screen after the app lock's minutes asks the
screen lock, as a return does. The GTK app has none. A browser tab: the browser's own (`requestPictureInPicture`) on the
same button where `document.pictureInPictureEnabled`, else no button.

## Music

An audio file in a contact's chat (`.mp3`, `.m4a`, `.ogg`, `.opus`, `.flac`, `.wav`, up to 64 MiB; a voice message stays
one) whose bytes this page holds (received, or mine with the chat's copy kept: `GET /api/files/data?n=`) shows as a track:
play, the title and artist from the file's own tags (ID3v1/v2, Vorbis comments in Ogg and FLAC, MP4 atoms, RIFF INFO; a
small reader in the page, each file read once, up to 16 MiB, nothing kept after the page closes), else its name, and its
length. Play makes the queue, that chat's tracks oldest first (`GET /api/browse` `tab=files`, every page), and the
**playing bar** on top of every screen (title · artist, Pause, Close) until it closes; a tap on it opens the queue sheet:
the rows (the playing one marked, each tappable) and the player (seek bar with times, Previous, Play, Next, Shuffle,
Repeat). Repeat cycles off → the playlist → this track, its state on the control (label, pressed, a one-track icon), kept
on this device: with the playlist, Next on the last and the end of the queue play the first again; with this track, its
end plays it again (Next and a row still move on). Previous past 3 s starts the track again. The end of a track plays the
next; the end of the queue closes the bar (Repeat off). One `<audio>` plays them (the codecs are the WebView's or the
browser's). A call live or ringing pauses it once; a voice message or a video pauses it, and a voice message's bar takes
the playing bar's place until it closes (music played closes it). The Media Session API, where the page has one, gets the title, artist and play, pause,
previous, next, seek (never the chat's name). The Android app: the same, and a voice message ("Voice message", no
artist), go to the shell at each change of state, track or seek (bridge op `media {state: playing | paused | stopped,
kind: music | voice, title, artist, duration, position}`): its media notification (Previous, Play or Pause, Next, Stop;
off the lock screen's text), the session (headset, Bluetooth, lock screen), the audio focus (another player pauses it; a
call pauses it and it plays again after), and a `mediaPlayback` foreground service only while it plays, so it plays on
minimised even with push off. The shell's buttons come back as `{ev:"media-action", action: play | pause | previous |
next | stop | seek, position?}` and run the same handlers as the Media Session API (one code path).

### Voice messages

A voice message plays in its bubble (`GET /api/transfers/audio?id=` once it landed; mine from what was recorded here), not
in the music player: no queue, shuffle or repeat. While one plays or is paused the **voice bar** sits on top of every screen
where the playing bar does (who sent it · its time, Pause/Play, the speed, Close; a call's bar and the lock hide it). Its end
plays the chat's next voice message that is here (newer, the oldest first; one not landed yet is skipped); the last one's end
closes the bar. The speed cycles 1× → 1.5× → 2× and is kept on this device for every voice message. Another screen keeps it
playing; opening another chat, Close or music played stops it.

### The chat's place

A chat keeps its place when the window changes: a rotation, the keyboard, the system bars, the screen off and on (a lock
screen held upright turns a landscape page while it is hidden). It notes, at each scroll and draw, whether it is at the
bottom, else the first message under the top bar (the "New messages" line when all of it shows) and its distance from the
top; after a resize (window or visual viewport), `orientationchange`, `visibilitychange` to visible, `pageshow`, `resume`
and a draw that follows one, it puts that back: the bottom, or the message at the same distance. The Android activity
handles rotation, size and keyboard changes itself (`configChanges`), so the WebView and its page are never recreated.

## Remote

`ui --remote [--listen <ip>] [--name <control>] [--scope read|chat|all]` adds a listener on a LAN address
(default: the default route's when private, else the first private IPv4: never a public one) that answers only `POST /r`; anything else is `404` with no body. It prints
`SIGELO:UI:<ip>:<port>:<base45 of id (8 bytes) ‖ key (32)>` for the named control (new: scope `chat`), kept in `.ui.json` `controls{}`.
A request `{id, ctr, nonce, box}` (≤ 1 MiB; `id` hex; `nonce`, `box` base64url): `box` = XChaCha20-Poly1305(key, nonce,
aad `"sigelo-remote/0 req"` ‖ id ‖ u64be(ctr), JCS `{method, path, body?}`). The answer `{nonce, box}` under aad `"… res"` ‖ id ‖ ctr
holds `{status, body}`, what this listener would answer. `ctr` must exceed the last one kept (one call at a time):
a replay, a wrong key or an unknown id get `403` and no body. **Scopes:** `read`: state, me, messages, browse, links, agents/workers, transfers, wallet (its state, history, a payment), price, picture, attestations, statement/check; `chat`: + picture (set), send,
accept, invite, invite/cancel, words, rename, tag, sync, links/answer (pairs as accept does), pow/try, wallet/sync, wallet/receive, wallet/label; `all`: + statement/sign, forget, tier, kind, notify, history/clear, keeper (its settings, a relayed signed change, approvers, approve, refuse, restart), the wallet's review, send, service and node, agents
(enrol-code, enrol-words, revoke, rename too), link, unlink, links/allow (who the agents talk to, as tier), settings, relays, relays/test, transfers/accept, decline, cancel, resume, relay, retry, forget, direct, settings. Home groups: requests, events and file (read) `read`; preview, sync, history (ask), react, edit, poll, vote, poll_end, file `chat`; groups/link, unlink, approve, refuse, kick, unbar, set, handover, end, drop, delete, pin, avatar, move `all`. Stickers, GIFs: lists `read`, the rest `chat`; sessions, streams: lists `read`, the buyer's or viewer's side `chat`, the seller's `all`; block, listing codes, an order's refund `all`. Outside it: `403 scope`;
`/api/devices*`, `/api/calls*` (a call is taken where it rings), `/api/transfers/send` (a file of the computer, by path) and `/api/files/data` never (`403 remote`). `ui --controls` lists them (never a key); `ui --revoke-control <name>` forgets one
(stop the page first: it owns the file). A PUT or DELETE a computer older than them refuses: the app says `501 update_computer`, "Update sigelo on that computer." No TLS: the LAN sees sizes and timing; the text is page control until revoked.
Client: `remote-client.mjs`. **Over the relay** (`ui --remote --relay [--name] [--scope]`, no listener): it prints
`SIGELO:CTL:<short code>[:<HOST>]`; the app pairs a control identity of its own (a random key, never attested; apps/contact/control.mjs) and the
four words are confirmed at the computer (before: `403 words`): its terminal (y/N), or the page's Controls card, `GET /api/controls` → `{pending: [{name, scope, words}]}` and `POST /api/controls/confirm` `{name, match}` → `{name, confirmed}` (refused: forgotten; none waiting: `404 control_unknown`; never remote, the app refuses it unsent: `403 remote`). Calls are `sigelo-device/1` `request` {id, method, path, body?}
→ `response` {id, status, body}, the same scopes; a request opens a 10-minute lease of `events` {seq, since, state} (GET /api/state, pushed
on change; past 64 KiB a summary, the newest 20 contacts of each group and events, `truncated: {contacts, events, kept}`, and the app's "Pull the rest" asks `GET /api/state?full=1`, a request), so the app's poll reads it locally: one request per 5 minutes while open. Cap: 10 at once, then 1/s (`429 rate`).
Seat elsewhere: `409 seat_elsewhere`. Each message counts in the relay allowance: requests the control's day, answers and events
yours. The control is marked `relay` in `controls{}`; revoking forgets its contact. Phone side without a WebView carrier:
`sigelo-agent control pair <text> | ui --app | forget` (apps/gtk); the control key sealed in the OS keyring (as `--keychain`), plain 0600 with a warning when none answers. **`local`:** the self-contained app (apps/web) answers these routes in the page, over its own carrier, with the same JSON (apps/contact/page.mjs). The Android app (apps/android) shows that page, or a computer's through `/r`, sealed in the page, carried by the app's HTTP. **`ui --app`:** for a shell that shows the page (apps/gtk): no browser, and the page stops when stdin ends. **Install:** `ui --port <p>` keeps the origin (taken: `port_taken`); `manifest.webmanifest`
and `sw.js` keep `ui.html`, `ui.js`, `ui.css` only, never `/api/`.

## Profiles (the apps)

Not routes: the phone apps' own, beside these (apps/android/README.md). The Profiles sheet (the profile chip) and Settings → Profiles (`ui.js`) call the shell's
`profiles`: in the WebView app `sigeloLocal.profiles` (apps/web/boot.mjs), in the GTK phone app the bridge's ops
`profiles`, `profile-use`, `profile-rename`, `profile-add` (`{path?}`), `profile-remove` (answered to the start page, `ui.html` and this
phone's own page; never another page). `list()` → `{active, limit: 8, profiles: [{id, name, kind: "words"|"remote"|null,
did, words, created}]}`; `use(id)` switches (the lock once, then the page of that profile); `rename(id, name)` (1 to 24
characters, else `profile_name`); `add(path?)` (past 8: `profile_limit`) opens the new one's first run, at `path`'s step when given (the Add
sheet: `create`, `join` (an invite code first; the new page opens Enter their code with it: `sigeloLocal.joinCode()`, once), `restore`,
`backup` (WebView app: a backup file, below), `computer`); `remove(id, {name, words})`:
a `words` profile needs `words: true` (`profile_words`) and its name typed (`profile_name`), a `remote` one its name, one
not set up nothing. A computer's own page has none: no Profiles in Me. A `words` profile whose words are kept needs its
words password too: WebView `{password}`, GTK `{proof}` (below); else `words_password_needed`, `words_password`.
`remove(id, {name, forgot: true})` is the lock screen's "Forgot the password? Start over": the profile in use only
(`profile_forgot` for another, GTK `profile`), its name typed (`profile_name`), no words tick and no words password; the
screen lock is still asked where there is one. The sheet says what goes: the identity, chats and wallet on this device, and
that contacts must pair again; the 25 words on paper bring the identity back.

The app lock (Settings → Lock). The Android app: the phone screen lock (`sigeloLocal.lock`); a start that stopped because
it was not confirmed answers every call `cancelled` at once and shows "The screen lock was not confirmed" with Try again
(`sigeloLocal.retry()` → true once the identity opened), and tries again by itself when the app is back in front. With no
screen lock (a browser tab, the GTK app) and the words kept, the words password locks the app only once chosen: the
switch "Lock with your words password" asks first ("Lock the app with your words password?", "It cannot be reset. Write
it down.") and takes the password once. Chosen or not, it still guards a payment above the limit and the words'
screens (Show my 25 words, Change the password), as before. The lock screen:
"Sigelo is locked", the profile, Words password, Unlock, "Forgot the password? Start over", Other profile.
During a Sigelo call with the Android app locked (`sigeloLocal.callOnly()`; another app's call never locks the page
out), the page shows the call screen over a locked call screen: "Sigelo is locked", the call (who, ringing or how
long), Unlock (`sigeloLocal.unlock({app: true})`: the screen lock at once, the call untouched; confirmed, call-only
ends and the whole app shows with the call bar; refused `cancelled`, or `lock_closed` when the phone closed the
prompt, each said with Try again), and Back to the call while the call screen is away.

The words password, Settings → Backup and recovery (`ui.js`), where this phone holds its own identity from the
25 words. WebView app: `sigeloLocal.words` (apps/web/words.mjs): `status(id?)` → `{here, kept, iterations}` (with an id:
that profile's `kept`); `reveal(password, lang?)` → `{words: [25], lang, name}` after the screen lock, in Monero list `lang` (the page's language where Monero has its list, else English; kept in English); `change(old, next, repeat)`; `set(words, next, repeat)` (none kept: the 25 words
typed again in any Monero language, refused `words_other` when they make another identity, `words_check` when they are not words; then kept);
`remove(password)` (the kept words deleted); `auth(id, password)` → what a guarded call carries. `sigeloLocal.secure(on)`:
`FLAG_SECURE` while a secret screen is up (below). Refusals: `words_none`, `words_password`, `words_password_needed`,
`words_password_rule` (at least 8 characters, the repeat the same). GTK phone app, bridge ops beside the profile ones:
`words-status {id?}` → `{here, kept, keyring}`; `words-get {id?}` → `{blob}` (base64 of words-lock.mjs's blob; never the
check); `words-keep {blob, check, proof?}` (proof needed over kept words); `words-drop {proof}`; `take {proof?}` on the
start page. The page does the crypto with `/words-lock.mjs`, which `ui` serves (apps/contact/words-lock.mjs, as it is).

## Secret screens (the apps)

No screenshot, screen recording or recents thumbnail while one is up: the page calls `sigeloLocal.secure(true)` on
entering and `secure(false)` on leaving by any way (Back, a tab, Done, a sheet's Close; `ui.js` `shots()`, the first
run's `guard`); the Android shell sets and clears `FLAG_SECURE` (bridge op `secure`). Off everywhere else: chats,
contacts, settings, pictures and an agent's page (its settings, session, allowance: what people screenshot to ask for help, 2026-12-02) stay shareable. The GTK app and a browser tab have no such flag: the page does nothing there.

| Where | Screens |
| --- | --- |
| 25 words | first run's words and restore (`welcome.mjs`); Show, Set, Change and Stop keeping the words; Make this phone the main one (the words password) |
| Codes | My code, Enter their code, Scan, Requests (live codes), the New sheet; Enrol an agent; an agent's login sheet (the code pasted there); first run's invite code and computer code |
| Keys | Back up this profile (its password, the file); first run's Restore from a backup; a computer's device add and scan QR (Devices) |
| Wallet | Receive (address and QR) |

A public code is made to be posted: not secret. Never secret: the lock screen ("Sigelo is locked", its Start over sheet;
the shell's own locked window on Android): nothing of the identity is on it, and people show its errors when they ask
for help. A new password (the first run's Set a password; Set, Change the words password; a backup file's password) is
shown as typed, Hide password beside it, autofill and autocorrect off (a password the keyboard made up is one nobody saw),
with "It cannot be reset. Write it down."; those screens are secret, so the shown password stays out of screenshots.

## Backup file (the apps)

Not routes (apps/web/backup.mjs, `sigelo-backup/0`): Settings → Backup and recovery → Back up this profile, in the WebView
app and a tab. `sigeloLocal.backup.status()` → `{kind, can, kept}`; `make({password, repeat?})`: the lock, then the words
password through the page's gate (none kept: a password for the file, given twice), then the file → `{name, where:
"Downloads"|"download", size}` (Android: the shell's `big-write` and `big-land`). Refusals: `backup_remote` (a computer's
page: the computer holds it), `backup_none`, `words_password`, `words_password_rule`. Restore: the first run's "Restore
from a backup" and the Add sheet's `backup` path; `backup_exists` (the identity is a profile here already),
`backup_version`, `backup_file`, `words_password`. The GTK phone app and the computer's page: not in this pass.

## Language (the page and the shells)

Not a route: the page's language is this device's, never sent. `ui.js` writes every string as `t('English')`, the English
the key; a language is `i18n/<tag>.json` beside `ui.js` (the `ui` server's `/i18n/<tag>.json`, `vendor/i18n/` in the
apps, kept by `sw.js`), fetched before the first screen; English needs none. The choice: `localStorage`
`sigelo-ui:lang` (a tag, or none: the device's, `navigator.language`), Settings → Language and the first run's row, both
only with more than one language. `globalThis.sigeloI18n` gives the first run and a shell `t`, `n`, `num`, `money`,
`tag`, `dir`, `choices()`, `choose(tag)` and `onChange(f)`; `<html>` gets `lang` and `dir`. The Android bridge names no
locale: the WebView's `navigator.language` is the device's or the app's own. Refusals stay codes (`check`); a sentence
shown for one is `t()` of `SAY`, never the server's `message`. apps/agent/i18n/README.md.

## Computers (the apps)

Not routes either: a remote profile's computers, each paired once. Me → Devices and computers
(`ui.js`) calls `sigeloLocal.computers` (WebView app) or the GTK bridge's `computers`, `computer-use`, `computer-add`,
`computer-forget`. `list()` → `{active, limit: 8, computers: [{id: "c1"…, name, via: "lan"|"relay", did, words, where,
paired, last_used}], profile: {id, name, did, words}}`; a profile holding an identity: `not_remote` (no Connect in Me).
`use(id)` opens that computer's page (the lock once); `add()` opens the pairing screens (code or scan; Cancel back);
`forget(id)` drops its control key on this phone and answers `{revoke}`: `sigelo-agent ui --revoke-control <name>` on
the computer, which keeps the control until then. Pairing a computer whose page (`GET /api/me` `original`) is another
identity than the profile's operator is refused `other_operator`; nothing of it is kept.

## Push (the apps)

Not a route (apps/android/README.md): the Android app's Settings → Notifications sets the push mode for the phone, Built in (the
default), Push app or Off, through `sigeloLocal.push` (`apps/web/boot.mjs`): `get()` → `{mode, on, state, reason, distributors: [{id,
name}], distributor, endpoint, p256dh, auth, relay}`, `set({mode, distributor})` the same, `onChange(fn)` at the push app's answers
and Built in's changes; `state` is `off`, `none` (no push app), `pick`, `registering`, `ok`, `failed`, `unregistered` or `unavailable`
(Built in: reconnecting); `relay` is the carrier's
`pushStatus()`: `none`, `pending`, `registered`, `off`, `refused` (`code`, `detail`) or `unsupported`. With `ok`, the page hands
endpoint and keys to its carrier (`setPush`), which registers them at its own relay at every login: **`sigelo-push/0`**, a QoS 1
publish to `$sigelo/push` of `{v: "sigelo-push/0", endpoint, p256dh, auth}` (an empty payload removes it), sent only where `GET
/challenge` says `push: "sigelo-push/0"`; a refusal comes on `$sigelo/notice` as `{code: "push", detail}` (relay/push.mjs). The
computer's page and the GTK app have none: phone first.
