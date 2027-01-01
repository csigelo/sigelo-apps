#!/bin/sh
# SPDX-License-Identifier: MIT
# release/apk-sign.sh: sign the unsigned APK on the offline signing machine (apk-ceremony.md "Each release").
#
#   sh apk-sign.sh <version> <commit12> <sha256 of the unsigned APK>
#
# Finds a working java (PATH, JAVA_HOME, ~/jre, ~/jdk*, /usr/lib/jvm/*), apksigner (PATH, then under $HOME, then /opt
# and /usr) and the keystore apk-release.p12 (under $HOME). Refuses an unsigned APK whose sha256 is not the one given.
# Signs (v2 and v3, v1 off, the alignment kept), verifies, prints the certificate's SHA-256 and the signed file's
# sha256, then qvm-copy of the signed file where qvm-copy exists (Qubes). No java: say so and stop; on Qubes the lasting
# fix is the JRE in the qube's template (openjdk-17-jre-headless), then a restart of the qube.
set -eu
V=${1:?usage: apk-sign.sh <version> <commit12> <sha256 of the unsigned APK>}
C=${2:?the tag commit, 12 hex digits}
WANT=${3:?sha256 of the unsigned APK}
IN="sigelo-$C-release-unsigned.apk"; OUT="sigelo-$V.apk"
if [ ! -f "$IN" ]; then IN=$(find "$HOME" -name "sigelo-$C-release-unsigned.apk" -type f 2>/dev/null | head -1); fi
if [ -z "$IN" ] || [ ! -f "$IN" ]; then echo "no sigelo-$C-release-unsigned.apk here or under $HOME" >&2; exit 1; fi
GOT=$(sha256sum "$IN" | cut -c1-64)
if [ "$GOT" != "$WANT" ]; then echo "sha256 of $IN is $GOT, not $WANT: not signed" >&2; exit 1; fi
J=""
if command -v java >/dev/null 2>&1 && java -version >/dev/null 2>&1; then J=$(command -v java); fi
if [ -z "$J" ]; then
  for d in "${JAVA_HOME:-/nonexistent}" "$HOME/jre" "$HOME"/jdk* /usr/lib/jvm/*; do
    if [ -x "$d/bin/java" ] && "$d/bin/java" -version >/dev/null 2>&1; then J="$d/bin/java"; break; fi
  done
fi
if [ -z "$J" ]; then echo "no working java: on Qubes install openjdk-17-jre-headless in this qube's template and restart the qube" >&2; exit 1; fi
JAVA_HOME="${J%/bin/java}"; PATH="${J%/java}:$PATH"; export JAVA_HOME PATH
A=$(command -v apksigner 2>/dev/null || true)
if [ -z "$A" ]; then A=$(find "$HOME" /opt /usr -name apksigner -type f 2>/dev/null | head -1); fi
K=$(find "$HOME" -name apk-release.p12 -type f 2>/dev/null | head -1)
if [ -z "$A" ] || [ -z "$K" ]; then echo "apksigner: ${A:-none}; keystore: ${K:-none}" >&2; exit 1; fi
echo "java: $J"; echo "apksigner: $A"; echo "keystore: $K"; echo "unsigned: $IN ($GOT)"
"$A" sign --ks "$K" --ks-key-alias sigelo --v1-signing-enabled false --alignment-preserved --out "$OUT" "$IN"
"$A" verify --print-certs "$OUT" | grep 'SHA-256'
sha256sum "$OUT"
if command -v qvm-copy >/dev/null 2>&1; then qvm-copy "$OUT"; else echo "copy $OUT to the phone, install it, then send it back from the chat"; fi
