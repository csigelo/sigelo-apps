#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# The web smoke on CI (apps.yml web-smoke, release-apps.yml web-smoke), from the repository's root: the page's
# sources installed as android.yml installs them, the page built (copy.mjs, then checked), then smoke.mjs in the
# runner's Chrome. Never --allow-skip: no Chrome is a failure here.
#
#   sh apps/web/smoke/ci.sh [chrome path; default: google-chrome on the PATH]
set -eu
chrome=${1:-$(command -v google-chrome || command -v google-chrome-stable || command -v chromium || true)}
[ -n "$chrome" ] || { echo '::error title=web smoke::no Chrome on this runner'; exit 1; }
[ ! -d ts ] || (cd ts && npm ci --ignore-scripts --no-audit --no-fund && npx tsc)   # a tree that also holds the protocol links it
(cd apps/contact && npm ci --ignore-scripts --no-audit --no-fund)
node apps/web/copy.mjs
node apps/web/copy.mjs --check
# The runner's user namespaces are restricted (Ubuntu 24.04's AppArmor): Chrome's sandbox off; the page is this commit's, offline.
# Into a file, its status kept (a pipe into tee would carry tee's status: POSIX sh has no pipefail), then shown.
out="${RUNNER_TEMP:-/tmp}/web-smoke-out"
rc=0; node apps/web/smoke/smoke.mjs --chrome "$chrome" --no-sandbox >"$out" 2>&1 || rc=$?
cat "$out"
if [ "$rc" -ne 0 ] || ! tail -n 1 "$out" | grep -q '^ALL PASS smoke'; then
  grep '^FAIL ' "$out" | head -n 10 | cut -c1-900 | sed 's/%/%25/g; s/^/::error title=web smoke::/' || true
  [ "$rc" -ne 0 ] || echo '::error title=web smoke::no ALL PASS line'
  exit 1
fi
