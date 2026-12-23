#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# relay/deploy/certbot-turn-hook.sh — certbot's deploy hook for coturn's certificate (TURN over TLS on
# 443, README.md "TURN over TLS on 443"). Installed as root on the relay host as
# /etc/letsencrypt/renewal-hooks/deploy/sigelo-turn (root:root 0755); certbot runs every hook there
# after each issuance or renewal of any lineage, with RENEWED_LINEAGE naming it.
#
# For /etc/letsencrypt/live/turn.sigelo.ai only (a lineage for that name alone: a key taken from
# coturn, which parses untrusted packets, is valid for no other name): copies its fullchain.pem and
# privkey.pem to /etc/turnserver/ (0640 root:turnserver; coturn runs as turnserver and cannot read
# /etc/letsencrypt), then tells a running coturn to re-read them (SIGUSR2: new handshakes get the new
# certificate, connections and allocations stay; no restart, so no relayed call is cut).
#
#   RENEWED_LINEAGE=/etc/letsencrypt/live/turn.sigelo.ai sh certbot-turn-hook.sh   the first time, by hand
#   sh certbot-turn-hook.sh --self-test                                               no root: against a scratch tree
#
# TH_ROOT (tests only) prefixes every path; TH_SYSTEMCTL replaces systemctl.
set -eu
NAME=turn.sigelo.ai
R=${TH_ROOT:-}
SYSTEMCTL=${TH_SYSTEMCTL:-systemctl}

copy() {
  L=${RENEWED_LINEAGE:-}
  case $L in
    */live/$NAME) ;;
    *) exit 0 ;;
  esac
  [ -f "$L/fullchain.pem" ] && [ -f "$L/privkey.pem" ] || { echo "certbot-turn-hook: $L lacks fullchain.pem or privkey.pem" >&2; exit 1; }
  install -d -m 0750 -o root -g turnserver "$R/etc/turnserver"
  # Each file written beside its place and renamed over it: coturn never reads half a key.
  for f in fullchain.pem privkey.pem; do
    install -m 0640 -o root -g turnserver "$L/$f" "$R/etc/turnserver/.$f.new"
    mv -f "$R/etc/turnserver/.$f.new" "$R/etc/turnserver/$f"
  done
  if $SYSTEMCTL is-active --quiet coturn.service; then
    $SYSTEMCTL kill --kill-whom=main -s USR2 coturn.service
  fi
}

if [ "${1:-}" = --self-test ]; then
  [ "$(id -u)" != 0 ] || { echo "certbot-turn-hook: --self-test runs without root" >&2; exit 2; }
  t=$(mktemp -d "${TMPDIR:-/tmp}/certbot-turn-hook.XXXXXX"); trap 'rm -rf "$t"' EXIT
  mkdir -p "$t/bin" "$t/root/etc/letsencrypt/live/$NAME" "$t/root/etc/letsencrypt/live/sigelo.ai"
  echo chain > "$t/root/etc/letsencrypt/live/$NAME/fullchain.pem"; echo key > "$t/root/etc/letsencrypt/live/$NAME/privkey.pem"
  echo other > "$t/root/etc/letsencrypt/live/sigelo.ai/fullchain.pem"; echo other > "$t/root/etc/letsencrypt/live/sigelo.ai/privkey.pem"
  # install as the test user: owner and group options logged, not applied
  printf '#!/bin/sh\necho "install $*" >> "%s/log"\nm=; while [ $# -gt 2 ]; do case $1 in -m) m=$2; shift 2 ;; -o|-g) shift 2 ;; -d) d=1; shift ;; *) break ;; esac; done\nif [ "${d:-}" = 1 ]; then mkdir -p "$1"; [ -z "$m" ] || chmod "$m" "$1"; else cp "$1" "$2"; [ -z "$m" ] || chmod "$m" "$2"; fi\n' "$t" > "$t/bin/install"
  printf '#!/bin/sh\necho "systemctl $*" >> "%s/log"\ncase "$*" in "is-active"*) exit "${ACTIVE:-0}" ;; esac\n' "$t" > "$t/bin/systemctl"
  chmod 0755 "$t/bin/install" "$t/bin/systemctl"
  n=0 bad=0
  ok() { n=$((n + 1)); if [ "$1" = 0 ]; then echo "ok   $2"; else bad=$((bad + 1)); echo "FAIL $2"; fi; }
  run() { : > "$t/log"; PATH="$t/bin:$PATH" TH_ROOT="$t/root" TH_SYSTEMCTL="$t/bin/systemctl" RENEWED_LINEAGE="$1" ACTIVE="${2:-0}" sh "$0"; }
  run "$t/root/etc/letsencrypt/live/sigelo.ai"
  [ ! -e "$t/root/etc/turnserver" ] && [ ! -s "$t/log" ]; ok $? "another lineage (sigelo.ai): nothing copied, coturn not signalled"
  run ""
  [ ! -e "$t/root/etc/turnserver" ]; ok $? "no RENEWED_LINEAGE: nothing"
  run "$t/root/etc/letsencrypt/live/$NAME"
  [ "$(cat "$t/root/etc/turnserver/fullchain.pem")" = chain ] && [ "$(cat "$t/root/etc/turnserver/privkey.pem")" = key ]; ok $? "$NAME: fullchain.pem and privkey.pem copied to /etc/turnserver/"
  grep -q -- "-d -m 0750 -o root -g turnserver $t/root/etc/turnserver" "$t/log" && [ "$(grep -c -- "-m 0640 -o root -g turnserver" "$t/log")" = 2 ]; ok $? "the directory 0750 and both files 0640, root:turnserver"
  [ -z "$(find "$t/root/etc/turnserver" -name '.*.new')" ]; ok $? "no half-written file left"
  grep -q "systemctl kill --kill-whom=main -s USR2 coturn.service" "$t/log" && ! grep -q "restart" "$t/log"; ok $? "coturn signalled USR2 (re-reads the certificate), never restarted"
  run "$t/root/etc/letsencrypt/live/$NAME" 3
  ! grep -q "kill" "$t/log"; ok $? "coturn not running: copied, nothing signalled"
  rm "$t/root/etc/letsencrypt/live/$NAME/privkey.pem"
  if run "$t/root/etc/letsencrypt/live/$NAME" 2>/dev/null; then ok 1 "a lineage without its key: refused"; else ok 0 "a lineage without its key: refused"; fi
  [ "$bad" = 0 ] && echo "ALL PASS ($n)" || { echo "$bad FAILED of $n"; exit 1; }
  exit 0
fi

copy
