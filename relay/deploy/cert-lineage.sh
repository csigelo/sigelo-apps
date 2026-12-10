#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# relay/deploy/cert-lineage.sh — the broker's own certificate lineage (README "Certificate"), as root
# on the relay host. Idempotent: a second run changes nothing.
#
#   sh cert-lineage.sh --check      report only, change nothing; exit 0 when all is as below, else 1
#   sh cert-lineage.sh              set it up, then the same report
#   sh cert-lineage.sh --self-test  no root: this script against a fake certbot in a scratch tree
#
# What should hold, and what the run does where it does not:
#   1. the lineage /etc/letsencrypt/live/relay.sigelo.ai exists and names relay.sigelo.ai alone, not
#      a --test-cert one, valid 30 more days: else `certbot certonly --webroot` issues (or renews) it,
#      through the webroot nginx already serves on port 80, so certbot never edits a config;
#   2. no other lineage carries a hook that writes the broker's copy: certbot keeps a --deploy-hook
#      given at issuance in that lineage's renewal/<name>.conf (renew_hook), and one in sigelo.ai's
#      copies sigelo.ai's key, valid for the pay pages too, to the broker at each renewal of it. Such
#      a line is removed (the .conf saved beside this run's backup), and such a hook file moved there;
#   3. renewal-hooks/deploy/sigelo-relay is the hook site/deploy/server-setup.sh writes (it copies
#      relay.sigelo.ai's lineage, and no other, then reloads the broker and nginx);
#   4. /etc/sigelo-relay.env points the broker at its copy: RELAY_TLS_CERT and RELAY_TLS_KEY in
#      /etc/sigelo-relay/tls (sigelo-relay cannot read /etc/letsencrypt);
#   5. the copy is the lineage's files: else the hook runs (install, then reload: new handshakes get
#      the new certificate, connections stay);
#   6. the broker on 127.0.0.1:8883 serves a certificate naming relay.sigelo.ai alone (deploy/check.mjs's check).
#
# CL_ROOT (tests only) prefixes every path; CL_ACME is the webroot (default /var/www/acme).
set -eu
R=${CL_ROOT:-}
NAME=relay.sigelo.ai
LE=$R/etc/letsencrypt
LIVE=$LE/live/$NAME
HOOK=$LE/renewal-hooks/deploy/sigelo-relay
ENVF=$R/etc/sigelo-relay.env
TLS=$R/etc/sigelo-relay/tls
ACME=${CL_ACME:-$R/var/www/acme}
here=$(cd "$(dirname "$0")" && pwd)

die() { echo "cert-lineage: $*" >&2; exit 2; }
mode=fix
case ${1:-} in
  --check) mode=check ;;
  --self-test) mode=selftest ;;
  '') ;;
  -h | --help) sed -n '3,26p' "$0"; exit 0 ;;
  *) die "unknown argument $1 (--check, --self-test)" ;;
esac

# The deploy hook, as site/deploy/server-setup.sh relay_hook writes it (--self-test compares the two).
hook_text() {
  cat <<'HOOK'
#!/bin/sh
# written by site/deploy/server-setup.sh --relay; certbot runs it after each renewal of any lineage
# (and server-setup.sh whenever the broker's copy is missing or stale). nginx serves sigelo.ai, www
# and relay.sigelo.ai from /etc/letsencrypt/live/sigelo.ai, and reloads after either lineage. The
# broker terminates TLS itself and runs as sigelo-relay, which cannot read /etc/letsencrypt: it
# gets a copy of /etc/letsencrypt/live/relay.sigelo.ai, a lineage for relay.sigelo.ai alone, and of
# no other, so a key taken from the broker is valid for no other name (sigelo.ai's pay pages). It
# re-reads the copy on SIGHUP (connections stay).
set -eu
L=${RENEWED_LINEAGE:-}
case $L in
  */live/relay.sigelo.ai)
    install -d -m 0755 -o root -g root /etc/sigelo-relay
    install -d -m 0700 -o sigelo-relay -g sigelo-relay /etc/sigelo-relay/tls
    install -m 0600 -o sigelo-relay -g sigelo-relay "$L/fullchain.pem" "$L/privkey.pem" /etc/sigelo-relay/tls/
    systemctl try-reload-or-restart sigelo-relay.service ;;
esac
systemctl try-reload-or-restart nginx.service
HOOK
}

