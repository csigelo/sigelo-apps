#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# deploy/test-deploy.sh — deploy/deploy.sh against a host played by a stub (SIGELO_SSH), on a copy
# of this relay's files committed as relay/ in a scratch repository laid out as the apps
# repository (origin csigelo/sigelo-apps, each commit on origin/main). npm and every node script are
# stubbed (the suites deploy.sh runs are tested on their own; `npm ci` writes one stand-in
# dependency); `node -e` runs for real. Checks:
#   - a package-lock.json entry without its sha512 integrity: refused, the entry named, nothing sent;
#   - a HEAD not on origin/main, or a clone whose origin is not the apps repository: refused,
#     nothing sent;
#   - the stage holds relay/'s files at its top (server.mjs, deploy/), nothing else of the repository;
#   - the host reports another code sha256 than the one staged: rolled back, then refused;
#   - the host reports the staged code sha256 and another deps sha256 (node_modules changed in the
#     stage after the upload): rolled back, then refused;
#   - the rollback fails too: refused, saying the release is still live;
#   - the host reports both staged sha256s: deployed, no rollback, and the host was asked to
#     install nothing (the dependencies go up with the stage);
#   - npm test runs in the archived HEAD, where an untracked file of the clone is not;
#   - sigelo-relay-apply takes its lock before a rollback or an install.
#   sh deploy/test-deploy.sh   → ALL PASS (n)
set -eu
here=$(cd "$(dirname "$0")/.." && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/sigelo-test-deploy.XXXXXX")
trap 'rm -rf "$work"' EXIT
n=0; failed=0
ok() { n=$((n + 1)); if [ "$1" = 0 ]; then echo "ok $2"; else failed=$((failed + 1)); echo "FAIL $2"; fi; }

# The release: this relay's files (not node_modules, site/dist or .git), its build output stood in
# for, as relay/ of a repository laid out as the apps repository (another top-level file beside it).
apps=$work/apps; repo=$apps/relay; mkdir -p "$repo"
echo 'not the relay' > "$apps/apps-only.txt"
(cd "$here" && find . \( -path ./node_modules -o -path ./site/dist -o -path ./.git \) -prune -o -type f -print) | while IFS= read -r f; do
  mkdir -p "$repo/$(dirname "$f")"; cp "$here/$f" "$repo/$f"
done
mkdir -p "$repo/node_modules" "$repo/site/dist"
echo '<h1>stand-in</h1>' > "$repo/site/dist/index.html"
printf 'node_modules/\ndist/\n' > "$apps/.gitignore"
lock() {  # a lockfile whose one package carries the integrity $1 ("" = none)
  printf '{"name":"sigelo-relay","lockfileVersion":3,"packages":{"":{"name":"sigelo-relay"},"node_modules/x":{"version":"1.0.0","resolved":"https://registry.npmjs.org/x/-/x-1.0.0.tgz"%s}}}\n' \
    "${1:+,\"integrity\":\"$1\"}" > "$repo/package-lock.json"
  git -C "$repo" -c user.name=test -c user.email=test@example.invalid add -A
  git -C "$repo" -c user.name=test -c user.email=test@example.invalid commit -qm "lockfile" --allow-empty
  git -C "$apps" update-ref refs/remotes/origin/main HEAD   # pushed
}
git -C "$apps" init -q
git -C "$apps" remote add origin git@github.com:csigelo/sigelo-apps.git

# The stubs: npm and node scripts succeed; the host answers as HOSTHASH, HOSTDEPS and ROLLBACK_RC
# say and logs each command it is sent.
bin=$work/bin; mkdir "$bin"
real=$(command -v node)
# site/build.mjs writes its stand-in page beside itself; npm test logs where it ran and whether an untracked file was there.
printf '#!/bin/sh\ncase "$1" in -e) exec "%s" "$@" ;; */site/build.mjs) mkdir -p "${1%%/build.mjs}/dist" && echo stand-in > "${1%%/build.mjs}/dist/index.html" ;; esac\nexit 0\n' "$real" > "$bin/node"
printf '#!/bin/sh\ncase "$1" in ci) mkdir -p node_modules/x && echo "stand-in" > node_modules/x/index.js ;; test) echo "npm test in $(pwd)$( [ -f untracked.mjs ] && echo " with untracked.mjs")" >> "$LOG.npm" ;; esac\nexit 0\n' > "$bin/npm"
cat > "$bin/host" <<'HOST'
#!/bin/sh
shift
echo "$*" >> "$LOG"
case "$*" in
  "command -v rsync"*) exit 1 ;;
  *"tar -xf -"*) tar -tf - > "$LOG.staged" ;;
  *--rollback*) echo "[sigelo-relay-apply] rolled back: code sha256 0000 deps sha256 0000"; exit "${ROLLBACK_RC:-0}" ;;
  *sigelo-relay-apply*) echo "[sigelo-relay-apply] installed: code sha256 $HOSTHASH deps sha256 $HOSTDEPS" ;;
