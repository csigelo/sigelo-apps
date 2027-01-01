#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# site/deploy/mirror-release.sh — mirrors a GitHub release of csigelo/sigelo to https://sigelo.io/releases/<tag>/.
#
#   site/deploy/mirror-release.sh <tag> [<user@host>] [--clone DIR] [--apps DIR [--apps-only]] [--origin URL] [--no-verify] [--dry-run]
#   site/deploy/mirror-release.sh --reindex [<user@host>] [--dry-run]
#
# From v0.1.22 a version is two releases: the protocol's (csigelo/sigelo), mirrored here, and the apps'
# (csigelo/sigelo-apps), mirrored on sigelo.ai by relay/deploy/mirror-apps.sh (the apps' site; nothing
# of the apps is on sigelo.io). --apps DIR (a clone of the apps repository holding the tag) runs that
# script after this one's steps, with --clone DIR (and --dry-run, --no-verify); --apps-only: the tag is
# an apps release alone (the protocol stays at its own, earlier tag; VERSIONING.md): only that script
# runs, nothing of csigelo/sigelo is fetched and sigelo.io is not touched. --clone DIR: the protocol
# clone whose release/verify-release.sh and tag check the protocol release (default: this tree).
# --reindex: no tag; rewrites index.json and index.md from the host's index.json (steps 3 and 4's
# second half), dropping what older runs listed of the apps (relay/deploy/migrate-releases.sh runs it).
#
#   1. `gh release download <tag>` into a scratch directory; every file must be named in the
#      release's SHA256SUMS (or be release.json, the APK it names with its sha256, or one of CI's
#      two proofs, sigelo-<v>.intoto.jsonl and SHA256SUMS.sigstore.json) and every name there
#      must have been downloaded, `sha256sum -c` must pass, and so must release/verify-release.sh
#      on the download (--pre while there is no release.json): anything else and nothing is uploaded;
#   2. writes site/src/releases/<tag>.SHA256SUMS in this tree (or checks it is the same): the
#      site build reads the mirrored release from it (index.json release.files, /verify);
#   3. uploads the files with a generated index.md listing to <webroot>/releases.incoming/<tag> on
#      the server (<user@host>, or $SIGELO_SITE_HOST: no default), checks them there again with sha256sum -c and
#      moves them to <webroot>/releases/<tag>/ (dirs 0755, files 0644, owned by the deploy user).
#      A tag already mirrored is never changed: identical files are "unchanged", different ones
#      are refused (nginx serves /releases/v*/ files as immutable for a year);
#   4. merges the tag into <webroot>/releases/index.json (tags, files, sizes, sha256s; no
#      timestamps, so a re-run writes the same bytes) and the /releases/ index.md, points
#      <webroot>/releases/latest at the highest vX.Y.Z, and links dist/releases -> ../releases
#      if a deploy has not done so yet (deploy.sh does it on every upload);
#   5. unless --no-verify, downloads every file from <origin>/releases/<tag>/ (default
#      https://sigelo.io) and compares it with SHA256SUMS.
#
# The mirror lives on the server only: 24 MB of binaries per release do not belong in git or in
# site/dist. The directory is created on the first run. Needs gh (logged in), node >= 22, ssh,
# tar and sha256sum here; sh, tar, sha256sum on the server. Commit site/src/releases/<tag>.SHA256SUMS
# and redeploy so the site names the release.
set -eu

WEBROOT=${SIGELO_WEBROOT:-/var/www/sigelo.io}
REPO=${SIGELO_REPO:-csigelo/sigelo}
SSH=${SIGELO_SSH:-ssh}
die() { printf 'mirror-release.sh: %s\n' "$*" >&2; exit 1; }
step() { printf '\n==> %s\n' "$*"; }
usage() { sed -n '5,6p' "$0" | sed 's/^# \{0,1\}//' >&2; exit 2; }

tag=""; target=""; origin=https://sigelo.io; verify=1; dry=0; clone=""; apps=""; apps_only=0; reindex=0
while [ $# -gt 0 ]; do
  case $1 in
    --clone) [ $# -ge 2 ] || usage; clone=$(cd "$2" && pwd) || die "--clone: no directory $2"; shift 2 ;;
    --apps) [ $# -ge 2 ] || usage; apps=$(cd "$2" && pwd) || die "--apps: no directory $2"; shift 2 ;;
    --apps-only) apps_only=1; shift ;;
    --reindex) reindex=1; shift ;;
    --origin) [ $# -ge 2 ] || usage; origin=${2%/}; shift 2 ;;
    --no-verify) verify=0; shift ;;
    --dry-run) dry=1; shift ;;
    -h|--help) usage ;;
    -*) die "unknown option: $1" ;;
    *) if [ $reindex = 0 ] && [ -z "$tag" ]; then tag=$1; elif [ -z "$target" ]; then target=$1; else die "too many arguments: $1"; fi; shift ;;
  esac
