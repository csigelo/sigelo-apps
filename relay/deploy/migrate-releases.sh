#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# relay/deploy/migrate-releases.sh — moves the apps' release mirrors from sigelo.io to sigelo.ai, once.
#
#   relay/deploy/migrate-releases.sh --io ALIAS --clone DIR [--target ALIAS] [--origin URL] [--dry-run]
#
# Before, site/deploy/mirror-release.sh --apps kept each apps release in sigelo.io's releases/<tag>/apps/.
# sigelo.ai is the apps' site now (relay/deploy/mirror-apps.sh). For every <tag>/apps/ on the sigelo.io
# host (--io: its ssh alias or user@host, the one mirror-release.sh uploads with; /var/www/sigelo.io/releases),
# this script
#   1. copies it here (tar over ssh), leaves out its old index.md, and checks every file against its
#      SHA256SUMS;
#   2. runs relay/deploy/mirror-apps.sh <tag> --from <that copy> --clone DIR --target ALIAS (default
#      sigelo-relay-deploy): the same checks as a release from GitHub (release.json, the APK, CI's
#      proofs, release/verify-release.sh in the apps clone DIR), relay/site/releases/<tag>.SHA256SUMS
#      compared with this tree's, the upload to /var/www/sigelo.ai/releases/<tag>/, the indexes,
#      `latest`, and every file downloaded back from https://sigelo.ai/releases/<tag>/ (--origin; size,
#      sha256, verify-release.sh against the URL). Run it after the relay deploy that serves /releases/:
#      before, this check fails and nothing is removed (a rerun then finds the tags "unchanged");
#   3. only when every tag passed: removes <tag>/apps/ on sigelo.io, and <tag>/ itself where it held
#      nothing else (an apps release alone), never the tag `latest` points at;
#   4. rewrites sigelo.io's releases/index.json and listing without them
#      (site/deploy/mirror-release.sh --reindex).
# Idempotent: a tag already on sigelo.ai is "unchanged" there; once sigelo.io holds no apps/ left,
# steps 1-3 find nothing and step 4 writes the same bytes. --dry-run copies and checks (1, 2 as a dry
# run), reads sigelo.io's index, and changes nothing on either host. Needs what mirror-apps.sh needs.
set -eu

IO_ROOT=${SIGELO_WEBROOT:-/var/www/sigelo.io}/releases
SSH=${SIGELO_SSH:-ssh}
die() { printf 'migrate-releases.sh: %s\n' "$*" >&2; exit 1; }
step() { printf '\n==> %s\n' "$*"; }
usage() { sed -n '5p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }

io=""; target=sigelo-relay-deploy; clone=""; dry=0; origin=https://sigelo.ai
while [ $# -gt 0 ]; do
  case $1 in
    --io) [ $# -ge 2 ] || usage; io=$2; shift 2 ;;
    --target) [ $# -ge 2 ] || usage; target=$2; shift 2 ;;
    --clone) [ $# -ge 2 ] || usage; clone=$(cd "$2" && pwd) || die "--clone: no directory $2"; shift 2 ;;
    --origin) [ $# -ge 2 ] || usage; origin=${2%/}; shift 2 ;;
    --dry-run) dry=1; shift ;;
    -h|--help) usage ;;
    *) die "unknown argument: $1" ;;
  esac
done
[ -n "$io" ] || die "--io ALIAS: the sigelo.io host (ssh alias or user@host)"
[ -n "$clone" ] || die "--clone DIR: a clone of the apps repository (csigelo/sigelo-apps) holding the tags, npm ci done"
for t in "$io" "$target"; do printf '%s' "$t" | grep -Eq '^([A-Za-z0-9._-]+@)?[A-Za-z0-9][A-Za-z0-9.:-]*$' || die "not an ssh alias or user@host: $t"; done
root=$(cd "$(dirname "$0")/../.." && pwd)
for f in relay/deploy/mirror-apps.sh site/deploy/mirror-release.sh; do [ -f "$root/$f" ] || die "no $f in $root: run this from the tree that holds both sites"; done
for c in node tar sha256sum "${SSH%% *}"; do command -v "$c" >/dev/null 2>&1 || die "$c is required"; done
tmp=$(mktemp -d "${TMPDIR:-/tmp}/sigelo-migrate.XXXXXX")
trap 'rm -rf "$tmp"' EXIT INT TERM
dryflag=; [ "$dry" = 0 ] || dryflag=--dry-run

step "the apps' mirrors on $io:$IO_ROOT"
tags=$($SSH "$io" "cd $IO_ROOT && for d in v*/apps; do if [ -d \"\$d\" ]; then echo \"\${d%/apps}\"; fi; done; true")
for t in $tags; do printf '%s' "$t" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$' || die "$io: not a tag: $t"; done
latest=$($SSH "$io" "readlink $IO_ROOT/latest || true")
echo "found: ${tags:-none}; sigelo.io latest -> ${latest:-none}"

moved=
for t in $tags; do
  step "$t: copy from $io, check, mirror on sigelo.ai"
  mkdir "$tmp/$t"
  $SSH "$io" "tar -C $IO_ROOT/$t/apps -cf - ." | tar -x -C "$tmp/$t"
  rm -f "$tmp/$t/index.md"
  (cd "$tmp/$t" && sha256sum -c SHA256SUMS >/dev/null) || die "$t: the copy from $io fails its SHA256SUMS: nothing removed"
  echo "$t: $(ls "$tmp/$t" | wc -l) files from $io, SHA256SUMS OK"
  sh "$root/relay/deploy/mirror-apps.sh" "$t" --from "$tmp/$t" --clone "$clone" --target "$target" --origin "$origin" $dryflag || die "$t: mirror-apps.sh failed: nothing removed from $io"
  moved="$moved $t"
done

step "remove the apps' mirrors from $io"
if [ -z "$moved" ]; then echo "none left"
elif [ "$dry" = 1 ]; then echo "(dry run) would remove:$(for t in $moved; do printf ' %s/apps' "$t"; done) (and each <tag>/ left empty)"
else
  $SSH "$io" "set -e; cd $IO_ROOT; for t in $moved; do
    rm -rf \"\$t/apps\"
    if [ -f \"\$t/SHA256SUMS\" ]; then echo \"\$t/apps removed (the protocol's \$t stays)\"
    elif [ \"\$t\" = \"$latest\" ]; then echo \"\$t: latest points here, kept\"
    else rm -rf \"\$t\"; echo \"\$t removed (an apps release alone)\"; fi
  done"
fi

step "sigelo.io's release index without the apps"
sh "$root/site/deploy/mirror-release.sh" --reindex "$io" $dryflag

step "done"
echo "moved to https://sigelo.ai/releases/:${moved:- nothing (none left on $io)}"
[ "$dry" = 0 ] || echo "(dry run: nothing changed on $io or $target)"