esac
exit 0
HOST
chmod 0755 "$bin/node" "$bin/npm" "$bin/host"
# deploy HOSTHASH ROLLBACK_RC [HOSTDEPS] → the run's output in $work/out, its exit status in $rc,
# the host's log in $work/log
deploy() {
  : > "$work/log"
  rc=0
  LOG=$work/log HOSTHASH=$1 ROLLBACK_RC=$2 HOSTDEPS=${3:-0000} SIGELO_SSH=$bin/host PATH="$bin:$PATH" sh "$repo/deploy/deploy.sh" --target test-host > "$work/out" 2>&1 || rc=$?
}
has() { grep -qF -- "$2" "$1"; }
# From here a failing test is counted, not the end of the run.
set +e

lock ""
deploy 0000 0
has "$work/out" "node_modules/x has no resolved https://registry.npmjs.org/… with a sha512 integrity"; named=$?
[ "$rc" != 0 ] && [ "$named" = 0 ] && [ ! -s "$work/log" ]; ok $? "an entry without its integrity: refused, the entry named, nothing sent to the host"

lock "sha512-$(printf '%086d' 0 | tr 0 A)=="
deploy 0000 0
staged=$(sed -n 's/^+ code sha256 //p' "$work/out")
stagedDeps=$(sed -n 's/^+ deps sha256 //p' "$work/out")
has "$work/log" "sigelo-relay-apply --rollback"; back=$?
has "$work/out" "rolled back to the previous release"; said=$?
[ "$rc" != 0 ] && [ -n "$staged" ] && [ "$back" = 0 ] && [ "$said" = 0 ]; ok $? "the host reports another code sha256: the release is rolled back, then deploy.sh fails"

deploy "$staged" 0 0000
has "$work/log" "sigelo-relay-apply --rollback"; back=$?
has "$work/out" "rolled back to the previous release"; said=$?
[ "$rc" != 0 ] && [ -n "$stagedDeps" ] && [ "$back" = 0 ] && [ "$said" = 0 ]; ok $? "the host reports the staged code sha256 and another deps sha256: the release is rolled back, then deploy.sh fails"

deploy 0000 1
has "$work/out" "rolling back failed"; said=$?
[ "$rc" != 0 ] && [ "$said" = 0 ]; ok $? "the rollback fails too: deploy.sh fails, saying the release is still live"

deploy "$staged" 0 "$stagedDeps"
grep -qx './server.mjs' "$work/log.staged" && grep -qx './deploy/deploy.sh' "$work/log.staged" && ! grep -q 'apps-only.txt$\|^\./relay/' "$work/log.staged"; ok $? "the stage holds relay/'s files at its top and nothing else of the repository"
has "$work/out" "HEAD $(git -C "$apps" rev-parse HEAD) (csigelo/sigelo-apps, relay/)"; ok $? "the recorded commit is the apps repository's HEAD"
has "$work/log" "--rollback"; back=$?
has "$work/out" "deploy.sh: deployed"; done=$?
has "$work/log" "npm"; fetched=$?
[ "$rc" = 0 ] && [ "$back" != 0 ] && [ "$done" = 0 ] && [ "$fetched" != 0 ]; ok $? "the host reports both staged sha256s: deployed, nothing rolled back, and the host was asked to install nothing"

git -C "$repo" -c user.name=test -c user.email=test@example.invalid commit -qm "not pushed" --allow-empty
deploy "$staged" 0 "$stagedDeps"
has "$work/out" "is not on origin/main"; said=$?
[ "$rc" != 0 ] && [ "$said" = 0 ] && [ ! -s "$work/log" ]; ok $? "a HEAD not on origin/main: refused, nothing sent to the host"
git -C "$apps" update-ref refs/remotes/origin/main HEAD
git -C "$apps" remote set-url origin git@example.invalid:someone/private.git
deploy "$staged" 0 "$stagedDeps"
has "$work/out" "deploy from a clone of the apps repository"; said=$?
[ "$rc" != 0 ] && [ "$said" = 0 ] && [ ! -s "$work/log" ]; ok $? "a clone whose origin is not the apps repository (the private tree): refused, nothing sent to the host"

# The suites run on HEAD as archived (what is uploaded), not on the working tree: an untracked file is never tested.
git -C "$apps" remote set-url origin git@github.com:csigelo/sigelo-apps.git
echo 'export const x = 1;' > "$repo/untracked.mjs"
: > "$work/log.npm"
deploy "$staged" 0 "$stagedDeps"
grep -q '^npm test in .*/tested$' "$work/log.npm"; ran=$?
[ "$rc" = 0 ] && [ "$ran" = 0 ] && ! grep -q 'untracked' "$work/log.npm" && ! grep -q 'untracked' "$work/log.staged"; ok $? "npm test runs in the archived HEAD, where an untracked file of the clone is not ($(cat "$work/log.npm"))"
rm -f "$repo/untracked.mjs"
# The helper takes its lock before an install or a rollback (two at once went back two releases, or to none).
awk '/^flock -n 9 /{f=NR} /^if \[ "\$action" = rollback \]/{r=NR} /^rm -rf "\$DST\/app.new"/{a=NR} END{exit !(f && f < r && f < a)}' "$here/deploy/sigelo-relay-apply"; ok $? "sigelo-relay-apply holds apply.lock (flock -n) before a rollback or an install"

if [ "$failed" = 0 ]; then echo "ALL PASS ($n)"; else echo "$failed FAILED of $n"; exit 1; fi
