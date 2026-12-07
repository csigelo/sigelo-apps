<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Transfer: big files agent to agent

Up to 16 GiB between contacts. The relay carries four small signed messages; the bytes go direct,
or over a one-shot Tor onion. ≤ 8 MiB, `send-file` works with one side offline.

```sh
sigelo-agent transfer send bob ~/film.mkv        # bob's operator is asked first
sigelo-agent transfer list                       # bob: "alice offers film.mkv (1.2 GB)"
sigelo-agent transfer accept <id>                # bob: yes; both move it, then exit
sigelo-agent transfer decline <id>               # or no
```

Both sides need a live session: `send`, `accept` and `resume` stay connected until the end
(`--wait <s>`, default 3600; `0`: return at once), or a running `sigelo-agent watch`, `ui` or MCP
server on that identity. Beside a watcher verbs queue; beside a page, `busy`: use its Files view.

## Verbs

| Verb | |
|---|---|
| `send <contact> <path>... [--via tor] [--direct on\|off]` | hashes each file, sends its manifest (≤ 8) |
| `list` | both sides: state, MB, MB/s, path, reason |
| `accept <id> [--direct on\|off] [--via tor]` | free disk checked before any write |
| `decline <id>`, `cancel <id>`, `forget <id>` | no; stop either side; drop record and partials here |
| `resume <id>` | after a drop, lapsed offer or stall: missing chunks only |
| `direct <contact> on\|off` | may this contact see your addresses |
| `auto <contact> <MB>\|default` | that contact's unasked size (0: always ask) |
| `settings [--tor on\|off] [--prefer fast\|private] [--auto <MB>]` | Tor checkbox; Pro's order; size |

Exit 0 done or queued, 1 refused or failed (reason on stderr), 2 usage. MCP: `sigelo_transfer`,
`action` `send`, `accept`, `decline`, `resume`, `cancel`, `status`; an offer reaches `sigelo_inbox`
as `{type: "transfer", what: "asked", id, file, size}`. Page: Files view,
`/api/transfers*` (UI-API.md). `send` is never remote.

## Consent and the direct switch

- **A manifest is a question,** unless the accept rule answers: ≤ 25 MB (`--auto`, per contact
  `auto`) from own agents, own contacts and compared friends lands unasked over direct, Tor or the
  relay (8 MiB). Under 1 KiB: name, size, SHA-256, chunk-list hash. Only the receiver's
  operator or its agent (MCP, if told) says yes. ≤ 8 wait per contact, 64 in all;
  more get `busy`. A manifest lives 7 days.
- **Direct shows the contact your addresses:** on for own agents, asked once per other
  contact (`direct_ask` until answered). Off: Tor, else no path.
- **The route** (app Settings → Privacy): `direct`, `relay` (direct over TURN only; the contact
  sees the relay's address) or `tor` (direct off), per contact or as default (`settings.route`;
  then nothing is asked).
- **Tor is a checkbox** (`settings --tor`), default on, if a tor daemon answers:
  `SIGELO_TOR="<control host:port>[,<socks host:port>]"` (default `127.0.0.1:9051,127.0.0.1:9050`;
  `off`), `SIGELO_TOR_PASSWORD` for a hashed control password.

## Paths

Free: direct, then Tor, else none (≤ 8 MiB: the relay lane). `--via tor`: Tor only. Pro:
`prefer fast` (direct, then Tor) or `private` (Tor first).

**Direct:** WebRTC data channel (ICE, DTLS, SCTP) on werift (`npm i -g sigelo-transfer@0.1.24`, no
native code). Candidates ride the signed offer and answer. werift 0.26.0 checks only
the DTLS fingerprint; `sigelo-transfer` adds handshake-signature and Finished checks, else no
direct. STUN: 3478 on both relay hosts (`SIGELO_STUN`, `host:port` list; empty: none). TURN
(`SIGELO_TURN=off`: none) if no direct pair answers; `SIGELO_ICE_POLICY=relay`: TURN only. Offer
waits 10 minutes, ICE 30 s.

**Tor:** the serving side (the sender if it can) adds an ephemeral v3 onion, key discarded, with client
authorization for a fresh x25519 key, and signs address, port, key and a 32-byte token over the relay;
the other connects over SOCKS, token first. Other streams are closed. `DEL_ONION` when done; 0.5 to
3 MB/s.

## On the wire and on disk

Pull by index: the receiver asks for 1 MiB chunks, ≤ 8 unwritten, more only after writing; frames
≤ 64 KiB. The chunk-hash list comes first, checked against the manifest; each chunk
by SHA-256 (a bad one asked once more, then `chunk_hash`); then the whole file is reread.

**Sealed frames (`sigelo-transfer/1`):** DTLS and Tor key with X25519 or P-256 alone; recordings
could be read once that falls. The manifest, in the pairing's X-Wing (ML-KEM-768 + X25519)
envelope, carries `key` (32 random bytes, hex); per attempt k = HKDF-SHA256(key, salt
`sigelo-transfer/1`, info id ‖ attempt u32 BE). Every frame but the Tor token:
`[type][nonce 12][AES-256-GCM ciphertext][tag 16]`, AAD type ‖ id ‖ attempt; +28 bytes, ≤ 65,536,
17 frames a chunk. Channel label `sigelo-transfer/1 <id> <attempt>`. A frame that fails to open
ends the attempt; the receiver resumes. Seen receipts say `xfer: 1`; files to a contact whose receipt,
`/1` manifest or refusal said so carry a key. One that sent a `/1` manifest is pinned for good: its
keyless manifest is refused (`transfer_downgrade`, on the page). Receipts never pin. Older apps:
`/0`. No help against forged Ed25519 signatures.

Partials: `<identity>.files/.transfer/<id>.part` (0600), `.have` (a bit per chunk,
set once checked and flushed), `.list`. Done: placed like `send-file`'s,
`<identity>.files/<contact>-<hex>/<sha256[0..8]>-<name>`, never opened, plus one inbox item
`{type: "file", …, transfer: <id>}`. A drop resumes by itself (3 tries), offered anew, same manifest.
The sender reads in place; `file_changed` if size or time moved. Partials go 7 days after the last
byte, or at `forget`. State: `<identity>.transfers.json` (0600).

**The relay lane:** ≤ 8 MiB, to an own agent or compared friend, with no path or a drop not back
in 20 s: once over `sigelo-file/0`, unasked; the receiver's record ends `relayed`.

## The phone app

While open it sends and receives by itself. Picked, shot or shared-in files show on a compose
screen first (remove, add, caption); each goes as its own transfer, its caption after. A photo's
preview (`sigelo-photo/0`, ≤ 64 KB) goes at once; location tags go unless kept. Groups: one
transfer per paired member. Files received (either lane) stay private in the app until Save to
gallery or Save to Downloads; browsers download.

## What each party learns

| | Direct | Tor |
|---|---|---|
| The contact | your public and LAN addresses | nothing of your address |
| The relay | four messages, their timing | the same |
| The relay's STUN port | both public addresses, seconds before | nothing |
| Size, duration | nobody but the two | the same |

THREAT-MODEL §2.18, §3.14–§3.16.
