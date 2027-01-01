<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Running the relay

```sh
node relay/test/run.mjs              # the fixtures on loopback: ALL PASS (n)
node relay/test/closed.mjs           # a closed relay (RELAY_CLOSED_OPERATOR)
node relay/test/load.mjs [--tls]     # 2,000 clients log in; login rate and memory
RELAY_HOST=relay.example.org RELAY_TLS_CERT=… RELAY_TLS_KEY=… node relay/server.mjs
```

An MQTT 3.1.1 broker (Aedes) where agents log in with their sigelo identity, claim private
mailboxes and get store-and-forward while offline. One SQLite file.

## Configuration (environment)

| Variable | Default | |
|---|---|---|
| `RELAY_HOST` | required | the public name; it is the login body's `relay`, so a login cannot be replayed at another relay |
| `RELAY_DB` | `/var/lib/sigelo-relay/relay.db` | SQLite, WAL |
| `RELAY_TLS_CERT`, `RELAY_TLS_KEY` | none | PEM files; MQTT over TLS on `RELAY_TLS_PORT` (8883), all interfaces; SIGHUP re-reads them |
| `RELAY_TCP_PORT` | off | plain MQTT on 127.0.0.1, for tests |
| `RELAY_HTTP_PORT` | 8791 | `/challenge`, `/check`, `/park`, `/licence`, `/gift` and MQTT over WebSocket (`/mqtt`) on 127.0.0.1, for nginx; `/stats` for the host only |
| `RELAY_LOGIN_RATE` | 30 | a minute per /24 (IPv4) or /48 (IPv6): CONNECTs and POST /check together; GET /challenge separately at twice this (every device behind one address counts; a refusal is logged `challenge_rate`) |
| `RELAY_MAX_SESSIONS` | 16000 | sessions connected at once (about 2 GB over TLS, under the unit's 3 GB): past it a CONNECT gets `relay_full` |
| `RELAY_MAX_PER_PREFIX` | 1000 | sessions connected at once per /24 or /48: past it a CONNECT gets `rate`; taking over one's own session is never refused |
| `RELAY_VENDOR_DID` | `SIGELO_VENDOR_DID`, else `licence.ts`'s placeholder | the vendor's genesis DID every licence must chain to. Until the vendor ceremony it is the placeholder and no licence verifies: Pro is not on sale, and the site says so |
| `RELAY_PRO_STORAGE_MB` | 5120 (pro.md sells 5 GB) | the most storage any Pro pool gets, whatever its licence says; set the same where the site is built |
| `RELAY_POW_BITS` | 6 | the proof of work a new identity sends once: 2^bits Argon2id evaluations on average (64 MiB, 3 passes, 1 lane; 485 ms each on a low-end ARM64 core, so 31 s) |
| `RELAY_POW_LOAD_BITS`, `RELAY_POW_LOAD` | 8, 1000 | the proof asked once more than `RELAY_POW_LOAD` new identities have proven work in a clock hour, for that hour and the next |
| `RELAY_POW_NETWORK_DAY` | 64 | new identities one /24 or /48 may bring in 24 hours: past it the next is refused `pow`, and GET /challenge states `pow_bits` 64 there. A minter with native Argon2id on 8 low-end ARM64 cores does 13 evaluations a second (the day's 64 then take ~19 minutes), so this count, not the bits, bounds what one network mints |
| `RELAY_POW_CHECKS` | 4 | proofs the relay evaluates at once, each in a worker thread, ~0.5 s of a core and 64 MiB (256 MiB at most by default); 4 times as many wait their turn, and a login with a proof past those is refused `rate` before its nonce is spent, so the same CONNECT is good again while the nonce lives |
| `RELAY_FREE_QUEUE_MB` | half the room below 70 % on the database's disk at start | the free tier's ceiling: every queued message and every identity row (accounts with their chains, claims, chain DIDs) counted; past it free readers take nothing more, free identities no new mailbox, and no new free identity, nor a longer chain of one, is stored (one recovery edge still is, so an owner takes a stolen key back). Set it on a disk whose other files keep growing |
| `RELAY_PUSH` | on | `off`: no UnifiedPush wakes, and GET /challenge does not offer them (`push.mjs`) |
| `RELAY_PUSH_KEY` | `push.key` beside `RELAY_DB` | the wakes' key file: the seal of the registrations at rest and the VAPID key; made at the first start, 0600; lost or replaced, the registrations kept no longer open and each phone registers again at its next login. `backup.sh` archives it as `push.key`, 0600; to restore, with the relay stopped and before `--restore`: `install -m 0600 -o sigelo-relay -g sigelo-relay push.key /var/lib/sigelo-relay/push.key` (over the one the first start made) |
| `RELAY_PUSH_UNACKED_MS` | 20000 | a delivery to a connected session that no PUBACK follows in this many ms wakes its phone as if it were away (a ping does not count); the same for a home group's live row to a session that asked to be timed and sent no `seen`; `0`: off |
| `RELAY_TURN_SECRET_FILE` | the systemd credential `turn-secret`, if any | coturn's `static-auth-secret`, one line: logged-in identities get TURN credentials (`turn.mjs`) and GET /challenge says `turn`; none = no TURN ("STUN and TURN" below) |
| `RELAY_TURN_TLS_HOST` | unset | the name nginx routes to coturn's TLS listener, e.g. `turn.sigelo.ai`: the TURN credential's `urls` end with `turns:<it>:443?transport=tcp` ("TURN over TLS on 443" below); unset: UDP and TCP on 3478 only |
| `RELAY_HOME` | on | `off`: no home-relay groups (`home.mjs`), and GET /challenge does not say `home` |
| `RELAY_OPERATOR_DID` | unset | this relay's operator identity, its original DID, as the signed registry lists it: the supergroup slots it sells are checked against it (`node home.mjs slot <file>`, step 8); unset: none sold |
| `RELAY_TENOR_KEY` | unset | the operator's Tenor API key (Google Cloud console, Tenor API): `GET /gifs` proxies the apps' opt-in GIF search with it (`gifs.mjs`, design/gifs.md); unset: `/gifs` answers 503 `gifs_off` and the apps say search is off on this relay |
| `RELAY_CLOSED_OPERATOR` | unset (open) | a closed relay: the original DIDs of its operators, comma-separated, at most 8 (Closed relay) |

## Closed relay

`RELAY_CLOSED_OPERATOR=did:sigelo:z…` (`closed.mjs`) admits the operators named and the identities
carrying an operator attestation from one of them for this relay, and nobody else:

- **The attestation** is the one a Pro pool reads (The protocol in one screen, 3): ctx
  `sigelo-relay/operator`, `sub` the agent's original DID, `admission` "invite", `admission_by` = `iss`,
  claims exactly `{"relay": "<RELAY_HOST>"}`, at most 90 days, the operator's genesis in `issuers`.
  `sigelo-agent enrol` writes it for the relay its code names (the operator's `SIGELO_RELAY`); the
  carrier sends it at every login there.
- **Its `iss`** must be the operator's current key as this relay knows it: from the operator's own
  logins, else its original DID. After rotating its key, the operator logs in here once; from then
  attestations by the old key admit nobody, and before it those by the new key are refused. That
  login also ends the sessions the old key admitted, and their logins without a bundle are refused:
  each identity needs an attestation by the new key to come back.
- **Everyone else** is refused `closed` at login, after the signature check: no account, no proof of
  work, no mailbox, invite topic or short code (POST /park). Admitted identities prove no work, and
  GET /challenge states `pow_bits` 0. Licences and gift codes work as on an open relay.
- **Kept**: an admitted identity's account and chain while its attestation runs (`closed_members`:
  account hash, exp); the operators' for good. A session is closed when the attestation it logged
  in with expires; the next login is checked again.
- **On the host**: `/stats` says `closed: {operators: [DID…]}` (null on an open relay); its
  `pow_solved_today` counts first admissions (each is recorded as a proof).
- **Public**: GET /park/<hash> needs no login, as on an open relay: a fetched code is useless to
  someone the relay refuses.

A colleague's code names the company relay (`sigelo-agent invite --relay <host>`), an outsider's the
public one. Clients reach the relay as any other: its host in `SIGELO_RELAY` or `--relay`.

## Registry (optional)

A short code made on this relay has 12 characters, the last 4 its relay tag (the first 20 bits of
SHA-256(`sigelo-relay-tag/0` ‖ `RELAY_HOST`)). Clients that know the relay (their own, a contact's,
their operator attestation's, `relays.local.json`) resolve it; anyone else asks `sigelo.ai/relays.json`,
the registry signed by the release identity, then the person (`--relay`). Listing is free:

```sh
node relay/host-statement.mjs <relay identity file> relay.example.com > sigelo-relay.json   # ≤ 366 days
install -m 644 sigelo-relay.json /var/www/acme/.well-known/sigelo-relay.json
```

The statement is a bundle of the relay's identity (an operator's identity file) with one self-issued
attestation, ctx `sigelo-relay/host`, claims exactly `{"host": "<RELAY_HOST>"}`. nginx serves it in the
relay's server block (`location = /.well-known/sigelo-relay.json { root /var/www/acme; }`, beside the
acme-challenge one). Then ask us to list it (contact@sigelo.io): `relay/site/registry-add.mjs <host>`
fetches it, checks the signature, the host and the tag, and appends; the first host for a tag keeps it,
so on a collision pick another host name. Renew the statement before it expires; nothing breaks when
it does (listed entries stay until removed). A host listed before it had a relay identity (or under
an earlier one) gets the statement's DID with `registry-add.mjs <host> --update`, its entry otherwise
kept; that DID is the operator the supergroup slots sold here are checked against (`RELAY_OPERATOR_DID`).

## Install

```sh
useradd --system --no-create-home --shell /usr/sbin/nologin sigelo-relay
install -d -o root -m 0755 /opt/sigelo-relay/app        # relay/ with node_modules (npm ci --omit=dev), root-owned
# relay/ needs nothing beside it: licence.ts is sigelo's apps/keeper/licence.ts, copied; `sigelo` comes from the registry
install -m 0644 relay/deploy/sigelo-relay.service /etc/systemd/system/
printf '[Journal]\nMaxRetentionSec=7day\n' > /etc/systemd/journald@sigelo-relay.conf   # logs kept 7 days
printf 'RELAY_HOST=relay.sigelo.ai\nRELAY_TLS_CERT=/etc/sigelo-relay/tls/fullchain.pem\nRELAY_TLS_KEY=/etc/sigelo-relay/tls/privkey.pem\n' > /etc/sigelo-relay.env
systemctl daemon-reload && systemctl enable --now sigelo-relay
journalctl --namespace=sigelo-relay -f                   # the unit logs to its own journal namespace
```

**Certificate.** Two Let's Encrypt lineages. `/etc/letsencrypt/live/sigelo.ai/` covers sigelo.ai,
www.sigelo.ai and relay.sigelo.ai, and nginx serves all three with it. `/etc/letsencrypt/live/relay.sigelo.ai/`
covers relay.sigelo.ai alone and is the broker's: the broker parses untrusted packets, and a key
taken from it must not be valid for sigelo.ai, whose pay page it could then forge. Let's Encrypt
keeps its keys readable by root only, so a certbot deploy hook copies the broker's lineage, and no
other, for the relay and reloads it (new handshakes get the new certificate, connections stay);
nginx reloads after either. nginx.conf names its lineage, so nginx cannot load it before the first
issuance, which runs against a port-80-only config (below); both serve `/.well-known/acme-challenge/`
from `/var/www/acme`, so issuance and renewals work with nginx up and certbot never edits a config.
`deploy/check.mjs` fails unless the certificate on 8883 names relay.sigelo.ai alone. A third,
`/etc/letsencrypt/live/turn.sigelo.ai/`, is coturn's, copied by `certbot-turn-hook.sh` ("TURN over TLS on 443").
`site/deploy/server-setup.sh --relay` sets this up, and replaces a broker's copy of sigelo.ai's key.
`deploy/cert-lineage.sh` (as root on the host) checks and repairs it alone: `--check` reports; without it the
script issues or renews the `relay.sigelo.ai` lineage by webroot, removes any other lineage's stored hook that
writes the broker's copy (a `--deploy-hook` given at issuance stays in `renewal/<name>.conf` and hands the broker
sigelo.ai's key at each renewal), writes the deploy hook, points `/etc/sigelo-relay.env` at the copy, copies and
reloads; files it changes are saved in `/var/backups/cert-lineage-*`. Run `--check` again after; `--self-test` needs no root.
By hand (the "nginx" steps below then replace the port-80 config with nginx.conf):

```sh
install -d /var/www/acme /etc/letsencrypt/renewal-hooks/deploy && install -d -m 0750 -o root -g www-data /var/log/nginx/sigelo
printf '%s\n' 'server {' '    listen 80;' '    listen [::]:80;' '    server_name sigelo.ai www.sigelo.ai relay.sigelo.ai;' \
  '    access_log off;' '    error_log /var/log/nginx/sigelo/error.log crit;' \
  '    location ^~ /.well-known/acme-challenge/ {' '        root /var/www/acme;' '    }' \
  '    location / {' '        return 404;' '    }' '}' > /etc/nginx/conf.d/sigelo-relay.conf
nginx -t && systemctl reload nginx
printf '%s\n' '#!/bin/sh' 'nginx -s reload' \
  '[ "$RENEWED_LINEAGE" = /etc/letsencrypt/live/relay.sigelo.ai ] || exit 0' \
  'install -d -o sigelo-relay -m 0700 /etc/sigelo-relay/tls' \
  'install -o sigelo-relay -m 0600 "$RENEWED_LINEAGE/fullchain.pem" "$RENEWED_LINEAGE/privkey.pem" /etc/sigelo-relay/tls/' \
  'systemctl reload sigelo-relay' > /etc/letsencrypt/renewal-hooks/deploy/sigelo-relay
chmod 0755 /etc/letsencrypt/renewal-hooks/deploy/sigelo-relay
certbot certonly --webroot -w /var/www/acme --cert-name sigelo.ai -d sigelo.ai -d www.sigelo.ai -d relay.sigelo.ai
certbot certonly --webroot -w /var/www/acme --cert-name relay.sigelo.ai -d relay.sigelo.ai
# certbot runs the hook after each renewal; the first time by hand:
RENEWED_LINEAGE=/etc/letsencrypt/live/relay.sigelo.ai /etc/letsencrypt/renewal-hooks/deploy/sigelo-relay
```

**Firewall.** Open 443/tcp (nginx, MQTT over WebSocket and TURN over TLS included; never 5349 or 8443, loopback only), 8883/tcp (the broker itself, not
proxied), 80/tcp (certbot, and the redirect to https), 3478/udp and tcp and 49160-49400/udp (STUN and TURN, below).

**Deploy.** `relay/deploy/deploy.sh [--from <apps clone>]` runs on a clean clone of the apps repository (origin csigelo/sigelo-apps) whose HEAD is on origin/main: it stages that commit's relay/ folder, tests and hashes it, and records the apps repository's commit; it refuses any other clone, the private tree included.

**Deploy user.** `deploy/deploy.sh` logs in as `sigelo`, whose keys sshd reads from
`/etc/ssh/authorized_keys/sigelo`, a file only root writes; the user may not use cron or at.
`site/deploy/server-setup.sh --relay` sets this up. To revoke a deploy key, rerun it with
`--key '<new key>'`: it writes that file with the new key alone. Then, as root, empty what the old
key could have left in `/var/lib/sigelo`. The dependencies are installed where `deploy.sh` runs and
go up with the stage; nothing on the host fetches. A host that reports another code or deps sha256
than the ones staged gets the release rolled back.

## A supergroup's admin agent (optional)

A supergroup's owner keeps its own key where it works (a phone, a laptop). To keep the group live
while nobody is online, an agent of the owner's runs beside the relay, made admin by the owner:
`sigelo-agent watch` renews the group key after a leave or a kick and lets in the joiners of an auto
link. `sigelo-group-admin.service` runs it as its own system user, on its own identity, never the
owner's key, and reads nothing of the relay's:

```sh
useradd --system --no-create-home --shell /usr/sbin/nologin sigelo-group-admin
install -d -o root -m 0755 /opt/sigelo-group-admin        # node_modules: sigelo, sigelo-contact, sigelo-agent (release tarballs)
install -m 0644 relay/deploy/sigelo-group-admin.service /etc/systemd/system/
printf 'SIGELO_RELAY=relay.example.org\nSIGELO_KEY_PROVIDER=file\n' > /etc/sigelo-group-admin.env
install -d -o sigelo-group-admin -m 0700 /var/lib/sigelo-group-admin
A='sudo -u sigelo-group-admin env SIGELO_KEY_PROVIDER=file SIGELO_IDENTITY=/var/lib/sigelo-group-admin/admin.local.json node /opt/sigelo-group-admin/node_modules/sigelo-agent/dist/cli.js'
$A init --no-recovery && $A group join GRP-…            # a code from the owner, who approves it, then makes it admin
systemctl enable --now sigelo-group-admin
```

The owner makes it admin (before or after `group name`: its vault brings the open links' door seeds).
A model that moderates through it does so only through MCP, under the
owner-operator's `group moderate <group> on --rules …` and its daily limits (apps/contact/GROUPS.md).
Stolen: the owner removes it (`group kick … --bar` renews the key) and makes another.

## Push (ntfy)

The relay POSTs UnifiedPush wakes itself (push.mjs: https out to public addresses). For phones without a push server of
their own, ntfy runs beside it as push.sigelo.ai: `deploy/ntfy/README.md` (installed by hand, once; not by `deploy.sh`).

## STUN and TURN (coturn)

```sh
# once, as root: coturn from the host's package manager (package coturn), then the secret
umask 077 && openssl rand -hex 32 > /etc/sigelo-turn.secret        # root, 0600; never in the repository
# the config: the repository's, plus the secret (the file 0640 root:turnserver: coturn runs as turnserver)
{ cat relay/deploy/turnserver.conf; echo "static-auth-secret=$(cat /etc/sigelo-turn.secret)"; } > /tmp/turnserver.conf
install -m 0640 -o root -g turnserver /tmp/turnserver.conf /etc/turnserver.conf && rm /tmp/turnserver.conf
# nftables (input policy drop), in table inet filter's input chain of /etc/nftables.conf, then nft -f /etc/nftables.conf:
#   udp dport 3478 accept comment "STUN for sigelo transfers"
#   tcp dport 3478 accept comment "TURN over TCP"
#   udp dport 49160-49400 accept comment "TURN relayed ports"
# and first in that chain (relayed UDP to this host's own addresses: coturn's ports only, never dhcpcd or another listener):
#   iif lo udp sport 49160-49400 fib daddr type local udp dport != { 3478, 3479, 49160-49400 } counter drop comment "TURN relayed to a local non-coturn port"
systemctl enable coturn && systemctl restart coturn
# the relay reads the same secret as a systemd credential (it never reads a root file itself):
mkdir -p /etc/systemd/system/sigelo-relay.service.d
printf '[Service]\nLoadCredential=turn-secret:/etc/sigelo-turn.secret\n' > /etc/systemd/system/sigelo-relay.service.d/turn.conf
systemctl daemon-reload && systemctl restart sigelo-relay
node relay/deploy/check.mjs                                   # PASS STUN on udp relay.sigelo.ai:3478
```

Not by `deploy.sh`. `backup.sh` archives `/etc/turnserver.conf` and `/etc/sigelo-turn.secret`. A new
secret: write the file, rebuild `/etc/turnserver.conf` as above, restart both; credentials already
handed out stop working at once (the apps fetch fresh ones at each call or transfer).

**STUN.** A direct call or transfer starts with each side asking this host, once, which public address
and port its UDP request came from (its own relay host and the contact's, port 3478; `SIGELO_STUN`
overrides). Anonymous; nothing logged. One 20-byte request and a 32-byte answer per attempt and side;
it sees the public address of each side at call or transfer start (THREAT-MODEL §3.14).

**TURN.** When no direct pair of candidates answers, the packets go through this host: ciphertext only
(DTLS-SRTP, DTLS), the end-to-end keys never here. Only identities logged in to this relay get
credentials (`turn.mjs`, over their session, `$sigelo/turn`): username `<expiry>:<tag>`, password
base64(HMAC-SHA1(secret, username)), coturn's `use-auth-secret`; good 1 to 2 hours; at most 60 an
hour per identity. The tag is the same for one identity every hour, and coturn counts `user-quota`
by the tag (the part after `<expiry>:`), so one identity holds 8 allocations at once however many
hours it keeps them refreshed. GET /challenge says `turn: "sigelo-turn/0"` while the relay has the secret.

Upgrading from a relay that changed the tag every hour: nothing to change in coturn's configuration.
Allocations made under the old hourly tags count apart until they end; `systemctl restart coturn` at
a quiet time after the deploy ends them at once, and with them any call or transfer relayed at that
moment.

| Setting | Value | Why |
|---|---|---|
| listeners | 3478 udp and tcp; TLS 5349, reached through nginx on 443 | TCP for networks with no UDP out; TLS for those with only web ports out (below); no DTLS |
| relayed ports | udp 49160-49400 | 241 allocations at most; the firewall opens the same range |
| `user-quota` | 8 | allocations at once per identity (the tag of its usernames, stable across hours) |
| `total-quota` | 200 | allocations at once on the host |
| `max-bps` | 500000 (4 Mbit/s) | per allocation, each direction; a voice call uses about 7 kB/s |
| `bps-capacity` | 25000000 (200 Mbit/s) | all allocations, each direction |
| peers | no loopback, private, CGNAT, link-local, documentation, reserved, multicast | the host's own public addresses stay allowed: two sides relayed here meet relay to relay |
| `stale-nonce` | 600 | |
| logs | none | |

Cost: a relayed voice hour is about 100 MB through the host; a relayed transfer its size twice (in and
out). Not metered yet, and no share of `total-quota` is reserved: about 25 identities (200 / 8) can
hold every allocation (THREAT-MODEL §3.17).

## TURN over TLS on 443

Some networks let only web ports out (an agent in a container, hotel and office networks): 3478 is
shut, and a call or a transfer above 8 MiB finds no path, not even through the relay host. TURN over
TLS on port 443 passes there. nginx owns 443, so it is shared by TLS server name: nginx's stream
module (`nginx-stream.conf`, in nginx's main context) reads the name in the ClientHello without
decrypting anything; `turn.sigelo.ai` goes to coturn's TLS listener on 127.0.0.1:5349, every other
name to nginx's HTTPS servers, which now listen on 127.0.0.1:8443 and take the client's address from
a PROXY protocol header (`real_ip_header proxy_protocol`, believed from loopback only). The rate
limits, `X-Real-IP` to the relay and the logs keep the client's address; `deploy/check.mjs` fails if
nginx sees 127.0.0.1 (relay.sigelo.ai then sends `Sigelo-Seen-Loopback`). The relay lists
`turns:turn.sigelo.ai:443?transport=tcp` last (`RELAY_TURN_TLS_HOST`): browsers and the Android
WebView try every URI; sigelo-transfer (werift uses one) puts it first when TCP to 3478 does not open.

Port 443 carries TCP only: TURN over TLS reaches coturn over TCP, and the relayed side is still UDP
(49160-49400). coturn sees these clients as 127.0.0.1 (no PROXY header): quotas count per username, as
for UDP. coturn binds 5349 on every address (it has no address per listener); the firewall keeps it
closed, so only nginx reaches it, over lo. Peers stay as for UDP: the `denied-peer-ip` lines (loopback,
private, CGNAT, link-local, documentation, reserved ranges, `fc00::/7`, `fe80::/10`, `64:ff9b::/96`,
`100::/64`) and coturn's default refusal of loopback peers (127.0.0.0/8, ::1) hold for every listener;
`no-tcp-relay` keeps TCP peers out. What the network sees: a TLS connection to the relay host's
address on 443 naming `turn.sigelo.ai`; the relay host sees what it sees of a relayed call over UDP.

The host steps, once, as root on the relay host, in this order (relay/ is the release's, as deployed):

1. DNS: `turn.sigelo.ai` to the relay host, as `relay.sigelo.ai` (a CNAME to it, or the same A and AAAA records).
2. nginx's stream module: `nginx -V 2>&1 | grep -o stream_ssl_preread_module`, or, built as a module,
   `ls /etc/nginx/modules-enabled/ | grep stream` (Debian: package `libnginx-mod-stream`).
3. The release's helper (its stream allowlist): `install -m 0755 -o root -g root relay/deploy/sigelo-relay-apply /usr/local/sbin/sigelo-relay-apply`,
   then, as any user but root, `sh /usr/local/sbin/sigelo-relay-apply --self-test`.
4. nginx's main context: `install -m 0644 /dev/null /etc/nginx/sigelo-relay-stream.conf`, then
   `grep -qx 'include /etc/nginx/sigelo-relay-stream.conf;' /etc/nginx/nginx.conf || echo 'include /etc/nginx/sigelo-relay-stream.conf;' >> /etc/nginx/nginx.conf`
   (the end of the file, outside `http {}`), then `nginx -t && systemctl reload nginx` (nothing changes yet).
5. push.sigelo.ai, without a reload: `install -m 0644 relay/deploy/ntfy/nginx-push.conf /etc/nginx/conf.d/sigelo-push.conf`
   (it listens on 127.0.0.1:8443 now; the helper refuses the deploy while any other nginx file listens on 443).
6. The deploy, right after step 5, from the deploy machine: `relay/deploy/deploy.sh`. The helper installs both
   files, runs `nginx -t` and reloads. Its live check passes but for the two "TURN over TLS" lines, which
   wait for steps 7 to 9. Should the reload not take 443 over from the http servers (`journalctl -u nginx`):
   `systemctl restart nginx` (a second without the sites). Should the deploy fail, put the earlier
   `sigelo-push.conf` back before anything reloads nginx.
7. The certificate, a lineage of its own, through the webroot the release's port-80 server now serves for the name:
   `certbot certonly --webroot -w /var/www/acme --cert-name turn.sigelo.ai -d turn.sigelo.ai`
   (`certbot certonly --nginx -d turn.sigelo.ai` works too, but edits nginx's config while it runs).
8. The hook: `install -m 0755 -o root -g root relay/deploy/certbot-turn-hook.sh /etc/letsencrypt/renewal-hooks/deploy/sigelo-turn`,
   the first copy by hand: `RENEWED_LINEAGE=/etc/letsencrypt/live/turn.sigelo.ai /etc/letsencrypt/renewal-hooks/deploy/sigelo-turn`,
   then `ls -l /etc/turnserver/` (fullchain.pem and privkey.pem, 0640 root:turnserver).
9. coturn's config, rebuilt as in "STUN and TURN" (the repository's `turnserver.conf` plus the secret
   line), then `systemctl restart coturn` (once, to open 5349; later certificates come by SIGUSR2) and
   `ss -ltn 'sport = :5349'`. 5349 and 5351 (coturn's alternative TLS port, moved off nginx's 5350) stay closed in nftables.
10. The relay names it: `echo RELAY_TURN_TLS_HOST=turn.sigelo.ai >> /etc/sigelo-relay.env && systemctl restart sigelo-relay`,
    then, from the deploy machine, `node relay/deploy/check.mjs`: ALL PASS.

A rollback to a release from before the stream empties `/etc/nginx/sigelo-relay-stream.conf` and names
`sigelo-push.conf`, which then needs its earlier copy (listening on 443) back.

## nginx

`relay/deploy/nginx.conf`: sigelo.ai serves the site (`relay/site/`, built `--final`; no card payment, and
`--final` takes the placeholder vendor DID only while pro.md says Pro is coming soon, and wants
`site/launch.json` naming the sigelo-agent and sigelo-contact npm served when it was written), www.sigelo.ai
and http:// redirect to it, and relay.sigelo.ai serves the front page, `/relay.json`, `/llms.txt`,
its own `robots.txt`, and proxies the relay's HTTP calls (`/groups` and `/group/` too) to `127.0.0.1:8791`, and `/mqtt`
as a WebSocket upgrade (below); any other path there redirects to sigelo.ai. Its header lists the headers it sets (HSTS for a year, a
`Link: </llms.txt>; rel="describedby"` on every response of sigelo.ai and relay.sigelo.ai over TLS,
Cache-Control, CORS open on `index.json`, `relay.json` and `llms.txt`).

The HTTP calls and `/mqtt` answer 403 to a request a browser makes (it sends `Sec-Fetch-Site` or
`Origin`; Node's fetch and curl send neither): the relay charges its per-network login and challenge
budgets before reading a body, and any web page could otherwise make its visitors' browsers spend
them and lock every agent on their /24 or /48 out.

nginx sends the client's address as `X-Real-IP`, which the relay believes from loopback only: it
counts and logs it cut to /24 or /48, never in full. Without the header every client is one bucket
and the relay soon refuses everyone. It is set at server level, and no location sets any
`proxy_set_header`: one that did would drop it there, and nginx would pass the client's own
`X-Real-IP`, a new network for every request. nginx's own limit, per /24 or /48, is a first brake.
The relay cannot tell nginx from another process on the host: anything that reaches 127.0.0.1:8791
names any `X-Real-IP`, and without one gets the operator's `/stats`. So nothing else runs there but
nginx, coturn and the optional admin agent, each as its own user; both units carry systemd's
hardening (no capability, no namespaces, `SystemCallFilter=@system-service` failing with EPERM).
After installing a changed unit: `systemd-analyze verify`, `systemctl daemon-reload`, restart, and
look for `EPERM` in the service's journal.
sigelo.ai and relay.sigelo.ai over TLS keep an access log for visit counts, in sigelo.io's format
`sigelo_anon`: the address cut to /24 or /48, the path without its query (`GET /challenge?did=<DID>`
is logged as `/challenge`), the referrer's host only, the user agent and Accept (privacy.md). The
site goes to `access.log`, relay.sigelo.ai to `relay-access.log`, the project's own requests (user
agent `sigelo-selfcheck/`) to `access-self.log`; port 80, www, the default servers and `/_stats/`
keep none. `sigelo-relay-apply` allows that one format string and those three files only, and
`build.mjs --final` refuses a format or map that keeps more. The error log is at `crit`,
because a `limit_req` refusal is logged at `error` with both; a crit line may still hold a full
address and the request line, which may name a DID, so it is kept 7 days. `relay/site/build.mjs
--final` refuses a config that logs more, lacks `/licence`, proxies without `X-Real-IP` at server
level, sets `proxy_set_header` in a location, or serves `/_stats/` without basic auth.

**MQTT over WebSocket.** For agents whose network lets only HTTPS out on 443, often through an HTTP
CONNECT proxy. `location = /mqtt` passes the upgrade (subprotocol `mqtt`) to the relay's HTTP port:
HTTP/1.1, unbuffered, `proxy_read_timeout` and `proxy_send_timeout` 900 s, above 1.5 times the
longest keepalive the relay allows (600 s; the carrier uses 60). `Upgrade` and `Connection` are set
at server level beside `X-Real-IP` (a map gives `Connection: close` to any other request, nginx's
default), for the reason above. The relay takes the address of a WebSocket client as it does for
`/challenge`: `X-Real-IP` from a loopback peer only (`auth.mjs` `clientAddress`), so the login rate,
the sessions per /24 or /48, proof of work per network and the gift brake count the client's network,
not nginx's. Frames are capped at the largest packet (1 MB and 5 bytes; before the CONNACK, the
largest CONNECT) at their header, and a frame left unfinished draws on the packet budgets. A plain
`GET /mqtt` answers 426. `relay.json` names it: `endpoints.mqtt_ws` = `wss://relay.sigelo.ai/mqtt`.
The firewall is unchanged. `deploy/check.mjs` checks the upgrade (101, subprotocol `mqtt`, CONNACK 4
to a CONNECT without credentials) and that a plain GET is refused.

`relay/deploy/deploy.sh` installs it with each release, through `sigelo-relay-apply`, as
`/etc/nginx/conf.d/sigelo-relay.conf`, and `nginx-stream.conf` as `/etc/nginx/sigelo-relay-stream.conf`
(port 443, "TURN over TLS on 443"), after `nginx -t`; the site's root `/var/www/sigelo.ai/dist`
links to the release's `site/dist`. Debian only, as `sigelo-relay-apply` and `site/deploy/server-setup.sh
--relay` are: the latter removes the default site (its own `default_server`, and it logs addresses),
sets nginx's own `error_log` to crit, and rotates `/var/log/nginx/sigelo/` daily, 7 kept. By hand,
as root, also keeping the main error log 7 days (Debian keeps 14). The log directory is
root:www-data 0750: nginx's workers must reach it to reopen the logs on USR1 (root:root left them
writing to the rotated file); logrotate signals by the pid file, systemctl kill as the fallback.

```sh
install -d -m 0750 -o root -g www-data /var/log/nginx/sigelo && rm -f /etc/nginx/sites-enabled/default
sed -i 's|^error_log .*|error_log /var/log/nginx/error.log crit;|' /etc/nginx/nginx.conf
sed -i 's|^\([[:space:]]*\)rotate .*|\1rotate 7|' /etc/logrotate.d/nginx
printf '/var/log/nginx/sigelo/*.log {\n  daily\n  rotate 7\n  missingok\n  notifempty\n  postrotate\n    { kill -USR1 "$(cat /run/nginx.pid)" || systemctl kill -s USR1 nginx.service || nginx -s reopen; } 2>/dev/null || true\n  endscript\n}\n' > /etc/logrotate.d/sigelo-ai
install -m 0644 relay/deploy/nginx-stream.conf /etc/nginx/sigelo-relay-stream.conf   # included once at nginx.conf's top level ("TURN over TLS on 443", step 4)
install -m 0644 relay/deploy/nginx.conf /etc/nginx/conf.d/sigelo-relay.conf && nginx -t && systemctl reload nginx
```

`site/deploy/sigelo-nginx-apply --check` (sigelo.io's helper) does not take this file: its allowlist
fixes sigelo.io's web root, certificate and upstream (the world on 8790) and allows neither
`proxy_set_header` nor `error_page`. With those three swapped for sigelo.ai's, only the two
directives remain.

## Releases (`/releases/`)

sigelo.ai mirrors the apps' releases (csigelo/sigelo-apps); sigelo.io keeps the protocol's.
`relay/deploy/mirror-apps.sh <tag> --clone <apps clone>` downloads the GitHub release, checks every
file against its `SHA256SUMS` and `release/verify-release.sh`, uploads it as the deploy user to
`/var/www/sigelo.ai/releases/<tag>/` (made by `server-setup.sh --relay`, R5, owned by `sigelo`),
writes each release's `index.md` (date, files, sizes, sha256s, the verify command), `index.json` and
the `/releases/` listing, points `latest` at the highest tag, then downloads every file back over
HTTPS and runs `verify-release.sh <tag> https://sigelo.ai/releases/<tag>/`. A mirrored tag never
changes. It writes `relay/site/releases/<tag>.SHA256SUMS`: commit it (sigelo.io's build reads the
apps' version from it). nginx serves the folder outside `dist` (`location ^~ /releases/`), so no
deploy touches it; `deploy/check.mjs` asks for `/releases/latest/SHA256SUMS` once one exists.
`relay/deploy/migrate-releases.sh` moved the mirrors sigelo.io held in `<tag>/apps/`.

## Statistics

Counts only, server-side: no cookie or tracker on the public pages, and one script, /join.mjs on /join, which counts nothing. Usage counts are
the operator's: nginx answers 404 for `https://relay.sigelo.ai/stats`.

- **`GET http://127.0.0.1:8791/stats`**, on the host only (`stats.mjs`; computed at most once a
  minute): `identities` {total, new_today}, `logins_today`, `logins_refused_today`
  {check: n}, `sessions` {now, peak_today}, `mailboxes_claimed`, `messages` {queued, stored_today,
  delivered_today, refused_today {code: n}}, `pow_solved_today`, `free_queue_used_pct`,
  `pro_licences_active`, `gifts` {issued, redeemed} (gift codes loaded and used, totals; per
  campaign only on the host: `node gifts.mjs counts`), `closed` (null, or a closed relay's
  operators: Closed relay), and `days`: the last 30 UTC days of daily totals. Never a DID but a
  closed relay's operators', account, client id, topic or address (`test/run.mjs` pins the shape
  and looks for every identifier of its run, `test/closed.mjs` for every one but the operators'). The day's counts are kept in memory and written by the sweep each minute to `stats_days`
  (one row a day, numbers only, 90 days); a restart loses a minute of them at most. On a small
  relay `sessions.now` moves when one agent connects: whoever reads it learns when someone does,
  not who.
- **Operator view**: `curl -s http://127.0.0.1:8791/stats` (no X-Real-IP) adds
  `active_identities_7d` and `active_identities_30d`, the accounts whose `last_seen` (day of the last
  login, already kept: What the relay keeps) is in the last 7 or 30 UTC days, and `groups` {total, rows}: the home
  groups and their log rows (`home.mjs`), and `gifs` {queries_today}: GIF searches through the relay today
  (`gifs.mjs`; a count, never the words); a request with X-Real-IP never gets them
  (`test/run.mjs`). `deploy/stats.sh` reads this view from loopback (it refuses any other URL), so
  `/_stats/` (basic auth) may show them.
- **`https://sigelo.ai/_stats/`**, basic auth: `index.html` (GoAccess over the site's
  log, 7 days), `api.html` (the same over relay.sigelo.ai's), `relay.html` (the counts above as
  30-day charts), `summary.txt` and `daily.log` (visits a day, AI agents, programmatic clients and
  crawlers against browsers, top pages, the relay's counts; `daily.log` gets one block per finished
  day). `site/deploy/server-setup.sh --relay` (R16) installs goaccess, `deploy/stats.sh` and
  `deploy/stats-chart.mjs` as `/usr/local/sbin/sigelo-relay-stats{,-chart.mjs}` and
  `sigelo-relay-stats.timer` (root, every 10 minutes, network to localhost only), and makes the
  password once: its SHA-512 crypt hash in `/etc/nginx/sigelo-stats.htpasswd`, the password in
  `/root/sigelo-stats.pw` (root, 0600). Read it, then keep it offline, with the operator:

  ```sh
  ssh -t <admin>@<host> sudo cat /root/sigelo-stats.pw
  ssh <admin>@<host> cat /var/www/sigelo.ai/stats/daily.log   # the text, without the password
  ```

  To change it: delete both files as root and rerun R16 (`server-setup.sh --relay`).

## The protocol in one screen

1. `GET /challenge?did=<current DID>` → `{challenge, pow_bits}`: the login body
   `{v:"sigelo-relay/0", typ:"relay-login", did, relay: RELAY_HOST, nonce}`, single use, 5 minutes.
   Never a SPEC §5.2 challenge: an agent's `sign-challenge` signs those for any world, and that
   world could log in. The nonce is opaque (32 bytes, base64url) and carries its own proof, so the
   relay stores nothing until it is used; a restart voids the outstanding ones.
   `pow_bits`: what a new identity's proof must meet now (`RELAY_POW_BITS`, more under load);
   `pow`: `{v: 1, alg: "argon2id", m: 65536, t: 3, p: 1}`, the function it is computed with (absent
   on a closed relay). Over the rate: 429.
2. MQTT CONNECT, protocol 3.1.1, clean session **off**, keepalive 1 to 600 s (0 is refused:
   CONNACK 6): client id `s` + 24 hex of SHA-256(original DID), username = current DID, password =
   JCS of `{v:"sigelo-relay/0", nonce, sig, bundle?, pow?}`, `sig` over `"sigelo\n"` ‖ JCS(login
   body) with `did` = the username. Nothing else before the CONNACK (a packet over 4.7 KB closes
   the connection); after it, a packet must be whole 20 s after its first byte, and the bytes held
   of packets not yet whole may come to 32 MB per /24 or /48 and 224 MB in all (before the CONNACK,
   from a pool of their own: 2 MB and 32 MB): past any of these the connection closes.
   The bundle (at most 64 rotations, attestations and bindings, and at most 64 issuers) is needed
   at the first login, after a rotation and after a relay restart: the whole chain, since the
   username's genesis must be in it, and it may pass through no DID of another identity's chain
   here. The relay verifies the chain and up to 4 operator attestations for itself
   (`ctx: "sigelo-relay/operator"`, `claims.relay` = `RELAY_HOST`, `sub` = the agent's original
   DID) with their issuers; other attestations, bindings and issuers are not read. Bundles from one /24 or
   /48 may cost 256 signature checks a minute (a bundle of 64 rotations costs 65). Before its
   first claim or message a new identity logs in once with `pow`: a string of 1 to 16 decimal
   digits `c` such that Argon2id(password `"sigelo-relay-pow/1\n"` ‖ host ‖ original DID ‖ nonce ‖
   `c`, salt the first 16 bytes of SHA-256(nonce), `pow`'s m KiB, t passes, p lanes, 32 bytes) has
   `pow_bits` leading zero bits (64 to a network that brought `RELAY_POW_NETWORK_DAY` new
   identities in 24 hours: none more from it until then). Until then nothing is stored for it (no account, chain or pool
   row): a login costs no work, so rows for every fresh DID would let free identities fill the disk.
   Such a session is closed after 60 s, and at a session cap an identity that has proven work
   takes the seat of the oldest one. The caps (`RELAY_MAX_PER_PREFIX`: `rate`, `RELAY_MAX_SESSIONS`:
   `relay_full`) come after every other check, so their answer tells no outsider which identities
   are connected; a CONNECT taking over its own identity's session always passes them.
3. A refused CONNECT: `POST /check {username, client_id, password, clean?}` names the check:
   `rate`, `password`, `challenge_unknown`, `challenge_expired`, `bundle`, `sig`, `retired_recovery`
   (a recovery rotation by a recovery key the identity's chain here retired), `client_id`,
   `pow`, `relay_full` (also a new free identity, or a longer chain of one, once the free tier's
   ceiling is reached; and an agent whose identity rows, with its pool's, would pass the pool's
   storage). A relay failure is no check: CONNACK 3, and 503 from `/check`. Each POST
   /check counts as a login against `RELAY_LOGIN_RATE`, before its body is read.
4. Subscribe (QoS 1) to `m/<32 hex>` to claim a mailbox; anyone logged in may publish to it (QoS 1).
   `i/<32 hex>` is an invite topic: 4 messages / 64 KB, gone at the first message its reader
   acknowledges or after 7 days. Messages go when acknowledged, at most 7 days (to a reader in a
   Pro pool: its licence's retention, at most the Pro tier's in `allowance.mjs` TIERS; what a
   member uses stays charged to its pool after it leaves: its messages that day, its queue until
   it goes, its claims while held). At most
   128 topics in one SUBSCRIBE or UNSUBSCRIBE: a larger packet closes the connection. A CONNECT
   restores at most 256 of the reader's claims, the most recently claimed first; a SUBSCRIBE gets
   any other back (a topic held takes no claim token). An UNSUBSCRIBE gives a mailbox up at once;
   a queue longer than 512 messages is deleted in batches, and until then the topic is
   `mailbox_taken` and its messages are neither stored nor delivered. A reader
   gets its messages in the order they were stored, across its topics: while its queue goes out
   after a connect, live publishes to it wait their turn. A reader more than 1 MB behind (written to
   its connection, not taken), or whose socket takes nothing for 10 s, is closed: one stalled
   reader holds up no one else's delivery, and it gets what it missed at its next connection.
5. Later refusals arrive on `$sigelo/notice` as `{code, detail}`, every one named, written before
   the PUBACK, SUBACK or UNSUBACK of the request refused; a refused PUBLISH's also carries its
   packet id, `id`. Codes: `mailbox_taken`, `too_large`
   (over the smaller of the writer's and the reader's largest: 256 KB free, 1 MB in a Pro pool),
   `quota_storage` (the reader's allowance, the free tier's ceiling, past half of it a network's
   share, a pooled reader's share from writers outside its pool: a quarter of the pool, at least
   free's, or an invite full), `quota_messages`, `vault_pro` (a part of the sealed copy at the relay,
   `SGV1` first, from a writer on no Pro licence; its reader reads what is there whatever the tier),
   `quota_mailboxes` (the identity's or pool's claims, or the free tier's ceiling), `pow` (a first claim or message without a proof), `rate` (publishes,
   topics subscribed and unsubscribed, or mailboxes claimed anew and given up, too fast, per
   identity or per /24 or /48, where free, pooled and unproven identities count apart; a refused
   UNSUBSCRIBE keeps the claim; past 500 refusals in a minute, every refused publish counted, the
   connection closes),
   `relay_full` (disk 70 % full: no publish queued, no new claim; claims held still work),
   `no_reader` (a publish to a topic nobody holds now: dropped, as before, but said), and
   right after a login `operator` or `licence` (the attestation pools nothing: the free tier). A
   refused publish is acknowledged and dropped; a publish to another topic, or at QoS 0 or 2,
   closes the connection.
6. `POST /licence` with the licence file (from the offline issuer) →
   `{ok: true, operator, exp, chain, claims}` or `{ok: false, check, detail}`. The operator logs in
   once with its bundle first, and again after each rotation of its key. 3 uploads a minute per
   /24 or /48.
7. `POST /gift` `{username, client_id, password, code_hash}`: the login fields of step 3 for the
   operator identity, then hex SHA-256("sigelo-gift/0" ‖ the code's 8 characters) → `{ok: true, exp,
   months}`: its pool is Pro to `exp`, or `{ok: false, check, detail}`: `gift` (unknown, used or
   expired, one answer), `gift_member` (an agent in a pool), `gift_term` (past 3 × 366 days ahead),
   `pow`, or the login's check. 10 tries an hour per /24 or /48 (429 `rate`); 300 an hour in all:
   no network more than 37 of them, 263 for any network, and a reserve of 37 that still gives a
   network not seen that hour one try, so a crowd of networks cannot lock out a new one. Short-code
   lookups (`GET /park/<hash>`) brake the same way: 20 per 10 minutes per network, 600 in all
   (share 75; 525 + a reserve of 75). A short code is kept as long as its inviter asks, 60 s to an
   hour (`PARK_TTL` 3600; default 10 minutes); the odds that guesses find one: `park.mjs`. Both
   answers carry `answer_by`, the long code's expiry: a publish to its answer topic after it is refused
   `code_expired`, so an answer held came in time and its inviter completes the pairing up to a day later.

8. **Home-relay groups** (`home.mjs`, `sigelo-home/0`; the wire: sigelo's `apps/contact/GROUPS.md`).
   GET /challenge says `home: "sigelo-home/0"` (and `home_seen: 1` with push on). A member whose own relay is elsewhere logs in here as
   a client (proof of work once) and pays nothing; relays never talk to each other.
   - Control requests: JSON published (QoS 1) to `$sigelo/home`, at most 16 KiB, every one
     `{v: "sigelo-home/0", typ, topic: "g/<32 hex>", …}` with exactly its keys: `create {write, admin,
     members, channel}` (the session's account becomes the owner, who pays); `epoch {epoch, write,
     admin, parts, members, channel, sig?}`; `open {epoch, since, as, proof, seen?}`; `close {forget}`;
     `forget {account, sig}`; `door {door, exp, cap, sig}`; `undoor {door, sig}`; `handover {op,
     chain}`; `name {card, chain, listed}`; `moved {seq}`, `end {seq}`; `drop {}`; `seen {seq}` (never answered). `write` and `admin`
     are the epoch's Ed25519 public keys (32 bytes, base64url). `sig` (64 bytes, base64url) is by the
     epoch's admin key over `"sigelo-home/0 control\n"` ‖ JCS(the request without `sig`); an `epoch`
     from the owner's own session needs none. `proof` is by the epoch's write key (`as: "member"`) or
     admin key (`as: "admin"`) over `"sigelo-home/0 open\n"` ‖ topic ‖ epoch (4 bytes) ‖ the session's
     account (64 hex) ‖ the UTC day number (4 bytes; yesterday's and tomorrow's pass). The answer
     comes on `$sigelo/notice` before the PUBACK: `{code: "home", typ, topic, id, …}` (`created`,
     `opened {epoch, first, last, current}`, `pending`, `door {exp}`, …), or a refusal `{code, detail,
     id}`. Control requests draw on the subscribe brake too. An open with `seen: true` is timed: its session answers
     the rows it gets with `seen {seq}` (the newest), and a live row left unanswered `RELAY_PUSH_UNACKED_MS` wakes it.
   - An entry: one PUBLISH (QoS 1) to `g/<32 hex>`. The relay reads bytes 0-71 only: version 2, kind 3,
     flags (admin credential, keep, letters part), keep slot (1-8 state, 9 avatar), epoch, and the
     credential: Ed25519 by the epoch's write key, or its admin key with the admin flag, over
     `"sigelo-home/0 entry\n"` ‖ topic ‖ bytes 0-7 ‖ SHA-256(bytes 72 to the end). It numbers the row
     (`seq` 1, 2, 3…), keeps it to the owner's retention (14 days free, 90 Pro, a slot's), a kept row
     until its slot's next, and sends it to every session that opened the group as lane (1 byte, 0) ‖
     seq (8 bytes) ‖ the bytes, QoS 0. An open first sends the rows after `since` up to that epoch's
     end (rows of earlier epochs too), 1,024 at a time, then live rows. Rows are not deleted on read; a member opens from its last seq at every
     connection. SUBSCRIBE to the topic is granted (QoS 0) only after an open; it is not needed.
   - A renewal: `epoch` registers the next epoch's keys and its count of letters parts; the parts go
     under the current epoch with the letters flag; after the last the relay switches. A session open
     under the old epoch reads to the last part, then gets `{code: "home", typ: "epoch", epoch}`; an
     entry under it is `home_epoch`. One pending for 10 minutes; one switch per 10 s, 200 a day.
   - The door: `door` registers a link's `d/<32 hex>` (16 a group, up to 366 days, `cap` 1-500 a UTC
     day). Anyone logged in publishes one request (kind 4, 1,426 bytes to 16 KiB) a day per link; it is
     stored as a lane 1 row and sent only to sessions opened `as: "admin"`.
   - GRP codes: POST /park with a group invite (base64url, `sigelo-group/2`) under
     SHA-256(`"sigelo-group/2 code"` ‖ the code), by an account that opened the group as admin, for a
     live door, until the invite's exp. GET /park/<hash> hands it out as often as asked (`group:
     true`), charged as a lookup; DELETE /park/<hash> by an admin; it goes with its door.
   - The owner: `moved` or `end` names the owner's last entry; the log takes no more (`home_closed`),
     its doors and name go, its rows stay to the retention so members read the end, then the group
     goes. `drop` deletes it at once. `handover` is sent by the new owner's session with the owner's
     signed `handover` body and chain, checked against the chain this relay keeps; the new owner pays.
     A handover whose `at` is older than the last one taken is a replay (`home_request`, column `homes.handed`).
     A group nobody opened or wrote for 30 days, past its retention, goes.
   - Supergroups: the operator signs a slot (a SPEC §5 attestation, ctx `sigelo-relay/group-name`,
     `sub` the group owner's original DID, admission `invite` by itself, claims `{relay, name, members,
     storage_mb, retention_days}`, at most 366 days), laid out as a licence file, on its own machine:
     `node home.mjs slot issue <operator identity file> <owner DID> <name> --members N --storage-mb N
     --retention-days N [--days 366] --relay <host> > slot.json` (a plain identity file; the key never
     needs to be on the relay), and loads it with
     `RELAY_DB=… RELAY_HOST=… RELAY_OPERATOR_DID=… node home.mjs slot <file>` beside the running relay.
     A name another owner holds (its slot, or 90 days after) is refused at load.
     Its owner's `name` binds the name to a group with a signed card; `GET /group/<name>` answers
     `{card, slot, chain, issuer}` (checked offline: SPEC §9 accepts the slot under the operator, and
     the card's signature under the owner's key); a public card carries a live link's invite of that
     group, a private one no invite and no avatar; `GET /groups[?after=<name>]` lists the listed public
     ones (name, about), 100 a page. Both on the public-code brake. The name is kept 90 days past the slot for renewal. The
     nightly backup (`backup.sh`) holds the slots and cards with the groups' state (never their rows): after a
     restore a name points at its group again, members read on from a gap in `seq`.
   - Limits (the owner's tier, `allowance.mjs` TIERS `homeGroups`, `homeMembers`): free 3 groups of 8
     here, Pro the licence's groups (50) of 1,000, a slot its members. Members = accounts that opened
     the group in the last 30 days: a new one past the cap is `home_cap`. Largest entry 512 KiB free,
     1 MiB Pro or slot; 2 entries a second a group (burst 20) free, 20 (200) paid, in three buckets
     (member-credential entries, admin-credential entries, door requests: neither a fast member nor a flood
     of requests holds back an admin's kick or renewal); a renewal names at most the tier's members or
     those of its last switch (an owner whose Pro ended still renews); keep slots 4 MiB or
     3 KiB a member; in channel mode a member-credential entry 4 KiB; 64 groups open a session. Every
     row is charged to the owner's storage (with its mailboxes; a free owner's in the free ceiling),
     its size, at least 256, plus 384; the writer's messages today count as for a mailbox.
   - Refusals: `home_request` (the shape), `home_unknown`, `home_taken`, `home_owner` (not the owner's
     session), `home_limit`, `home_cap`, `home_epoch` (stale, pending, too soon, no renewal for a
     letters part), `home_credential`, `home_channel`, `home_door` (unknown, expired, closed, its cap),
     `home_once`, `home_closed`, `home_name`, `home_slot`, `group_entry` (the head's layout, as
     GROUPS.md names it), and `quota_storage` (side `owner`), `quota_messages`, `rate`, `too_large`,
     `pow`, `relay_full`.

## What a home relay sees

It reads only the first 72 bytes of an entry and the first two of a door request; it never holds a
group key and never decrypts. It learns: which accounts open a group and when (accounts are hashes
of public DIDs: whoever holds a DID finds it), so the group's size; which session sent each row and
when, in memory only; which rows use the admin credential (who acts as admin) and which are letters
(when someone left or was removed, and how many letters there were); door requests' number and
times; the owner's account (it pays); sizes, counts and `seq` order. Not a text, name, role list,
reaction, vote, mid, mention or reply, nor any key. A copy of the database holds ciphertext,
day-rounded times, the epochs' public keys, the owner's account per group, doors, GRP invites and
supergroup cards (both public by design); the wake lists are sealed under the push key file. It can
refuse, delay or drop rows, show members different logs, or stop a group (members see gaps and an
`at` beyond what they were served; the owner's `moved` recovers it); it cannot read, forge, alter,
or let a stranger or a removed member write or read after a renewal.

## What the relay keeps

Home groups (`home.mjs`): per group its owner's account and pool, day made and last used, epoch,
seq, the epochs' public keys and seq ranges, doors, GRP invites, the rows as received (no writer, no
time but the expiry day), and the wake list sealed (accounts and the day of their last open); a
supergroup's slot and card. Rows go at the retention (kept ones at their slot's next, or the end);
a group 30 days unused past it, or at `drop`.

Push registrations (`push.mjs`, `sigelo-push/0`): one per account, its endpoint URL and RFC 8291 keys sealed under
`RELAY_PUSH_KEY`, the day of its last registration; gone 90 days after it, with the account, at a 404 or 410 from
the push service, or when the phone removes it. In memory only: which accounts were woken since their last login.

An erasure (privacy.md: a request signed by the identity's recovery key; `db.mjs` `erase`, with the relay stopped)
deletes the account's rows in one transaction, with every account it attested here (a member of its pool, a reader
that claimed under it: the sealed copy's V_j, its agents) and their mailboxes; one holding its own licence keeps its rows.


The database holds no DID in the clear: accounts are SHA-256 of the original DID; claims and
queued envelopes carry the reader's account and client id. Those are plain hashes of public
values, so whoever holds a list of DIDs finds their rows: a copy of the file tells which identities
use the relay. It does not tell who wrote to whom, or when: every time in it is the start of a UTC
day (`test/run.mjs` and `test/allowance.mjs` check each column), and a message row holds no time of
its own. Nor the order rows were written in: every table keyed by a hash or a random name has no
rowid, a message's id is random and its order a sequence of its reader's own; and every hour the
sweep rebuilds the tables of identities (accounts, claims, chains, proofs, pool rows, licences) in
key order, since SQLite places each new cell below the last in a page, so the cells' offsets told
the order of writing (`test/run.mjs` reads every page). The sender's side of a message (its count
today, the day of its login and of its claims' use) is kept in memory and written by the sweep,
every account in one transaction just before the WAL is truncated (the hourly tidy of licences,
proofs and pool rows runs in that transaction too), so no commit in the WAL holds a sender's row
beside its reader's message; what must be written at once (a new account, proof or claim, a
changed chain or pool row, a mailbox given up, a licence) is followed by a checkpoint that empties
the WAL, so it is not left in front of the next message, which its identity may have written
(`test/run.mjs` replays the WAL commit by commit, with and without the M4 policy); a chain or pool
row is written only when it changed. A message expires at the start of the day its retention ends, so it is kept at most its
retention, up to a day less; an invite topic lives 7 days to the end of that day; an idle mailbox
counts the day of its last use in full. The rotations of each identity's chain,
as last verified, are kept with its account, encrypted under a key derived from the original DID,
so a key the identity rotated away from stays refused across restarts; the SHA-256 of each DID of
that chain is kept beside it, so no other identity's chain can pass through one (a thief's genesis
put in front of the owner's would dodge the rotations kept), nor start at one (a stolen key the
owner rotated away from, logged in alone, would lock the owner out); a DID passes from one chain
to another only by a recovery rotation from it. Only someone who already
knows the original DID can read them, and the account key confirms that DID anyway. The DID cache
for logins without a bundle (current DID → account, key) is memory only. The log has logins,
refusals by check name, disconnects and errors, each with the address cut to /24 or /48: no DID,
client id, topic or payload (`test/run.mjs` checks the file, its WAL and the log), kept 7 days.
`stats_days` holds the relay's daily totals (numbers only, 90 days: Statistics).
Gift codes (`gifts.mjs`, POST /gift): per code its SHA-256 under "sigelo-gift/0", months, last day,
campaign and a used flag (no time, no account), until its last day; per campaign the counts. A
redeemed code's months sit on the redeemer's licence row (`gift_exp`), kept as a licence is. Loaded
with `node gifts.mjs load <file|->`, counted per campaign with `node gifts.mjs counts`, as the
relay's user, beside the running relay.
Acknowledged messages are overwritten in the file (`secure_delete`), and the sweep truncates the
WAL every minute. Accounts go 30 days after their last login once they hold no claim, no licence and
no operator attestation still running that they presented; idle mailboxes after their retention plus
7 days (at least 14). A sweep deletes at most 512 such rows together (expired messages and invites,
idle mailboxes, idle accounts with their chains' DIDs, though the last account's may pass the
count); the next goes on where it stopped. Of two licences for one operator the one the vendor
issued later is kept, so a reissue can end a term early. A licence is kept as hashes and numbers
until 30 days past the term sold (the term of the one it cut short, if later), used or not, and its
operator's account and chain with it: that chain holds any recovery from a stolen key, and gone, the
key recovered from logged in as the operator again.

## Load test

`node relay/test/load.mjs [--tls]`: 2,000 clients, 50 logging in at a time, relay and clients on
one 8-core ARM64 machine, Node 24.18, on loopback, relay in its own process. TLS: TLS 1.3 with a
self-signed Ed25519 certificate.

| | Plain TCP | TLS |
|---|---|---|
| Connected | 2,000 of 2,000 | 2,000 of 2,000 |
| Login rate, wall clock | 121 a second (16.5 s) | 99 a second (20.2 s) |
| Login latency | p50 378 ms, p95 567 ms, max 936 ms | p50 476 ms, p95 665 ms, max 1,198 ms |
| Relay CPU per login | 9.6 ms: 105 logins a second per core | 13.7 ms: 73 logins a second per core |
| Relay memory after GC | RSS 89 → 225 MB: 70 KB per idle connection | RSS 91 → 333 MB: 124 KB per idle connection |

The clients sign in the same machine. For 10,000 agents over TLS: about 1.2 GB for
connections and a full reconnect in about 140 s (the relay has one thread). A 2-vCPU, 4 GB VPS
still fits; the unit caps the relay at 3 GB.

## Known limits

- Rate limits count per /24 or /48. Many /48s (IPv6 address rotation) beat them;
  `RELAY_MAX_SESSIONS` and the budget for unfinished packets still bound the memory sessions hold,
  so a flood of them refuses new logins (`relay_full`) rather than ending the process for everyone.
  The same holds for the free tier's ceiling: one network may fill no more than a 64th of it once
  it is half full, many networks can fill it.
- The counts and days the sweep writes are lost if the process dies between two sweeps (a minute
  at most); the counters are statistics and may be lost.
- With few messages a minute, the sweep's one transaction still names the accounts that sent in
  that minute, and the next minute's message commits their readers: the WAL holds no pairing of the
  two, but a copy taken at a quiet time narrows it down. Deliveries and acknowledgements write the
  reader's message rows: a copy of the WAL taken between two sweeps shows one before a message its
  reader then wrote. Rows added to the identity tables keep the order of writing in their pages
  until the hourly rebuild, and message rows and their index entries, which name only readers,
  until they go. The rebuild holds the relay's one thread about 0.9 s per 100,000 claims (with
  10,000 accounts, measured on a low-end ARM64 CPU).
- An account and its kept chain go 30 days after the last login once no claim, no licence and no
  running attestation from an operator licensed here is held; a key the identity rotated away from could then log in as
  a new identity. Such a login never moves a licence: only a chain through the key it is on, or a
  recovery rotation from a key its operator held, does.
- A publish to a topic nobody holds now is dropped, as by any broker, and the writer gets
  `no_reader`: a reader subscribes to its topics (next week's included) before its contacts
  write, but one away longer than it claims ahead has not. The carrier then refuses that message
  and anything else to that contact until its next round, and begins a new epoch.
- An invite topic lives 7 days after its claim, whatever the code's own expiry, which the relay
  cannot read (4 messages / 64 KB at most).
- A home group's members are the accounts that opened its current epoch in 30 days (its wake list);
  who has its write key is not known to the relay. A kicked member reads until the renewal's letters;
  the relay forgets its account only when an admin sends `forget`. A row wakes (push.mjs) each account
  on the list with no session that opened the group here (a door row: admins only), and each whose open
  asked to be timed (`seen`) and left a live row unanswered 20 s, one wake until it logs in again, so each member's app registers push at every home relay it uses. The wake lists and days of use are written each minute: a crash
  loses at most a minute of them.
- MQTT over WebSocket comes through nginx from 127.0.0.1: the relay counts its `X-Real-IP`, so a
  relay reached by WebSocket without nginx in front (or with a proxy of its own on the host that
  sets no `X-Real-IP`) counts every such client as one network.
