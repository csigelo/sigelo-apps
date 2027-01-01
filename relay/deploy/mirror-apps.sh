#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# relay/deploy/mirror-apps.sh — mirrors a GitHub release of the apps (csigelo/sigelo-apps) to https://sigelo.ai/releases/<tag>/.
#
#   relay/deploy/mirror-apps.sh <tag> [--target ALIAS] [--clone DIR] [--from DIR] [--origin URL] [--no-verify] [--dry-run]
#
# sigelo.ai is the apps' site and holds their releases; sigelo.io mirrors the protocol's only
# (site/deploy/mirror-release.sh, whose --apps and --apps-only run this script). One tool per host:
# this one writes to the relay host and nowhere else. --clone DIR: the apps clone whose
# release/verify-release.sh and tag check the release (default: this tree). --from DIR: the release's
# files from DIR instead of GitHub (a copy taken from an older mirror: migrate-releases.sh); the same
# checks. ALIAS (default $SIGELO_RELAY_TARGET, else sigelo-relay-deploy): the deploy user `sigelo` on
# the relay host, as deploy.sh logs in.
#
#   1. `gh release download <tag>` (or --from) into a scratch directory; every file must be named in
#      SHA256SUMS (or be release.json, the APK it names with its sha256, or one of CI's two proofs,
#      sigelo-<v>.intoto.jsonl and SHA256SUMS.sigstore.json) and every name there must be present,
#      `sha256sum -c` must pass, and so must release/verify-release.sh on the files (--pre while
#      there is no release.json): anything else and nothing is uploaded;
#   2. writes relay/site/releases/<tag>.SHA256SUMS in this tree (or checks it is the same): sigelo.io's
#      build reads the apps' version from it (the version its pages install); commit it;
#   3. writes <tag>/index.md (version, date, every file with its size and sha256, the verify
#      command) and merges the tag into releases/index.json and releases/index.md on the host (no
#      timestamps but each release's date, so a re-run writes the same bytes);
#   4. uploads to /var/www/sigelo.ai/releases on the host (made by server-setup.sh --relay, owned by
#      the deploy user; nginx serves it at /releases/): staged in releases/.incoming/<tag>, checked
#      there again with sha256sum -c, moved to releases/<tag>/ (dirs 0755, files 0644). A mirrored
#      tag never changes: identical files are "unchanged", different ones refused. `latest` points
#      at the highest vX.Y.Z without a pre-release suffix;
#   5. unless --no-verify: GETs every file from <origin>/releases/<tag>/ (default https://sigelo.ai),
#      compares its size and sha256, then runs release/verify-release.sh <tag> <origin>/releases/<tag>/
#      in the clone.
#
# The mirror lives on the host only, never in git or relay/site/dist. Needs gh (logged in),
# node >= 22, ssh, tar and sha256sum here; sh, tar, sha256sum on the host.
set -eu

WEBROOT=${SIGELO_RELAY_WEBROOT:-/var/www/sigelo.ai}
REPO=${SIGELO_APPS_REPO:-csigelo/sigelo-apps}
SSH=${SIGELO_SSH:-ssh}
die() { printf 'mirror-apps.sh: %s\n' "$*" >&2; exit 1; }
step() { printf '\n==> %s\n' "$*"; }
usage() { sed -n '5p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }

tag=""; target=${SIGELO_RELAY_TARGET:-sigelo-relay-deploy}; origin=https://sigelo.ai; verify=1; dry=0; clone=""; from=""
while [ $# -gt 0 ]; do
  case $1 in
    --target) [ $# -ge 2 ] || usage; target=$2; shift 2 ;;
    --clone) [ $# -ge 2 ] || usage; clone=$(cd "$2" && pwd) || die "--clone: no directory $2"; shift 2 ;;
    --from) [ $# -ge 2 ] || usage; from=$(cd "$2" && pwd) || die "--from: no directory $2"; shift 2 ;;
    --origin) [ $# -ge 2 ] || usage; origin=${2%/}; shift 2 ;;
    --no-verify) verify=0; shift ;;
    --dry-run) dry=1; shift ;;
    -h|--help) usage ;;
    -*) die "unknown option: $1" ;;
    *) [ -z "$tag" ] || die "too many arguments: $1"; tag=$1; shift ;;
  esac
done
[ -n "$tag" ] || usage
printf '%s' "$tag" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$' || die "tag must look like v1.2.3: $tag"
printf '%s' "$target" | grep -Eq '^([A-Za-z0-9._-]+@)?[A-Za-z0-9][A-Za-z0-9.:-]*$' || die "target must be an ssh alias or user@host: $target"
case $origin in https://*|http://*) ;; *) die "--origin must be an http(s) URL" ;; esac
printf '%s' "$WEBROOT" | grep -Eq '^/[A-Za-z0-9/._-]+$' || die "SIGELO_RELAY_WEBROOT: an absolute path of letters, digits, / . _ - only"
for c in gh node tar sha256sum "${SSH%% *}"; do command -v "$c" >/dev/null 2>&1 || die "$c is required"; done

