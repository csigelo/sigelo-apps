#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# The debug APK started on a running emulator (android.yml's emulator job; adb on the PATH): installed, its
# MainActivity launched, then logcat read until the page says how its start went (MainActivity forwards the
# page's "sigelo: …" console lines, tag sigelo). Passes on "sigelo: ready <version>" at apps/agent/package.json's
# version within the wait; fails on "sigelo: fatal", an uncaught error of the page, the app's crash, or no line.
#
#   sh apps/web/smoke/emulator.sh <debug.apk> [seconds, default 90]
set -eu
apk=$1
wait=${2:-90}
here=$(dirname "$0")
want=$(node -p 'require(process.argv[1]).version' "$(cd "$here/../../agent" && pwd)/package.json")
pkg=io.sigelo.app
log=${RUNNER_TEMP:-/tmp}/sigelo-logcat.txt

adb wait-for-device
adb install -r -g "$apk"
adb logcat -c
start=$(date +%s)
adb shell am start -W -n "$pkg/.MainActivity"
while :; do
  adb logcat -d -v brief sigelo:I chromium:I AndroidRuntime:E '*:S' > "$log" 2>&1 || true
  if grep -q 'sigelo: fatal' "$log"; then
    echo "::error title=emulator smoke::the page started on its fatal path: $(grep -m1 -o 'sigelo: fatal.*' "$log")"; cat "$log"; exit 1
  fi
  if grep -Eq "Uncaught|Can't open this page" "$log"; then
    echo "::error title=emulator smoke::the page threw at its start: $(grep -m1 -E "Uncaught|Can't open this page" "$log" | cut -c1-300)"; cat "$log"; exit 1
  fi
  if grep -q "FATAL EXCEPTION" "$log"; then
    echo '::error title=emulator smoke::the app crashed'; cat "$log"; exit 1
  fi
  got=$(grep -o 'sigelo: ready [0-9][0-9.]*' "$log" | head -n 1 | cut -d' ' -f3)
  if [ -n "$got" ]; then
    [ "$got" = "$want" ] || { echo "::error title=emulator smoke::ready at $got, the package is $want"; cat "$log"; exit 1; }
    echo "emulator smoke: sigelo: ready $got after $(( $(date +%s) - start )) s"
    # a little longer: an error just after the first screen fails too
    sleep 3
    adb logcat -d -v brief sigelo:I chromium:I AndroidRuntime:E '*:S' > "$log" 2>&1 || true
    if grep -Eq 'sigelo: fatal|Uncaught|FATAL EXCEPTION' "$log"; then echo '::error title=emulator smoke::an error just after the start'; cat "$log"; exit 1; fi
    exit 0
  fi
  if [ $(( $(date +%s) - start )) -ge "$wait" ]; then
    echo "::error title=emulator smoke::no 'sigelo: ready' in logcat within $wait s"
    cat "$log"; adb logcat -d | tail -n 200; exit 1
  fi
  sleep 2
done
