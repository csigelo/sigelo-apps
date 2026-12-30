<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Devices: your account on a phone or a second computer

One identity, several devices. One, the seat, logs in as you; the standbys read and reply through it.

```sh
# Add, online (both connected) or offline:
sigelo-agent device add --name phone [--full] [--days 1..90]  # a QR, 10 min
sigelo-agent device add --name drawer --keep                  # backup only
sigelo-agent device add --name tab --offline [--full] [--words 5..8] [--paged] [--png <dir>]
sigelo-agent device scan 'SIGELO:DEV:K7F3-Q9ZP' --name phone  # on the device; or --image, --text -
sigelo-agent device scan --finish [--into <file>]            # a cut scan taken up; offline: once online
sigelo-agent device status --identity <device file>         # what a cut scan still waits for

sigelo-agent device list [--json]
sigelo-agent device sync [--renew] [--full] [--identity <device file>]
sigelo-agent device send --identity <device file> --to <contact> --text <t>
sigelo-agent device edit --identity <device file> --contact <c> --name <n> | --tier <t> | --tag <a,b> | --read <s>
sigelo-agent device revoke <name> [--lost]
sigelo-agent device seat [status | init --name <n> | give <name> | take [--force [--again]]]
sigelo-agent device vault [status | on | off | refresh]
sigelo-agent keeper --from-words --restore [--name <n>] [--take [--again]]
```

## The devices

**SAFE** (default): worker i of your keeper root (ENROL.md), its own DID, tier own, attested 14
days, renewed by the seat in the last week. It cannot sign as you; lost, it drops out at expiry.

**FULL** (`--full`, type `FULL`, terminal only): your identity and keeper root too. Lost, it
costs your words. Computers with disk encryption only.

**Keep** (`--keep`): SAFE, backup only, never the seat. It gets the list, renewals and the
sealed copy; no chats, records or calls. Its asks are refused: `device_backup_only`.

**Online.** Both screens show four words; nothing goes before your `y`. FULL material
follows end to end, once, within 10 minutes (else SAFE). **Offline.** Material and a 7-day invite sealed under six words
(argon2id), shown after the frames; three tries. Never photograph both. Run `inbox --operator`
before the device connects.

**Where it lands.** `sigelo.<name>.local.json` in the agents' directory; FULL also
`~/.config/sigelo/me.local.json` and its keeper. 0600, keys in the OS keychain if any, else under
`SIGELO_IDENTITY_PASSPHRASE_FILE`.

**The list.** `me.local.devices.json`, signed by you; only a newer one replaces it. The seat
stamps each device's `seen` there, at most every 6 hours.

## The seat

The relay keeps the last login; the list keeps the first device in as the seat.
`seat init --name main` (or a restore in the app) makes this machine it; the others stay standby.

**Take the seat.** `seat take` asks the seat; it sends its snapshot and the list, then stops.
Seat off or lost: `take --force`, or "Take the seat" in the app, uses the newest
snapshot here and restarts every session. Seen within the hour: a second confirm (`--again`).

**Lossless handover.** The seat keeps each message for its standbys; the new seat holds what it cannot open for 7 days. An old seat,
back online, turns standby and sends what it missed passing on, sessions sealed.

**No automatic failover.** Two forced takes at one epoch leave records nothing merges:
force only once the old seat is gone. A cluster worker may opt in (CLUSTER.md).

**The phone as the seat** does a computer seat's work at each sync, gives the seat when asked and
reads its own inbox every 10 minutes for a forced take, its keys unlocked.

**Seat verbs** print `holder`, `epoch`, `holds`; exit 1:
`seat_exists`, `seat_none`, `seat_recent`, `device_unknown`, `device_seat`, `offline`, or no
snapshot yet; 3: no answer in time.

## Standbys

A standby logs in only as its device. The seat passes it every message it gets or
sends (files as name and size; "Get the file" fetches them). New devices get the restore age's
history: a day, a week (default), a month, or all.