root=$(cd "$(dirname "$0")/../.." && pwd)
clone=${clone:-$root}
[ -f "$clone/release/verify-release.sh" ] || die "$clone: no release/verify-release.sh (not a clone of a sigelo repository)"
R=$WEBROOT/releases
tmp=$(mktemp -d "${TMPDIR:-/tmp}/sigelo-mirror-apps.XXXXXX")
trap 'rm -rf "$tmp"' EXIT INT TERM
mkdir "$tmp/$tag"
cd "$tmp/$tag"

step "1/5 ${from:+copy $from as }$REPO $tag, checked against its SHA256SUMS"
if [ -n "$from" ]; then
  for f in "$from"/* "$from"/.[!.]*; do
    [ -e "$f" ] || continue
    [ -f "$f" ] || die "--from: not a regular file: $f"
    cp "$f" .
  done
else
  gh release download "$tag" --repo "$REPO" -D .
fi
[ -f SHA256SUMS ] || die "$REPO $tag has no SHA256SUMS: refusing to mirror it"
for f in * .[!.]*; do
  [ -e "$f" ] || continue
  printf '%s' "$f" | grep -Eq '^[A-Za-z0-9][A-Za-z0-9._-]*$' || die "file name not allowed: $f"
  [ -f "$f" ] || die "not a regular file: $f"
done
# The signed Android APK (release/apk-ceremony.md) is outside SHA256SUMS: release.json names it with
# its sha256 (release/verify-release.sh and apk-check.sh check its signature and certificate).
apk=
if [ -f release.json ]; then
  apk=$(node -e 'const fs=require("fs"),[t]=process.argv.slice(1);
    const c=(JSON.parse(fs.readFileSync("release.json","utf8")).attestations||[]).map((a)=>a.body&&a.body.claims).find((c)=>c&&c.tag===t);
    if(!c){console.error("release.json names no claims for "+t);process.exit(1)}
    const h=require("crypto").createHash("sha256").update(fs.readFileSync("SHA256SUMS")).digest("hex");
    if(c.sha256sums_sha256!==h){console.error("release.json does not attest "+t+" with sha256(SHA256SUMS) "+h);process.exit(1)}
    const p=c.apk; if(!p){process.exit(0)}
    if(!/^[A-Za-z0-9][A-Za-z0-9._-]*\.apk$/.test(p.file||"")){console.error("release.json: bad apk file name");process.exit(1)}
    let d; try{d=require("crypto").createHash("sha256").update(fs.readFileSync(p.file)).digest("hex")}catch{console.error(p.file+": named by release.json, not in the release");process.exit(1)}
    if(d!==p.sha256){console.error(p.file+": sha256 "+d+" is not release.json'"'"'s "+p.sha256);process.exit(1)}
    console.log(p.file)' "$tag") || die "release.json does not match this release"
  echo "release.json names $tag and sha256(SHA256SUMS)${apk:+; $apk: sha256 as release.json signs it}"
fi
grep -Evq '^[0-9a-f]{64} [ *][A-Za-z0-9][A-Za-z0-9._-]*$' SHA256SUMS && die "SHA256SUMS has a line that is not <sha256>  <file>"
listed=$(sed -E 's/^[0-9a-f]{64} [ *]//' SHA256SUMS | LC_ALL=C sort)
# CI's proofs (release/RELEASE-v2.md §5) are made after SHA256SUMS; verify-release.sh checks them.
present=$(ls | grep -vx -e SHA256SUMS -e release.json ${apk:+-e "$apk"} -e "sigelo-${tag#v}.intoto.jsonl" -e SHA256SUMS.sigstore.json | LC_ALL=C sort)
[ "$listed" = "$present" ] || die "SHA256SUMS and the files differ:
listed:  $(echo $listed)
present: $(echo $present)"
sha256sum -c SHA256SUMS
pre=; [ -f release.json ] || pre=--pre
SIGELO_REPO=$REPO sh "$clone/release/verify-release.sh" $pre "$tag" "$PWD" || die "release/verify-release.sh${pre:+ $pre} $tag refuses the $REPO release"
echo "$REPO: $(echo "$present" | wc -l) files + SHA256SUMS: all OK"

step "2/5 relay/site/releases/$tag.SHA256SUMS (sigelo.io's build reads the apps' version from it)"
sums=$root/relay/site/releases/$tag.SHA256SUMS
if [ -f "$sums" ]; then cmp -s "$sums" SHA256SUMS || die "$sums differs from the release's SHA256SUMS"; echo "$tag.SHA256SUMS: present, identical"
elif [ "$dry" = 1 ]; then echo "(dry run) would write $sums"
else mkdir -p "$(dirname "$sums")"; cp SHA256SUMS "$sums"; echo "wrote $sums: commit it"; fi

step "3/5 index.md for $tag; merge $target:$R/index.json"
date=$(gh release view "$tag" --repo "$REPO" --json publishedAt --jq .publishedAt) || die "gh release view $tag: no date"
date=$(printf '%s' "$date" | cut -c1-10)
printf '%s' "$date" | grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' || die "gh release view $tag: not a date: $date"
old=$tmp/old-index.json
if [ "$dry" = 1 ]; then echo '{}' >"$old"; else $SSH "$target" "cat $R/index.json 2>/dev/null || true" >"$old"; fi
mkdir "$tmp/top"
latest=$(node - "$tmp" "$tag" "$REPO" "$date" "$apk" <<'EOF'
const { readFileSync, writeFileSync, statSync, existsSync } = require('node:fs');
const { createHash } = require('node:crypto');
const [tmp, tag, repo, date, apkName] = process.argv.slice(2);
const MIRROR = 'https://sigelo.ai/releases/', GH = `https://github.com/${repo}`, dir = `${tmp}/${tag}`;
const at = (name) => `${MIRROR}${tag}/${name}`, size = (name) => statSync(`${dir}/${name}`).size;
const hash = (name) => createHash('sha256').update(readFileSync(`${dir}/${name}`)).digest('hex');
const files = readFileSync(`${dir}/SHA256SUMS`, 'utf8').trim().split('\n').map((l) => {
  const [, sha256, name] = l.match(/^([0-9a-f]{64}) [ *](.+)$/);
  return { name, bytes: size(name), sha256, url: at(name) };
});
const one = (name) => ({ name, bytes: size(name), sha256: hash(name), url: at(name) });
const claims = existsSync(`${dir}/release.json`) ? (JSON.parse(readFileSync(`${dir}/release.json`, 'utf8')).attestations || []).map((a) => a.body && a.body.claims).find((c) => c && c.tag === tag) : null;
const apk = apkName ? { ...one(apkName), cert_sha256: claims.apk.cert_sha256 } : null;
const extra = ['SHA256SUMS', 'release.json', `sigelo-${tag.slice(1)}.intoto.jsonl`, 'SHA256SUMS.sigstore.json'].filter((f) => existsSync(`${dir}/${f}`)).map(one);
const entry = { tag, version: tag.slice(1), date, url: `${MIRROR}${tag}/`, github: `${GH}/releases/tag/${tag}`, sha256sums: at('SHA256SUMS'),
  ...(claims && { release_json: at('release.json') }), ...(apk && { apk }), files };
const verify = `sh release/verify-release.sh ${claims ? '' : '--pre '}${tag} ${MIRROR}${tag}/`;
const row = (f) => `| [${f.name}](${f.name}) | ${f.bytes} | \`${f.sha256}\` |`;
writeFileSync(`${dir}/index.md`, `# sigelo apps ${tag.slice(1)}

Released ${date}: ${entry.github}. Every file was checked against SHA256SUMS before upload.
Check them in a clone of ${GH} (\`npm ci\` at its root):

\`\`\`sh
${verify}
\`\`\`
${apk ? `
The APK alone: \`sh release/apk-check.sh ${apk.name} release.json\`.
` : ''}
All releases: [/releases/](/releases/). The protocol's: https://sigelo.io/releases/.

| File | Bytes | SHA-256 |
|---|---:|---|
${[...files, ...(apk ? [apk] : []), ...extra].map(row).join('\n')}
`);
let old = {}; try { old = JSON.parse(readFileSync(`${tmp}/old-index.json`, 'utf8') || '{}'); } catch { old = {}; }
const v = (t) => t.slice(1).split(/[.-]/).slice(0, 3).map(Number);
const cmp = (a, b) => { const x = v(a.tag), y = v(b.tag); return y[0] - x[0] || y[1] - x[1] || y[2] - x[2] || (a.tag < b.tag ? 1 : -1); };
const releases = [...(old.releases ?? []).filter((r) => r.tag !== tag), entry].sort(cmp);
const stable = releases.find((r) => !r.tag.includes('-')) ?? releases[0];
const index = { mirror: MIRROR, source: `${GH}/releases`, latest: stable.tag, latest_url: `${MIRROR}latest/`,
  verify: 'sh release/verify-release.sh <tag> https://sigelo.ai/releases/<tag>/ in a clone of the apps repository, or sha256sum -c SHA256SUMS',
  protocol: 'https://sigelo.io/releases/', releases };
writeFileSync(`${tmp}/top/index.json`, JSON.stringify(index, null, 2) + '\n');
writeFileSync(`${tmp}/top/index.md`, `# sigelo apps: releases

Mirror of ${GH}/releases: the same files, each release checked against its SHA256SUMS.
Latest: [latest/](latest/) = ${stable.tag}. Machine index: [index.json](index.json).
The protocol's releases (the library, the verifier): https://sigelo.io/releases/.

${releases.map((r) => `- [${r.tag}](${r.tag}/) ${r.date}: ${r.files.length} files + SHA256SUMS${r.apk ? ` + ${r.apk.name}` : ''}`).join('\n')}
`);
console.log(stable.tag);
EOF
)
echo "latest: $latest"
[ "$dry" = 0 ] || { echo "(dry run) the listing it would write:"; sed 's/^/  | /' "$tmp/top/index.md"; }

step "4/5 upload to $target:$R/$tag (immutable once there), index.json, latest -> $latest"
remote="set -e; umask 022; R=$R; I=\$R/.incoming
[ -d \$R ] && [ -w \$R ] || { echo \"\$R: missing or not writable by \$(id -un): as root, site/deploy/server-setup.sh --relay (R5) makes it\" >&2; exit 1; }
mkdir -p \$I; cd \$I; rm -rf $tag; mkdir $tag; cd $tag; tar -xf -; sha256sum -c SHA256SUMS >/dev/null
find . -type d -exec chmod 755 {} +; find . -type f -exec chmod 644 {} +
if [ -d \$R/$tag ]; then
  if [ \"\$(find . | LC_ALL=C sort)\" = \"\$(cd \$R/$tag && find . | LC_ALL=C sort)\" ] && ( for f in \$(find . -type f); do cmp -s \"\$f\" \"\$R/$tag/\$f\" || exit 1; done ); then echo \"$tag already mirrored, identical: unchanged\"
  else echo \"$tag is already mirrored with different files: a mirrored tag never changes\" >&2; cd \$I; rm -rf $tag; exit 1; fi
  cd \$I; rm -rf $tag
else
  cd \$I; mv $tag \$R/$tag; echo \"mirrored \$R/$tag\"
fi
rmdir \$I 2>/dev/null || true"
if [ "$dry" = 1 ]; then printf '+ tar -C %s -cf - . | %s %s <remote script>\n' "$tmp/$tag" "$SSH" "$target"
else tar -C "$tmp/$tag" -cf - . | $SSH "$target" "$remote"; fi
remote2="set -e; umask 022; cd $R; rm -rf .new; mkdir .new; tar -xf - -C .new; chmod 644 .new/index.json .new/index.md; mv .new/index.json index.json; mv .new/index.md index.md; rmdir .new
ln -sfn $latest latest
echo \"index.json: \$(grep -c '\"tag\"' index.json) release(s); latest -> \$(readlink latest)\""
if [ "$dry" = 1 ]; then printf '+ tar -C %s -cf - index.json index.md | %s %s <remote script>\n' "$tmp/top" "$SSH" "$target"
else tar -C "$tmp/top" -cf - index.json index.md | $SSH "$target" "$remote2"; fi

step "5/5 every file from $origin/releases/$tag/: size and sha256, then verify-release.sh against the URL"
if [ "$verify" = 0 ] || [ "$dry" = 1 ]; then echo "skipped"; exit 0; fi
node - "$tmp/$tag" "$origin/releases/$tag/" <<'EOF'
const { readFileSync, readdirSync } = require('node:fs');
const { createHash } = require('node:crypto');
const [dir, base] = process.argv.slice(2);
const UA = 'sigelo-selfcheck/1 (+https://sigelo.ai/privacy)';  // nginx.conf: logged to access-self.log
(async () => {
  let bad = 0;
  const names = readdirSync(dir).sort();
  for (const name of names) {
    const want = readFileSync(`${dir}/${name}`), sha = createHash('sha256').update(want).digest('hex');
    const r = await fetch(base + name, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(120000) });
    const b = Buffer.from(await r.arrayBuffer()), got = createHash('sha256').update(b).digest('hex');
    const ok = r.status === 200 && b.length === want.length && got === sha;
    if (!ok) bad++;
    console.log(`${ok ? 'ok' : 'FAIL'} ${base}${name}: ${r.status}, ${r.headers.get('content-type')}, ${b.length} bytes${ok ? '' : ` (want ${want.length}), sha256 ${got}`}`);
  }
  console.log(bad ? `FAILURES (${bad})` : `ALL PASS (${names.length} files)`);
  process.exit(bad ? 1 : 0);
})();
EOF
pre=; [ -f "$tmp/$tag/release.json" ] || pre=--pre
SIGELO_REPO=$REPO sh "$clone/release/verify-release.sh" $pre "$tag" "$origin/releases/$tag/" || die "release/verify-release.sh $tag $origin/releases/$tag/ refuses the mirror"