# ---------------------------------------------------------------- --self-test
if [ $mode = selftest ]; then
  [ "$(id -u)" != 0 ] || die "--self-test runs without root"
  t=$(mktemp -d "${TMPDIR:-/tmp}/cert-lineage.XXXXXX")
  trap 'rm -rf "$t"' EXIT
  n=0 bad=0
  ok() { n=$((n + 1)); if [ "$1" = 0 ]; then echo "ok   $2"; else bad=$((bad + 1)); echo "FAIL $2"; fi; }
  # The fake host: certbot keeps lineages as directories with a domains file; install, systemctl and
  # openssl are logged stand-ins (openssl s_client prints what the fake broker serves: the SAN of the copy).
  mkdir -p "$t/bin" "$t/root/etc/letsencrypt/renewal" "$t/root/etc/letsencrypt/renewal-hooks/deploy" "$t/root/var/www/acme" "$t/root/etc/sigelo-relay"
  cat > "$t/bin/certbot" <<'FAKE'
#!/bin/sh
# fake certbot: certificates --cert-name N | certonly … --cert-name N -d D… | renew --cert-name N [--dry-run]
echo "certbot $*" >> "$CL_LOG"
LE=$CL_ROOT/etc/letsencrypt; verb=$1; shift; name=; doms=; dry=0; test=0
while [ $# -gt 0 ]; do case $1 in --cert-name) name=$2; shift ;; -d) doms="$doms $2"; shift ;; --dry-run) dry=1 ;; --test-cert) test=1 ;; esac; shift; done
case $verb in
  certificates) [ -f "$LE/live/$name/domains" ] || exit 0
    echo "  Certificate Name: $name"; echo "    Domains: $(cat "$LE/live/$name/domains")"
    echo "    Expiry Date: 2099-01-01 00:00:00+00:00 (VALID: $(cat "$LE/live/$name/days") days)"
    [ ! -f "$LE/live/$name/test" ] || echo "    (TEST_CERT)" ;;
  certonly) [ "$FAKE_FAIL" != certonly ] || exit 1
    mkdir -p "$LE/live/$name"; echo $doms > "$LE/live/$name/domains"; echo 90 > "$LE/live/$name/days"; rm -f "$LE/live/$name/test"
    gen=$(($(cat "$LE/live/$name/gen" 2>/dev/null || echo 0) + 1)); echo $gen > "$LE/live/$name/gen"
    echo "SAN $(echo $doms | sed 's/^/DNS:/; s/ /, DNS:/g') gen $gen" > "$LE/live/$name/fullchain.pem"; echo "key $name $gen" > "$LE/live/$name/privkey.pem"
    printf 'cert = %s\nauthenticator = webroot\n' "$LE/live/$name/cert.pem" > "$LE/renewal/$name.conf" ;;
  delete) rm -rf "$LE/live/$name" "$LE/renewal/$name.conf" ;;
  renew) [ $dry = 1 ] || { [ "$(cat "$LE/live/$name/days")" -ge 30 ] || { echo 90 > "$LE/live/$name/days"; }; } ;;
esac
FAKE
  printf '#!/bin/sh\necho "install $*" >> "$CL_LOG"\nwhile [ $# -gt 0 ]; do case $1 in -d) shift; while [ $# -gt 0 ]; do case $1 in -*) shift 2 ;; *) mkdir -p "$CL_ROOT$1"; shift ;; esac; done; exit 0 ;; -m|-o|-g) shift 2 ;; *) break ;; esac; done\nn=$#; i=0; dest=; for a; do i=$((i+1)); [ $i = $n ] && dest=$a; done\nmkdir -p "$CL_ROOT$dest"; i=0; for a; do i=$((i+1)); [ $i = $n ] || cp "$a" "$CL_ROOT$dest/"; done\n' > "$t/bin/install"
  printf '#!/bin/sh\necho "systemctl $*" >> "$CL_LOG"\n' > "$t/bin/systemctl"
  cat > "$t/bin/openssl" <<'FAKE'
#!/bin/sh
echo "openssl $*" >> "$CL_LOG"
case $1 in
  s_client) cat "$CL_ROOT/etc/sigelo-relay/tls/fullchain.pem" 2>/dev/null ;;
  x509) sed -n 's/^SAN \(.*\) gen .*/\1/p' | awk '{ print "X509v3 Subject Alternative Name: "; print "    " $0 }' ;;