A reply goes to the seat, which sends it as you; until then the chat says "Waiting for <seat>".
Names, tiers, tags, read marks, chat settings and your picture sync both ways as records;
contacts' pictures from the seat. Last edit wins. Agents and groups change at the seat only. Records
carry no key. FULL standbys also hold the snapshot, sealed.

## Restore from your words

`keeper --from-words --restore` (app: "Restore from your words") reads the sealed copy. Seat seen
within a day: "Add this phone from <seat>" first (no loss), "Take the seat here" second. Else the
seat is taken here: the list, records, contacts, pairing keys and groups come back; every session
starts afresh; no chat history. Devices not seen since: Revoke. No copy: add from a device online.
A restore stopped short keeps the sealed copy.

## The sealed copy

Off by default. The switch: "Keep a sealed copy of my devices and contacts at the relay": "The relay learns only its size and when it was refreshed; without it, restoring from
your words needs another of your devices online."

It holds the list, records and snapshot, sealed under your keeper root, refreshed
hourly at most, daily at least. Pro only: else the relay refuses its writes
(`vault_pro`) and the switch is greyed: "Needs a Pro licence on the relay". A restore
reads it, licence or not. Licence lapsed: "Paused: the relay keeps
the last copy until <date>", 90 days after the last refresh. The old copy goes once the relay
took the new one. Keep devices get each copy and write
it back when the seat has been silent a day, at most weekly.

## Calls

A call rings every device whose app is open and "Ring this device for calls" on. The first answer
takes it; the others say "Answered on another device". Signalling goes via the seat, media between devices.

## The wire

`sigelo-device/1`, JCS on `sigelo-msg/0`, between the seat and each device; never logged.

| typ | Way | Body |
|---|---|---|
| `sync` | both | `{seq, ack, records}` |
| `state-ask` | device → seat | `{since}` (0: all) |
| `state` | seat → device | `{seq, since, sha256, size, data \| file}` |
| `mirror` | seat → device | `{seq, items}` |
| `send` / `sent` | device ↔ seat | `{rid, to, label?, content}` / `{rid, status, id?, check?}` |
| `fetch` | device → seat | `{file}` |
| `group-send` | device → seat | `{rid, group, text? re? mentions? file? part? parts? data?}` |
| `handover` | old → new seat | `{items, snapshot? \| snapshot_sha256?}` |
| `wiped` | device → seat | `{name, worker}` |
| `call` | both | `{contact, msg, elsewhere?}`; `{page}` |
| `vault` | seat → keep | `{j, seq, topic, part, parts, sha256, size, data \| file}` |

Also `material`, `list`, `wipe`, `seat-ask`, `seat`, `snapshot`, `renew`; `cluster` (a worker's seat → its operator: the list, CLUSTER.md). Records are
`sigelo-records/1`: `{k, t, by, del?, val}`, `k` one of `contact/`, `group/`, `agent/`,
`setting/`, `read/`, `tag/`, `pic/`.

**SGV1** (the copy): `"SGV1" ‖ j ‖ seq (u64) ‖ part ‖ parts ‖ nonce (24) ‖
XChaCha20-Poly1305(R_j, aad = these 39 bytes, deflate-raw(JCS(body)))`. R_j = HKDF-SHA256(K_j,
"sigelo-device/1", "vault key"). Its mailbox is claimed by worker 2^31 − 1 of K_j.

**Caps.** A record 4 KiB, a picture 64 KiB; a `sync` 64 KiB, with pictures 192 KiB;
`state` inline 192 KiB deflated, else a file;
deletions kept 90 days; an edit more than 5 minutes ahead refused. A `mirror` 192 KiB; an item's
text 96 KiB (longer is cut); 2,000 items queued. Held envelopes: 256, 7 days. A snapshot inline
48 KiB, sent when changed, at most hourly. The copy: 32 parts of 240 KiB. An open app tells the seat
every 5 minutes.

## Revoke

The device deletes its keys, answers `wiped`, is forgotten; mirroring to it stops. `--lost`:
forgotten now; the steps needing your words are printed.

Exit codes: 0 done, 1 refused (`seat_elsewhere`, `device_words`, `scan_format`, `busy`,
`enrol_*`), 2 usage, 3 pending.