done
[ $reindex = 1 ] || [ -n "$tag" ] || usage
[ $apps_only = 0 ] || [ -n "$apps" ] || die "--apps-only needs --apps DIR (a clone of the apps repository holding the tag)"
root=$(cd "$(dirname "$0")/../.." && pwd)
# The apps' release goes to sigelo.ai, by the relay host's tool: relay/deploy/mirror-apps.sh.
mirror_apps() {
  [ -f "$root/relay/deploy/mirror-apps.sh" ] || die "no relay/deploy/mirror-apps.sh in $root: the apps are mirrored on sigelo.ai by it"
  step "the apps: relay/deploy/mirror-apps.sh $tag (sigelo.ai)"
  set -- "$tag" --clone "$apps"
  [ "$dry" = 0 ] || set -- "$@" --dry-run
  [ "$verify" = 1 ] || set -- "$@" --no-verify
  sh "$root/relay/deploy/mirror-apps.sh" "$@"
}
if [ $apps_only = 1 ]; then mirror_apps; exit 0; fi
target=${target:-${SIGELO_SITE_HOST:-}}
[ -n "$target" ] || die "no target: give <user@host> or set SIGELO_SITE_HOST"
[ $reindex = 1 ] || printf '%s' "$tag" | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$' || die "tag must look like v1.2.3: $tag"
printf '%s' "$target" | grep -Eq '^([A-Za-z0-9._-]+@)?[A-Za-z0-9][A-Za-z0-9.:-]*$' || die "target must look like user@host: $target"
case $origin in https://*|http://*) ;; *) die "--origin must be an http(s) URL" ;; esac
printf '%s' "$WEBROOT" | grep -Eq '^/[A-Za-z0-9/._-]+$' || die "SIGELO_WEBROOT: an absolute path of letters, digits, / . _ - only"
for c in gh node tar sha256sum "${SSH%% *}"; do command -v "$c" >/dev/null 2>&1 || die "$c is required"; done

clone=${clone:-$root}
for d in "$clone" ${apps:+"$apps"}; do [ -f "$d/release/verify-release.sh" ] || die "$d: no release/verify-release.sh (not a clone of a sigelo repository)"; done
R=$WEBROOT/releases
tmp=$(mktemp -d "${TMPDIR:-/tmp}/sigelo-mirror.XXXXXX")
trap 'rm -rf "$tmp"' EXIT INT TERM