esac
FAKE
  chmod 0755 "$t/bin/"*
  # run ARGS → rc (set -e: a refusal is a result here, not the end of the test)
  run() { if CL_WAIT=0 CL_ROOT=$t/root CL_LOG=$t/log FAKE_FAIL=${FAKE_FAIL:-} PATH="$t/bin:$PATH" sh "$here/cert-lineage.sh" "$@" > "$t/out" 2>&1; then rc=0; else rc=$?; fi; }
  LE=$t/root/etc/letsencrypt
  # The host as found: sigelo.ai's lineage (three names) with a stored renew_hook copying it to the
  # broker, an old copy of it in the broker's directory, no relay.sigelo.ai lineage, an env pointing elsewhere.
  mkdir -p "$LE/live/sigelo.ai" "$t/root/etc/sigelo-relay/tls"
  echo "sigelo.ai www.sigelo.ai relay.sigelo.ai" > "$LE/live/sigelo.ai/domains"; echo 89 > "$LE/live/sigelo.ai/days"
  echo "SAN DNS:relay.sigelo.ai, DNS:sigelo.ai, DNS:www.sigelo.ai gen 1" > "$LE/live/sigelo.ai/fullchain.pem"; echo "key sigelo.ai 1" > "$LE/live/sigelo.ai/privkey.pem"
  cp "$LE/live/sigelo.ai/fullchain.pem" "$LE/live/sigelo.ai/privkey.pem" "$t/root/etc/sigelo-relay/tls/"
  printf '%s\n' 'cert = /etc/letsencrypt/live/sigelo.ai/cert.pem' \
    'renew_hook = install -d -o sigelo-relay -m 0700 /etc/sigelo-relay/tls && install -o sigelo-relay -m 0600 "$RENEWED_LINEAGE/fullchain.pem" "$RENEWED_LINEAGE/privkey.pem" /etc/sigelo-relay/tls/ && (systemctl reload sigelo-relay 2>/dev/null || true); nginx -s reload' \
    'authenticator = nginx' > "$LE/renewal/sigelo.ai.conf"
  printf 'RELAY_HOST=relay.sigelo.ai\nRELAY_TLS_CERT=/etc/letsencrypt/live/sigelo.ai/fullchain.pem\nRELAY_TLS_KEY=/etc/sigelo-relay/tls/privkey.pem\nRELAY_HOME=on\n' > "$t/root/etc/sigelo-relay.env"
  printf '#!/bin/sh\ncp "$RENEWED_LINEAGE/privkey.pem" /etc/sigelo-relay/tls/\n' > "$LE/renewal-hooks/deploy/old-copy"
  : > "$t/log"; run --check; c1=$rc; cp "$t/out" "$t/check1"
  ok $([ $c1 = 1 ] && grep -q 'FAIL lineage' "$t/check1" && grep -q 'FAIL stray hook: .*sigelo.ai.conf' "$t/check1" && grep -q 'FAIL stray hook: .*old-copy' "$t/check1" \
    && grep -q 'FAIL env' "$t/check1" && grep -q 'FAIL served' "$t/check1" && ! grep -q '^certbot certonly\|^install\|^systemctl' "$t/log" && echo 0 || echo 1) \
    "--check on the host as found: exit 1, names the missing lineage, both stray hooks, the env and the served SAN; issues, installs and reloads nothing"
  ok $(grep -q 'renew_hook' "$LE/renewal/sigelo.ai.conf" && [ -f "$LE/renewal-hooks/deploy/old-copy" ] && echo 0 || echo 1) "--check changed no file"
  : > "$t/log"; run; f1=$rc; cp "$t/out" "$t/fix1"
  ok $([ $f1 = 0 ] && grep -q "^certbot certonly --webroot -w $t/root/var/www/acme .*--cert-name relay.sigelo.ai -d relay.sigelo.ai\$" "$t/log" && echo 0 || echo 1) \
    "the run issues relay.sigelo.ai alone, by webroot, under --cert-name relay.sigelo.ai (exit $f1)"
  ok $(! grep -q 'renew_hook' "$LE/renewal/sigelo.ai.conf" && grep -q '^authenticator = nginx' "$LE/renewal/sigelo.ai.conf" && [ ! -f "$LE/renewal-hooks/deploy/old-copy" ] \
    && ls "$t/root/var/backups/"cert-lineage-*/sigelo.ai.conf "$t/root/var/backups/"cert-lineage-*/old-copy >/dev/null 2>&1 && echo 0 || echo 1) \
    "the stored renew_hook removed from sigelo.ai.conf (the rest kept), the stray hook file moved; both saved in /var/backups/cert-lineage-*"
  ok $(hook_text | cmp -s - "$LE/renewal-hooks/deploy/sigelo-relay" && [ -x "$LE/renewal-hooks/deploy/sigelo-relay" ] && echo 0 || echo 1) "the deploy hook is server-setup.sh's, executable"
  ok $(grep -qx 'RELAY_TLS_CERT=/etc/sigelo-relay/tls/fullchain.pem' "$t/root/etc/sigelo-relay.env" && grep -qx 'RELAY_TLS_KEY=/etc/sigelo-relay/tls/privkey.pem' "$t/root/etc/sigelo-relay.env" \
    && grep -qx 'RELAY_HOME=on' "$t/root/etc/sigelo-relay.env" && [ "$(grep -c RELAY_TLS_ "$t/root/etc/sigelo-relay.env")" = 2 ] && echo 0 || echo 1) "the env points at the broker's copy; other lines kept"
  ok $(cmp -s "$LE/live/relay.sigelo.ai/fullchain.pem" "$t/root/etc/sigelo-relay/tls/fullchain.pem" && cmp -s "$LE/live/relay.sigelo.ai/privkey.pem" "$t/root/etc/sigelo-relay/tls/privkey.pem" \
    && grep -q '^systemctl restart sigelo-relay.service' "$t/log" && grep -q 'ok   served' "$t/fix1" && echo 0 || echo 1) \
    "the copy is relay.sigelo.ai's lineage, the broker restarted (its env changed), and serves relay.sigelo.ai alone"
  : > "$t/log"; run; f2=$rc
  ok $([ $f2 = 0 ] && ! grep -q '^certbot certonly\|^install\|^systemctl' "$t/log" && grep -q '^certbot renew --cert-name relay.sigelo.ai --dry-run' "$t/log" && echo 0 || echo 1) \
    "a second run changes nothing (no issuance, install or reload; the renewal dry run only) and exits 0"
  run --check; ok $rc "--check after it: exit 0"
  # A lineage that also names another name, a staging one, one about to expire.
  echo "relay.sigelo.ai sigelo.ai" > "$LE/live/relay.sigelo.ai/domains"
  : > "$t/log"; run; ok $([ $rc = 0 ] && grep -q '^certbot certonly .*--cert-name relay.sigelo.ai -d relay.sigelo.ai$' "$t/log" && echo 0 || echo 1) "a relay.sigelo.ai lineage that names more is issued again for relay.sigelo.ai alone"
  touch "$LE/live/relay.sigelo.ai/test"
  : > "$t/log"; run; ok $([ $rc = 0 ] && grep -q '^certbot delete --cert-name relay.sigelo.ai' "$t/log" && grep -q '^certbot certonly .*--cert-name relay.sigelo.ai' "$t/log" && [ ! -f "$LE/live/relay.sigelo.ai/test" ] && echo 0 || echo 1) "a --test-cert lineage is deleted and issued again, a real one"
  echo 12 > "$LE/live/relay.sigelo.ai/days"
  : > "$t/log"; run; ok $([ $rc = 0 ] && grep -q '^certbot renew --cert-name relay.sigelo.ai$' "$t/log" && echo 0 || echo 1) "12 days left: certbot renew --cert-name relay.sigelo.ai (the deploy hook copies it)"
  # certbot failing: the run says so and fails; nothing half-done to the env or the copy.
  rm -rf "$LE/live/relay.sigelo.ai"; cp "$t/root/etc/sigelo-relay.env" "$t/env.before"
  : > "$t/log"; FAKE_FAIL=certonly run; f3=$rc
  ok $([ $f3 = 1 ] && grep -q 'FAIL lineage' "$t/out" && cmp -s "$t/env.before" "$t/root/etc/sigelo-relay.env" && ! grep -q '^install' "$t/log" && echo 0 || echo 1) "certbot refusing: exit 1, said, no copy made"
  # The hook here is server-setup.sh's, byte for byte.
  ss=$here/../../site/deploy/server-setup.sh
  if [ -f "$ss" ]; then
    sed -n '/^relay_hook() {$/,/^}$/p' "$ss" | sed '1,2d;$d' | sed '$d' > "$t/ss-hook"
    ok $(hook_text | cmp -s - "$t/ss-hook" && echo 0 || echo 1) "the deploy hook is site/deploy/server-setup.sh relay_hook's, byte for byte"
  else echo "SKIP the hook against site/deploy/server-setup.sh: not beside this relay"; fi
  [ $bad = 0 ] && { echo "cert-lineage.sh --self-test: ALL PASS ($n)"; exit 0; }
  echo "cert-lineage.sh --self-test: $bad FAILED of $n"; exit 1
