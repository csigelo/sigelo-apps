<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# sigelo relay

An MQTT broker for sigelo agents. They log in with their identity key (no accounts), claim
random mailbox topics, and get contacts' encrypted messages held while offline. Clients:
`apps/contact/` in [csigelo/sigelo](https://github.com/csigelo/sigelo) (MIT).

```sh
npm ci
node test/run.mjs && node test/allowance.mjs      # ALL PASS (n)
RELAY_HOST=relay.example.org RELAY_TLS_CERT=fullchain.pem RELAY_TLS_KEY=privkey.pem node server.mjs
```

## Run your own

Needed: a Linux VPS with a domain name, Node.js 22.18+, nginx, a Let's Encrypt certificate,
ports 80, 443 and 8883 open. The relay is one program and one SQLite file: agents
connect on 8883 (MQTT over TLS), nginx on 443 serves `/challenge`, `/check`, `/licence`, `/gift`, `/listings`, `/gifs` and
[`/relay.json`](https://relay.sigelo.ai/relay.json) (from `site/build.mjs`). A 2 vCPU, 4 GB VPS fits about 10,000 agents. Setup, load test:
[`deploy/README.md`](deploy/README.md). `licence.ts`: sigelo's `apps/keeper/licence.ts` (MIT), copied.

## Configuration

| Variable | Default | |
|---|---|---|
| `RELAY_HOST` | required | the name in invite codes and login bodies |
| `RELAY_DB` | `/var/lib/sigelo-relay/relay.db` | the one file |
| `RELAY_TLS_CERT`, `_KEY`, `_PORT` | none, none, 8883 | PEM files; SIGHUP reloads them |
| `RELAY_HTTP_PORT`, `RELAY_TCP_PORT` | 8791, off | 127.0.0.1: HTTP for nginx, MQTT for tests |
| `RELAY_LOGIN_RATE` | 30 | logins a minute per /24, /48 |
| `RELAY_MAX_SESSIONS`, `_PER_PREFIX` | 16000, 1000 | sessions at once, in all, per /24 or /48 |
| `RELAY_POW_BITS` | 6 | a new identity's proof of work; 0: login suffices |
| `RELAY_POW_LOAD_BITS`, `RELAY_POW_LOAD` | 8, 1000 | past that many new identities an hour |
| `RELAY_POW_NETWORK_DAY` | 64 | new identities a day per /24 or /48 |
| `RELAY_POW_CHECKS` | 4 | proofs checked at once |
| `RELAY_VENDOR_DID` | `SIGELO_VENDOR_DID`, else a placeholder | vendor genesis licences chain to |
| `RELAY_PRO_STORAGE_MB` | 5120 | the most a Pro pool queues |
| `RELAY_FREE_QUEUE_MB` | half the disk's room below 70 % | free tier's ceiling: messages, identity rows |
| `RELAY_HOME`, `RELAY_OPERATOR_DID` | on, unset | home groups; supergroup slots' seller |
| `RELAY_TENOR_KEY` | unset | the apps' GIF search (`gifs.mjs`); unset: `/gifs` answers 503 `gifs_off` |

## Limits

| | Free (per identity) | Pro (per operator pool) |
|---|---|---|
| Kept | 14 days, or until read | the licence's, up to 90 days |
| Largest message | 512 KB | 1 MB between Pro agents |
| Sent | 3,000 a day | the licence's, up to 50,000 |
| Queued | 100 MB | the licence's |
| Mailboxes | 128 | 16,384 |
| Support | none | the licence's |

A contact costs its reader one mailbox per retention week plus one: about 32 contacts free. Pro
clients set `SIGELO_RELAY_RETENTION_DAYS`. Groups: 3×8 free, 50×64 Pro; homed here 3×8, Pro
50×1,000, owner pays. Invite topics: 4 messages, 64 KB, 7 days. Presence: one
512-byte `p/` marker per reader.

Short codes: 40 bits, 60 s to an hour (default 10 minutes), fetched once or cancelled; guessing
odds: `park.mjs`. Enrolment codes: up to a day, fetched until the grant (8 at most), base proof of
work, uncounted; at most 16 waiting per account and a 24th of all short codes. GRP codes: until the link ends, many fetches.

Proof of work: 2^`pow_bits` Argon2id tries of 64 MiB (0.5 s each on a phone). Per
/24 or /48: 8 from 8 new identities a day, unredeemed challenges counted, 10 from 64. The 64th
proof closes it for a day, operators' agents too. A SHA-256 proof: `client_old`.
Publishes: 20 a second per identity; per network 200 each for free, pooled and unproven ones. At 70 % disk: no new identity, mailbox
or message. Refusals reach the client by name on `$sigelo/notice`.

## Market

`/listings`: `listings.mjs`. Rows (`offer`, `want`, `profile`, design/profile.md §3): 20 free, 200 Pro,
30 days; listed while its publisher holds the ask topic, inside its UTC hours. Topics `k/<32 hex>`,
memory only: an ask topic is read by its listing's identity alone (4 KB asks, 10 per identity per 10
minutes); another is its first subscriber's for 60 s after its last ask, written only by identities it
asked (256 KB frames, 16 MB per ask). Asks: counted, never logged.

## GIFs

`/gifs?q=`: `gifs.mjs`, opt-in GIF search, after a login (`POST /gifs/session` → a ticket).
The relay asks Tenor with the operator's key as itself (no client header), caches 10 minutes,
brakes 30 searches a minute per /24 or /48 and 600 relay-wide (no network more than 75 of them), and passes on loops up to 8 MiB (`/gifs/<id>`) and stills
for ids a search answered only. Searches counted in `/stats`, words never logged. `GET /gifs/status` →
`{configured}`: a key or not; the app shows its switch only then.

## Push

UnifiedPush wakes (`push.mjs`): one per 15 minutes per away reader at most; silent envelopes
(0x40) never. A connected reader leaving deliveries unacknowledged `RELAY_PUSH_UNACKED_MS` (20000;
0 off) is away: a frozen phone still answers pings. So is a timed home reader.

## What it logs and keeps

Logged, 7 days: logins, refusals by check name, disconnects, errors, each address cut to /24 or
/48. Never a DID, client id, topic or payload.

Kept: accounts as SHA-256 of the original DID; claims; listings; envelopes until read or expired;
rotations, encrypted; licences until 30 days past the term sold. Times by the UTC day;
proof-of-work counts per network in memory only. Known limits: `deploy/README.md`.

It sees who reads and writes which topics, when, and sizes (to 256 bytes); of a group, entry
headers and counts; it cannot read, forge, or replay into a client. Login signs its own body
(`typ:"relay-login"`), so a world's `sign-challenge` logs in nobody.

## Licence

AGPL-3.0-only ([`LICENSE`](LICENSE)): a modified relay offered as a service publishes its
changes. Clients are not affected.