# fetch_check <repo> <dir> <clone>: `gh release download` into <dir>, then every check below; prints
# the APK's name (or nothing) last, on fd 3.
fetch_check() (
repo=$1; mkdir "$2"; cd "$2"
gh release download "$tag" --repo "$repo" -D .
[ -f SHA256SUMS ] || die "$repo: the release has no SHA256SUMS: refusing to mirror it"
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
    const p=c&&c.apk; if(!p){process.exit(0)}
    if(!/^[A-Za-z0-9][A-Za-z0-9._-]*\.apk$/.test(p.file||"")){console.error("release.json: bad apk file name");process.exit(1)}
    let h; try{h=require("crypto").createHash("sha256").update(fs.readFileSync(p.file)).digest("hex")}catch{console.error(p.file+": named by release.json, not in the release");process.exit(1)}
    if(h!==p.sha256){console.error(p.file+": sha256 "+h+" is not release.json'"'"'s "+p.sha256);process.exit(1)}
    console.log(p.file)' "$tag") || die "the APK release.json names does not match"
  [ -z "$apk" ] || echo "$apk: sha256 as release.json signs it"
fi
listed=$(sed -E 's/^[0-9a-f]{64} [ *]//' SHA256SUMS | LC_ALL=C sort)
# CI's proofs (release/RELEASE-v2.md §5) are made after SHA256SUMS; verify-release.sh checks them.
present=$(ls | grep -vx -e SHA256SUMS -e release.json ${apk:+-e "$apk"} -e "sigelo-${tag#v}.intoto.jsonl" -e SHA256SUMS.sigstore.json | LC_ALL=C sort)
grep -Evq '^[0-9a-f]{64} [ *][A-Za-z0-9][A-Za-z0-9._-]*$' SHA256SUMS && die "SHA256SUMS has a line that is not <sha256>  <file>"
[ "$listed" = "$present" ] || die "SHA256SUMS and the downloaded files differ:
listed:  $(echo $listed)
present: $(echo $present)"
sha256sum -c SHA256SUMS
# release.json (signed releases, v0.1.1 on) is the one file SHA256SUMS cannot list: it attests
# sha256(SHA256SUMS). Here only that it names this tag and these sums; release/verify-release.sh
# checks its signature, and fetches it from the mirror by default, so it is mirrored with the rest.
if [ -f release.json ]; then
  node -e 'const fs=require("fs"),[t]=process.argv.slice(1),h=require("crypto").createHash("sha256").update(fs.readFileSync("SHA256SUMS")).digest("hex");
    const c=(JSON.parse(fs.readFileSync("release.json","utf8")).attestations||[]).map((a)=>a.body&&a.body.claims).find((c)=>c&&c.tag===t);
    if(!c||c.sha256sums_sha256!==h){console.error("release.json does not attest "+t+" with sha256(SHA256SUMS) "+h);process.exit(1)}' "$tag" \
    || die "release.json does not match this release"
  echo "release.json names $tag and sha256(SHA256SUMS)"
fi
pre=; [ -f release.json ] || pre=--pre
SIGELO_REPO=$repo sh "$3/release/verify-release.sh" $pre "$tag" "$PWD" || die "release/verify-release.sh${pre:+ $pre} $tag refuses the $repo release"
echo "$repo: $(echo "$present" | wc -l) files + SHA256SUMS: all OK"
echo "$apk" >&3
)
if [ $reindex = 0 ]; then
step "1/5 download $REPO $tag and check it against its SHA256SUMS"
exec 4>&1
apk=$(fetch_check "$REPO" "$tmp/$tag" "$clone" 3>&1 >&4)
cd "$tmp/$tag"

step "2/5 site/src/releases/$tag.SHA256SUMS (the site build's copy)"
# keep <release's SHA256SUMS> <file in site/src/releases>
keep() {
  local_sums=$root/site/src/releases/$2
  if [ -f "$local_sums" ]; then cmp -s "$local_sums" "$1" || die "$local_sums differs from the release's SHA256SUMS"; echo "$2: present, identical"
  elif [ "$dry" = 1 ]; then echo "(dry run) would write $local_sums"
  else mkdir -p "$(dirname "$local_sums")"; cp "$1" "$local_sums"; echo "wrote $local_sums: commit it and redeploy"; fi
}
keep SHA256SUMS "$tag.SHA256SUMS"
fi

step "3/5 ${tag:+index.md for $tag; }merge $target:$R/index.json"
old=$tmp/old-index.json
# --reindex reads the host's index.json in a dry run too (a read; it changes nothing there)
if [ "$dry" = 1 ] && [ $reindex = 0 ]; then echo '{}' >"$old"; else $SSH "$target" "cat $R/index.json 2>/dev/null || true" >"$old"; fi
mkdir "$tmp/top"
latest=$(node - "$tmp" "$tag" "$REPO" <<'EOF'
const { readFileSync, writeFileSync, statSync, existsSync } = require('node:fs');
const [tmp, tag, repo] = process.argv.slice(2);
const MIRROR = 'https://sigelo.io/releases/', GH = `https://github.com/${repo}`;
// rel(<dir>): the tag's index.json entry; writes <dir>/index.md.
function rel(dir) {
  const at = (name) => `${MIRROR}${tag}/${name}`, size = (name) => statSync(`${dir}/${name}`).size;
  const files = readFileSync(`${dir}/SHA256SUMS`, 'utf8').trim().split('\n').map((l) => {
    const [, sha256, name] = l.match(/^([0-9a-f]{64}) [ *](.+)$/);
    return { name, bytes: size(name), sha256, url: at(name) };
  });
  const sums = { name: 'SHA256SUMS', bytes: size('SHA256SUMS'), url: at('SHA256SUMS') };
  const signed = existsSync(`${dir}/release.json`) ? [{ name: 'release.json', bytes: size('release.json'), url: at('release.json') }] : [];
  const proofs = [`sigelo-${tag.slice(1)}.intoto.jsonl`, 'SHA256SUMS.sigstore.json'].filter((f) => existsSync(`${dir}/${f}`))
    .map((name) => ({ name, bytes: size(name), url: at(name) }));
  const claims = signed.length ? (JSON.parse(readFileSync(`${dir}/release.json`, 'utf8')).attestations || []).map((a) => a.body && a.body.claims).find((c) => c && c.tag === tag) : null;
  const apk = claims?.apk ? [{ name: claims.apk.file, bytes: size(claims.apk.file), sha256: claims.apk.sha256, url: at(claims.apk.file) }] : [];
  // The tag's listing: deterministic (no dates), so a re-run produces the same bytes.
  writeFileSync(`${dir}/index.md`, `# sigelo ${tag}

The files of ${GH}/releases/tag/${tag}, verified against its SHA256SUMS before upload. Check them again:
\`sha256sum -c SHA256SUMS\` in a directory holding them, or \`grep ' <file>$' SHA256SUMS | sha256sum -c -\` for one.
All releases: [/releases/](/releases/) and [/releases/index.json](/releases/index.json).

| File | Bytes | SHA-256 |
|---|---:|---|
${[...files, ...apk, sums, ...signed, ...proofs].map((f) => `| [${f.name}](${f.name}) | ${f.bytes} | ${f.sha256 ? `\`${f.sha256}\`` : ''} |`).join('\n')}
`);
  return { tag, url: `${MIRROR}${tag}/`, github: `${GH}/releases/tag/${tag}`, sha256sums: sums.url, ...(signed.length && { release_json: signed[0].url }), ...(apk.length && { apk: { ...apk[0], cert_sha256: claims.apk.cert_sha256 } }), ...(proofs.length && { proofs }), files };
}
let old = {}; try { old = JSON.parse(readFileSync(`${tmp}/old-index.json`, 'utf8') || '{}'); } catch { old = {}; }
// The apps' releases are on sigelo.ai (relay/deploy/mirror-apps.sh): what older runs listed of them
// here (an apps release alone, a release's apps/ and the APK taken from it) is dropped.
const protocol = (r) => { const { apps, ...p } = r; if (p.apk && /\/apps\//.test(p.apk.url ?? '')) delete p.apk; return p; };
const v = (t) => t.slice(1).split(/[.-]/).slice(0, 3).map(Number);
const cmp = (a, b) => { const x = v(a.tag), y = v(b.tag); return y[0] - x[0] || y[1] - x[1] || y[2] - x[2] || (a.tag < b.tag ? 1 : -1); };
const releases = [...(old.releases ?? []).filter((r) => r.tag !== tag && !r.apps_only).map(protocol), ...(tag ? [rel(`${tmp}/${tag}`)] : [])].sort(cmp);
if (!releases.length) { console.error('mirror-release.sh: no release to index'); process.exit(1); }
const stable = releases.find((r) => !r.tag.includes('-')) ?? releases[0];
const index = { mirror: MIRROR, source: `${GH}/releases`, latest: stable.tag, latest_url: `${MIRROR}latest/`,
  verify: 'Check every file against its release\'s SHA256SUMS (sha256sum -c SHA256SUMS).', releases };
writeFileSync(`${tmp}/top/index.json`, JSON.stringify(index, null, 2) + '\n');
writeFileSync(`${tmp}/top/index.md`, `# sigelo releases

Mirror of ${GH}/releases: the same files, each release with its SHA256SUMS. Check every file against it.
Machine index: [index.json](index.json). Latest: [latest/](latest/) = ${stable.tag}.
The apps' releases are at https://sigelo.ai/releases/.

${releases.map((r) => `- [${r.tag}](${r.tag}/): ${r.files.length} files + SHA256SUMS · ${r.github}`).join('\n')}
`);
console.log(stable.tag);
EOF
)
echo "latest: $latest"
[ "$dry" = 0 ] || { echo "(dry run) the listing it would write:"; sed 's/^/  | /' "$tmp/top/index.md"; }

step "4/5 ${tag:+upload to $target:$R/$tag (immutable once there), }index.json, latest -> $latest"
remote="set -e; umask 022; R=$R; I=$WEBROOT/releases.incoming; mkdir -p \$R \$I; chmod 755 \$R
cd \$I; rm -rf $tag; tar -xf -; cd $tag; sha256sum -c SHA256SUMS >/dev/null
find . -type d -exec chmod 755 {} +; find . -type f -exec chmod 644 {} +
if [ -d \$R/$tag ]; then
  if [ \"\$(find . | LC_ALL=C sort)\" = \"\$(cd \$R/$tag && find . | LC_ALL=C sort)\" ] && ( for f in \$(find . -type f); do cmp -s \"\$f\" \"\$R/$tag/\$f\" || exit 1; done ); then echo \"$tag already mirrored, identical: unchanged\"
  else echo \"$tag is already mirrored with different files: a mirrored tag never changes\" >&2; cd \$I; rm -rf $tag; exit 1; fi
  cd \$I; rm -rf $tag
else
  cd \$I; mv $tag \$R/$tag; echo \"mirrored \$R/$tag\"
fi
rmdir \$I 2>/dev/null || true"
if [ $reindex = 1 ]; then :
elif [ "$dry" = 1 ]; then printf '+ tar -C %s -cf - %s | %s %s <remote script>\n' "$tmp" "$tag" "$SSH" "$target"
else tar -C "$tmp" -cf - "$tag" | $SSH "$target" "$remote"; fi
remote2="set -e; umask 022; cd $R; rm -rf .new; mkdir .new; tar -xf - -C .new; chmod 644 .new/index.json .new/index.md; mv .new/index.json index.json; mv .new/index.md index.md; rmdir .new
ln -sfn $latest latest
if [ -d $WEBROOT/dist ] && [ ! -e $WEBROOT/dist/releases ]; then ln -s ../releases $WEBROOT/dist/releases; echo \"linked dist/releases -> ../releases\"; fi
echo \"index.json: \$(grep -c '\"tag\"' index.json) release(s); latest -> \$(readlink latest)\""
if [ "$dry" = 1 ]; then printf '+ tar -C %s -cf - index.json index.md | %s %s <remote script>\n' "$tmp/top" "$SSH" "$target"
else tar -C "$tmp/top" -cf - index.json index.md | $SSH "$target" "$remote2"; fi

if [ $reindex = 1 ]; then exit 0; fi
step "5/5 every file from $origin/releases/$tag/ against SHA256SUMS"
if [ "$verify" = 0 ] || [ "$dry" = 1 ]; then echo "skipped"; [ -z "$apps" ] || mirror_apps; exit 0; fi
node - "$tmp/$tag" "$origin/releases/$tag/" "$apk" "$tag" <<'EOF'
const { readFileSync, existsSync } = require('node:fs');
const { createHash } = require('node:crypto');
const [top, base, topApk, tag] = process.argv.slice(2);
const UA = 'sigelo-selfcheck/1 (+https://sigelo.io/privacy)';  // nginx.conf: logged to access-self.log
// [sha256, name] of every file of the release in <dir>
const list = (dir, apkName) => {
  const h = (f) => createHash('sha256').update(readFileSync(`${dir}/${f}`)).digest('hex');
  const lines = readFileSync(`${dir}/SHA256SUMS`, 'utf8').trim().split('\n').map((l) => l.match(/^([0-9a-f]{64}) [ *](.+)$/).slice(1));
  const apk = apkName ? [[h(apkName), apkName]] : [];
  const after = ['release.json', `sigelo-${tag.slice(1)}.intoto.jsonl`, 'SHA256SUMS.sigstore.json'].filter((f) => existsSync(`${dir}/${f}`)).map((f) => [h(f), f]);
  return [...lines, ...apk, [h('SHA256SUMS'), 'SHA256SUMS'], ...after];
};
(async () => {
  let bad = 0;
  const all = list(top, topApk);
  for (const [sha, name] of all) {
    const r = await fetch(base + name, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(120000) });
    const b = Buffer.from(await r.arrayBuffer());
    const got = createHash('sha256').update(b).digest('hex');
    const ok = r.status === 200 && got === sha;
    if (!ok) bad++;
    console.log(`${ok ? 'ok' : 'FAIL'} ${base}${name}: ${r.status}, ${r.headers.get('content-type')}, ${b.length} bytes${ok ? '' : `, sha256 ${got}`}`);
  }
  console.log(bad ? `FAILURES (${bad})` : `ALL PASS (${all.length} files)`);
  process.exit(bad ? 1 : 0);
})();
EOF
[ -z "$apps" ] || mirror_apps