fi

# ---------------------------------------------------------------- the host
[ -n "$R" ] || [ "$(id -u)" = 0 ] || die "run as root on the relay host (--check too: the lineage and the broker's copy are root's)"
command -v certbot >/dev/null 2>&1 || die "no certbot here"
problems=0
say() { echo "$*"; }
okl() { say "ok   $*"; }
bad() { say "FAIL $*"; problems=$((problems + 1)); }
backup=$R/var/backups/cert-lineage-$(date -u +%Y%m%dT%H%M%SZ)
save() { mkdir -p "$backup"; cp -p "$1" "$backup/"; }

# 1. the lineage
lineage_state() {  # → "ok" | "missing" | "names <domains>" | "staging" | "expiring <days>"
  info=$(certbot certificates --cert-name "$NAME" 2>/dev/null || true)
  doms=$(printf '%s\n' "$info" | sed -n 's/^ *Domains: //p' | head -1)
  days=$(printf '%s\n' "$info" | sed -n 's/.*(VALID: \([0-9]*\) day.*/\1/p' | head -1)
  if [ -z "$doms" ] || [ ! -f "$LIVE/fullchain.pem" ]; then echo missing
  elif [ "$doms" != "$NAME" ]; then echo "names $doms"
  elif printf '%s' "$info" | grep -q TEST_CERT; then echo staging
  elif [ -z "$days" ] || [ "$days" -lt 30 ]; then echo "expiring ${days:-0}"
  else echo ok; fi
}
st=$(lineage_state)
if [ "$st" != ok ] && [ $mode = fix ]; then
  case $st in
    "expiring "*) certbot renew --cert-name "$NAME" || true ;;
    staging) certbot delete --cert-name "$NAME" --non-interactive || true ;;
  esac
  case $st in
    "expiring "*) ;;
    *) [ -d "$ACME" ] || die "no webroot $ACME (nginx serves /.well-known/acme-challenge/ from it: README \"Certificate\")"
       certbot certonly --webroot -w "$ACME" --non-interactive --agree-tos --register-unsafely-without-email --cert-name "$NAME" -d "$NAME" || true ;;
  esac
  st=$(lineage_state)
fi
[ "$st" = ok ] && okl "lineage $LIVE names $NAME alone" || bad "lineage $NAME: $st (sh cert-lineage.sh issues it by webroot; DNS for $NAME must point here, port 80 open)"

# 2. stray hooks: anything else that writes the broker's copy
for f in "$LE"/renewal/*.conf; do
  [ -f "$f" ] && [ "$f" != "$LE/renewal/$NAME.conf" ] || continue
  if grep -q '^ *\(renew_hook\|deploy_hook\|post_hook\|pre_hook\) *=.*sigelo-relay' "$f"; then
    if [ $mode = fix ]; then
      save "$f"; tmp=$f.cert-lineage.$$
      grep -v '^ *\(renew_hook\|deploy_hook\|post_hook\|pre_hook\) *=.*sigelo-relay' "$f" > "$tmp" || true
      cat "$tmp" > "$f"; rm -f "$tmp"   # the same file, its owner and mode kept
      okl "stray hook removed from $f (saved in $backup): the deploy hook alone copies, and only $NAME's lineage"
    else bad "stray hook: $f stores a hook that writes the broker's copy (each renewal of that lineage gives the broker its key)"; fi
  fi
done
for f in "$LE"/renewal-hooks/deploy/* "$LE"/renewal-hooks/post/* "$LE"/renewal-hooks/pre/*; do
  [ -f "$f" ] && [ "$f" != "$HOOK" ] || continue
  if grep -q 'sigelo-relay' "$f"; then
    if [ $mode = fix ]; then save "$f"; rm -f "$f"; okl "stray hook $f moved to $backup"
    else bad "stray hook: $f writes or reloads the broker beside the deploy hook"; fi
  fi
done

# 3. the deploy hook
if [ -x "$HOOK" ] && hook_text | cmp -s - "$HOOK"; then okl "deploy hook $HOOK"
elif [ $mode = fix ]; then
  [ ! -f "$HOOK" ] || save "$HOOK"
  mkdir -p "$(dirname "$HOOK")"; hook_text > "$HOOK.cert-lineage.$$"; chmod 0755 "$HOOK.cert-lineage.$$"; mv "$HOOK.cert-lineage.$$" "$HOOK"
  okl "deploy hook $HOOK written (copies $NAME's lineage, and no other, to the broker; reloads it and nginx)"
else bad "deploy hook $HOOK: missing or not site/deploy/server-setup.sh's"; fi

# 4. the broker's env
env_ok() { [ -f "$ENVF" ] && grep -qx "RELAY_TLS_CERT=/etc/sigelo-relay/tls/fullchain.pem" "$ENVF" && grep -qx "RELAY_TLS_KEY=/etc/sigelo-relay/tls/privkey.pem" "$ENVF" \
  && [ "$(grep -c '^RELAY_TLS_\(CERT\|KEY\)=' "$ENVF")" = 2 ]; }
restart=0
if env_ok; then okl "env $ENVF: the broker reads /etc/sigelo-relay/tls"
elif [ $mode = fix ]; then
  [ ! -f "$ENVF" ] || save "$ENVF"
  { [ ! -f "$ENVF" ] || grep -v '^RELAY_TLS_\(CERT\|KEY\)=' "$ENVF"; printf 'RELAY_TLS_CERT=/etc/sigelo-relay/tls/fullchain.pem\nRELAY_TLS_KEY=/etc/sigelo-relay/tls/privkey.pem\n'; } > "$ENVF.cert-lineage.$$"
  chmod 0644 "$ENVF.cert-lineage.$$"; mv "$ENVF.cert-lineage.$$" "$ENVF"; restart=1
  okl "env $ENVF: RELAY_TLS_CERT and RELAY_TLS_KEY now /etc/sigelo-relay/tls (saved in $backup)"
else bad "env $ENVF: RELAY_TLS_CERT and RELAY_TLS_KEY are not /etc/sigelo-relay/tls/fullchain.pem and privkey.pem"; fi

# 5. the broker's copy
copy_ok() { [ -f "$LIVE/fullchain.pem" ] && cmp -s "$LIVE/fullchain.pem" "$TLS/fullchain.pem" && cmp -s "$LIVE/privkey.pem" "$TLS/privkey.pem"; }
if [ "$st" != ok ]; then bad "copy: no $NAME lineage to copy (the broker keeps what it has)"
elif copy_ok; then okl "copy $TLS is $LIVE's"
elif [ $mode = fix ]; then
  RENEWED_LINEAGE=$LIVE sh "$HOOK"
  copy_ok && okl "copy $TLS is now $LIVE's (the hook ran: the broker reloaded)" || bad "copy: the hook ran and $TLS is still not $LIVE's"
else bad "copy $TLS is not $LIVE's (another lineage's key, or stale)"; fi
# An env changed: the broker reads it at start only (SIGHUP re-reads the files it names, not the env).
if [ $restart = 1 ]; then systemctl restart sigelo-relay.service; sleep "${CL_WAIT:-2}"; fi
[ $mode = check ] || certbot renew --cert-name "$NAME" --dry-run >/dev/null 2>&1 || bad "certbot renew --cert-name $NAME --dry-run failed: renewals would too (run it to see why)"

# 6. what the broker serves
if command -v openssl >/dev/null 2>&1; then
  san=$(echo | openssl s_client -connect 127.0.0.1:8883 -servername "$NAME" 2>/dev/null | openssl x509 -noout -ext subjectAltName 2>/dev/null | sed -n 's/^ *\(DNS:.*\)/\1/p' | head -1)
  [ "$san" = "DNS:$NAME" ] && okl "served on 127.0.0.1:8883: $san" || bad "served on 127.0.0.1:8883: ${san:-no certificate} (want DNS:$NAME alone)"
else say "SKIP served: no openssl here (deploy/check.mjs checks it from outside)"; fi

if [ $problems = 0 ]; then say "cert-lineage: the broker holds a lineage of its own ($NAME)"; exit 0; fi
[ $mode = check ] && say "cert-lineage: $problems to fix: sh $0 (as root)" || say "cert-lineage: $problems left (above)"
exit 1
