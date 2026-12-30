#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-only
# deploy/backup.sh — the relay host's nightly backup: licences, operator chains, home groups' state
# and supergroup slots, the push key and config, encrypted with age; never a mailbox or a group's rows.
#
#   backup.sh                   as root (sigelo-relay-backup.timer, daily): the archive
#                               <admin home>/backup/relay-state-<stamp>.tgz.age, admin user 0600, 7 kept
#   backup.sh --extract FILE    only the licence extract of $RELAY_DB, as a new SQLite FILE
#   backup.sh --restore FILE    merge an extract back into $RELAY_DB; the relay must be stopped
#   backup.sh --self-test       no root, from the relay's repository: --extract over a database
#                               seeded with the relay's own schema (../db.mjs, ../allowance.mjs)
#                               keeps those tables and rows and nothing of a mailbox; it writes
#                               into the timer's scratch layout (scratch()) and checks its modes,
#                               and that the push key goes into the archive 0600
#
# The relay keeps everything in one SQLite file, mailboxes included, so that file is never copied.
# The extract holds what a paid licence needs: the tables licences, operator_retired and
# vendor_chain whole, and each licensed operator's rows of accounts and chain_dids (its chain,
# sealed as the relay keeps it, so a recovery from a stolen key stays in force after a restore);
# and the gift codes whole (gifts, gift_campaigns: hashes and counts, gifts.mjs), so a code used
# before a restore stays used when its batch is loaded again. Of the home groups (home.mjs): homes,
# home_epochs, home_doors, home_codes and home_names whole (each group's owner, epochs' public keys,
# links, GRP invites, the supergroup slots and cards: a group and its name survive a restore, and a
# slot needs no reload), with each owner's rows of accounts and chain_dids; never home_rows (the
# entries, ciphertext, like a mailbox's messages): homes goes out with bytes and keep_bytes 0, as
# no row comes back, and members see a gap in seq. The wake lists stay sealed under the push key.
# Messages, claims, counters, proofs and pool rows are left out: agents pool again at their next
# login with their operator attestation, and counters may be lost. The extract is read in
# one transaction, so its tables agree with each other.
# Beside the extract, the push key ($RELAY_PUSH_KEY, push.key beside the database, push.mjs): the seal
# of the home groups' wake lists in the extract and the VAPID key. The push registrations themselves
# are not extracted: every phone registers again at its next login, as it does if the key is lost. Copied 0600 into the scratch x/ (never via the list below: the state
# directory stays out of it), archived as push.key, 0600; none while the relay has made none.
#
# Run as root, the extract and the restore run as the user sigelo-relay: SQLite may create the
# database's -wal and -shm files, and root-owned ones would stop the relay from opening its own
# database. The archive also carries the host's config (below), /etc/letsencrypt included, ntfy's
# (deploy/ntfy: server.yml, push.sigelo.ai's nginx block, its user.db of access rules) and coturn's
# /etc/turnserver.conf with /etc/sigelo-turn.secret (TURN's shared secret, also the relay's systemd
# credential turn-secret: README.md "STUN and TURN"), each only if present, and is
# encrypted to the recipient in /etc/sigelo-relay-backup.recipient (age1…, the public half; the
# identity is not on this host, so the host cannot read its own backups).
#
# Installed by site/deploy/server-setup.sh --relay --backup age1… as /usr/local/sbin/sigelo-relay-backup.
# Restore: site/deploy/README.md (csigelo/sigelo), "The relay host". Environment: RELAY_DB (default
# /var/lib/sigelo-relay/relay.db, the relay's own default), ADMIN (default csigelo).
set -eu
DB=${RELAY_DB:-/var/lib/sigelo-relay/relay.db}
PUSH_KEY=${RELAY_PUSH_KEY:-$(dirname "$DB")/push.key}
ADMIN=${ADMIN:-csigelo}
RECIPIENT_FILE=/etc/sigelo-relay-backup.recipient
TABLES="licences operator_retired vendor_chain accounts chain_dids gifts gift_campaigns homes home_epochs home_doors home_codes home_names"
# restored without replacing a row the database has: a REPLACE of a homes row would cascade to its live rows
KEEP_TABLES="homes home_epochs home_doors home_codes home_names"

die() { echo "backup.sh: $*" >&2; exit 1; }
# setpriv, not su or runuser: no PAM session inside the backup's systemd unit
as_relay() { if [ "$(id -u)" = 0 ]; then setpriv --reuid=sigelo-relay --regid=sigelo-relay --clear-groups "$@"; else "$@"; fi; }

# scratch DIR [OWNER]: the backup's work directory. DIR is new from mktemp -d (0700, root's when
# the timer runs) and becomes 0711; x/ inside it, 0700 and OWNER's, takes the extract. sigelo-relay
# writes the extract, so it needs the search bit on DIR to reach x/; it gets no write bit there,
# because root's tar writes state.tgz in DIR, and nothing sigelo-relay could leave in DIR (a link)
# may decide what root's archive overwrites (an earlier backup, say).
scratch() {
  chmod 0711 "$1"
  if [ -n "${2:-}" ]; then install -d -m 0700 -o "$2" -g "$2" "$1/x"; else install -d -m 0700 "$1/x"; fi
}

# keep_push_key DIR: a 0600 copy of $PUSH_KEY as DIR/push.key, if the relay has made one; prints
# push.key then, for tar's list.
keep_push_key() {
  [ -f "$PUSH_KEY" ] || return 0
  install -m 0600 "$PUSH_KEY" "$1/push.key"
  echo push.key
}

extract() {  # extract OUT
  [ -f "$DB" ] || die "no relay database at $DB (RELAY_DB)"
  [ ! -e "$1" ] || die "$1 exists: the extract is always a new file"
  as_relay node --input-type=module - "$DB" "$1" <<'JS'
import { DatabaseSync } from 'node:sqlite';
import { rmSync } from 'node:fs';
const [, , src, out] = process.argv;
const db = new DatabaseSync(src, { readOnly: true }), x = new DatabaseSync(out);
// A failed extract leaves no file that could pass for one.
process.on('uncaughtException', (e) => { x.close(); rmSync(out, { force: true }); console.error(e.message); process.exit(1); });
const has = (table) => !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
// A relay with RELAY_HOME=off (or older than home.mjs) has no home tables: the extract then holds them empty.
const HOME = has('homes');
const OPERATORS = `WHERE account IN (SELECT operator FROM licences)${HOME ? ' OR account IN (SELECT owner FROM homes) OR account IN (SELECT owner FROM home_names)' : ''}`;
const copy = (table, where = '', select = '*') => {
  const def = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(table);
  if (!def) throw new Error(`extract: ${src} has no table ${table}: not a relay database, or one older than the licence code`);
  x.exec(def.sql);
  const rows = db.prepare(`SELECT ${select} FROM ${table} ${where}`).all();
  for (const r of rows) {
    const cols = Object.keys(r);
    x.prepare(`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map((c) => r[c]));
  }
  return `${table} ${rows.length}`;
};
db.exec('BEGIN');   // one snapshot for every table
x.exec('BEGIN');
const n = [copy('licences'), copy('operator_retired'), copy('vendor_chain'), copy('accounts', OPERATORS), copy('chain_dids', OPERATORS), copy('gifts'), copy('gift_campaigns')];
if (HOME) {
  // homes without its rows' charge: home_rows stays out, so nothing is charged after a restore
  const cols = db.prepare("SELECT name FROM pragma_table_info('homes')").all().map((c) => c.name);
  n.push(copy('homes', '', cols.map((c) => (c === 'bytes' || c === 'keep_bytes' ? `0 AS ${c}` : c)).join(', ')));
  for (const t of ['home_epochs', 'home_doors', 'home_codes', 'home_names']) n.push(copy(t));
}
x.exec('COMMIT');
db.exec('COMMIT');
console.log(`extract: ${n.join(', ')}`);
JS
}

restore() {  # restore FILE
  [ -f "$1" ] || die "no extract at $1"
  [ -f "$DB" ] || die "no relay database at $DB: start the relay once so it creates its tables, stop it, then restore"
  if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet sigelo-relay.service; then
    die "sigelo-relay is running: systemctl stop sigelo-relay first (it keeps state in memory and would overwrite the rows)"
  fi
  as_relay node --input-type=module - "$DB" "$1" "$TABLES" "$KEEP_TABLES" <<'JS'
import { DatabaseSync } from 'node:sqlite';
const [, , dst, file, tables, keepTables] = process.argv;
const keep = new Set(keepTables.split(' '));
const db = new DatabaseSync(dst);
db.prepare('ATTACH DATABASE ? AS b').run(file);
const n = [];
db.exec('BEGIN');
try {
  for (const t of tables.split(' ')) {
    const cols = db.prepare(`SELECT name FROM pragma_table_info(?, 'b')`).all(t).map((c) => c.name);
    if (cols.length === 0) {
      // an extract from before home groups, or from a relay with RELAY_HOME=off
      if (keep.has(t)) { n.push(`${t} none`); continue; }
      throw new Error(`restore: the extract has no table ${t}`);
    }
    const have = new Set(db.prepare(`SELECT name FROM pragma_table_info(?, 'main')`).all(t).map((c) => c.name));
    const missing = cols.filter((c) => !have.has(c));
    if (missing.length) throw new Error(`restore: ${dst} table ${t} lacks ${missing.join(', ')}: start this relay version once so it creates its tables`);
    const r = db.prepare(`INSERT OR ${keep.has(t) ? 'IGNORE' : 'REPLACE'} INTO main.${t} (${cols.join(', ')}) SELECT ${cols.join(', ')} FROM b.${t}`).run();
    n.push(`${t} ${r.changes}`);
  }
  db.exec('COMMIT');
} catch (e) { db.exec('ROLLBACK'); throw e; }
console.log(`restore: ${n.join(', ')}`);
JS
}

# --self-test: a database made by the relay's own code (openDb, relayPolicy, homes: every table it has),
# one licensed operator, one free agent with a claimed mailbox, a queued message, pool, proof and
# daily rows, and a group owner's home group with an epoch, a row, a door, a GRP code and a name;
# then extract() as the timer runs it. The extract must hold exactly the twelve tables, only the
# operator's and the group owner's rows of accounts and chain_dids, homes without its rows' charge,
# and no byte of the agent's (its account, sealed chain, topic or message) or of the group's row.
# Then --restore of it, twice, into a new database the relay's code made.
self_test() {
  [ "$(id -u)" != 0 ] || die "--self-test runs without root (as root the extract runs as sigelo-relay)"
  here=$(cd "$(dirname "$0")/.." && pwd)
  [ -f "$here/db.mjs" ] && [ -f "$here/allowance.mjs" ] || die "--self-test runs from the relay's repository (deploy/backup.sh beside ../db.mjs and ../allowance.mjs)"
  t=$(mktemp -d "${TMPDIR:-/tmp}/sigelo-backup-test.XXXXXX")
  trap 'rm -rf "$t"' EXIT
  node --input-type=module - "$here" "$t/relay.db" <<'JS' || die "self-test: seeding the database failed (above)"
import { pathToFileURL } from 'node:url';
const [, , here, file] = process.argv;
const { openDb, hashHex } = await import(pathToFileURL(`${here}/db.mjs`));
const { relayPolicy } = await import(pathToFileURL(`${here}/allowance.mjs`));
const { homes } = await import(pathToFileURL(`${here}/home.mjs`));
// test-vectors.json's first DID: a well-formed vendor DID; the rows below are written directly
const VENDOR = 'did:sigelo:zF5FYbH5zNLX5pfd7DZUjPirXeAFzLVxrdFyCrnexdpBG';
const db = openDb(file);
const policy = relayPolicy({ db, host: 'relay.example', clock: () => 1767225600 }, { vendor: VENDOR, freeQueue: 1 << 20 });
homes({ db, host: 'relay.example', clock: () => 1767225600, policy, sealKey: Buffer.alloc(32, 7) });
const r = db.raw, op = hashHex('operator'), agent = hashHex('agent'), owner = hashHex('group owner'), day = 1767225600;
const run = (sql, ...a) => r.prepare(sql).run(...a);
run('INSERT INTO licences (operator, current, vendor_key, iat, exp, storage_mb, msgs_day, retention_days, groups, support) VALUES (?, ?, ?, ?, ?, 1000, 50000, 90, 0, ?)', op, op, VENDOR, day, day + 86400 * 365, 'email');
run('INSERT INTO operator_retired VALUES (?, ?)', hashHex('operator old key'), op);
run('INSERT INTO vendor_chain VALUES (?, ?, ?, ?)', VENDOR, VENDOR, '{}', '[]');
run('INSERT INTO accounts (account, created, last_seen, chain) VALUES (?, ?, ?, ?)', op, day, day, Buffer.from('OPERATOR-CHAIN'));
run('INSERT INTO accounts (account, created, last_seen, chain) VALUES (?, ?, ?, ?)', agent, day, day, Buffer.from('AGENT-CHAIN-SEALED'));
run('INSERT INTO chain_dids VALUES (?, ?)', hashHex('operator did'), op);
run('INSERT INTO chain_dids VALUES (?, ?)', hashHex('agent did'), agent);
run('INSERT INTO claims (topic, account, client_id, created, last_used) VALUES (?, ?, ?, ?, ?)', 'm/' + 'ab'.repeat(16), agent, 's' + agent.slice(0, 24), day, day);
run('INSERT INTO messages (id, seq, topic, client_id, account, payload, bytes, expires) VALUES (1, 1, ?, ?, ?, ?, 21, ?)', 'm/' + 'ab'.repeat(16), 's' + agent.slice(0, 24), agent, Buffer.from('MAILBOX-PAYLOAD-BYTES'), day + 7 * 86400);
run('INSERT INTO pool_members VALUES (?, ?, ?, ?)', agent, op, op, day + 86400);
run('INSERT INTO pow_proofs VALUES (?, ?)', agent, day);
run('INSERT INTO vouched VALUES (?, ?)', agent, day + 86400);
run('INSERT INTO pool_sent VALUES (?, ?, 3)', op, 20454);
run('INSERT INTO gifts (code_hash, campaign, months, expires, redeemed) VALUES (?, ?, 6, ?, 1)', hashHex('a gift code'), 'launch', day + 86400 * 30);
run('INSERT INTO gift_campaigns VALUES (?, 1, 1)', 'launch');
// a home group of the owner: its epoch, a row (the entry, never extracted), a door with a GRP code, its supergroup name
const g = 'g/' + 'cd'.repeat(16), d = 'd/' + 'ef'.repeat(16);
run('INSERT INTO accounts (account, created, last_seen, chain) VALUES (?, ?, ?, ?)', owner, day, day, Buffer.from('OWNER-CHAIN'));
run('INSERT INTO chain_dids VALUES (?, ?)', hashHex('owner did'), owner);
run('INSERT INTO homes (topic, owner, created, last_used, epoch, seq, cap, wake) VALUES (?, ?, ?, ?, 1, 1, 8, ?)', g, owner, day, day, Buffer.from('SEALED-WAKE'));
run('INSERT INTO home_epochs VALUES (?, 1, ?, ?, 1, NULL)', g, Buffer.alloc(32, 1), Buffer.alloc(32, 2));
run('INSERT INTO home_rows (topic, seq, lane, payload, bytes, expires) VALUES (?, 1, 0, ?, 17, ?)', g, Buffer.from('GROUP-ROW-PAYLOAD'), day + 14 * 86400);
run('INSERT INTO home_doors (door, topic, exp, cap) VALUES (?, ?, ?, 500)', d, g, day + 86400 * 30);
run('INSERT INTO home_codes VALUES (?, ?, ?, ?)', hashHex('a grp code'), d, 'INVITE', day + 86400 * 30);
run('INSERT INTO home_names (name, owner, topic, slot, slot_exp, members, storage, retention) VALUES (?, ?, ?, ?, ?, 1000, 0, ?)', 'community', owner, g, Buffer.from('{"slot":1}'), day + 86400 * 366, 90 * 86400);
if (r.prepare('SELECT bytes FROM homes').get().bytes === 0) throw new Error('the home_rows trigger charged nothing');
db.close();
process.exit(0);
JS
  # The timer's layout, its modes checked by name: without root the caller owns both directories,
  # so an extract here succeeds whatever DIR's mode is, while sigelo-relay's would fail EACCES
  # without DIR's search bit for others.
  s=$(mktemp -d "$t/scratch.XXXXXX")
  scratch "$s"
  m=$(ls -ld "$s" | cut -c1-10)
  [ "$m" = drwx--x--x ] || die "self-test FAILED: scratch() leaves its directory $m, not drwx--x--x (0711): sigelo-relay must pass through it to x/ and write nothing beside root's state.tgz"
  m=$(ls -ld "$s/x" | cut -c1-10)
  [ "$m" = drwx------ ] || die "self-test FAILED: scratch() makes x/ $m, not drwx------ (0700)"
  DB=$t/relay.db
  extract "$s/x/relay-licences.db" > "$t/out" || die "self-test: the extract failed: $(cat "$t/out")"
  node --input-type=module - "$s/x/relay-licences.db" <<'JS' || die "self-test FAILED (above)"
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const file = process.argv[2], x = new DatabaseSync(file, { readOnly: true }), bad = [];
const h = (s) => createHash('sha256').update(s, 'utf8').digest('hex');
const tables = x.prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name").all().map((t) => t.name).join(' ');
if (tables !== 'accounts chain_dids gift_campaigns gifts home_codes home_doors home_epochs home_names homes licences operator_retired vendor_chain') bad.push(`tables: ${tables}`);
const rows = (sql) => x.prepare(sql).all().map((o) => Object.values(o).join('|')).join(',');
if (rows('SELECT account FROM accounts ORDER BY account') !== [h('operator'), h('group owner')].sort().join(',')) bad.push('accounts: not the operator\'s and the group owner\'s rows alone');
if (rows('SELECT did, account FROM chain_dids ORDER BY did') !== [`${h('operator did')}|${h('operator')}`, `${h('owner did')}|${h('group owner')}`].sort().join(',')) bad.push('chain_dids: not the operator\'s and the group owner\'s rows alone');
for (const t of ['licences', 'operator_retired', 'vendor_chain', 'gifts', 'gift_campaigns', 'homes', 'home_epochs', 'home_doors', 'home_codes', 'home_names']) if (x.prepare(`SELECT count(*) AS n FROM ${t}`).get().n !== 1) bad.push(`${t}: not its one row`);
if (rows('SELECT bytes, keep_bytes FROM homes') !== '0|0') bad.push('homes: the rows\' charge went out with it');
x.close();
const bytes = readFileSync(file);
for (const s of [h('agent'), h('agent did'), 'AGENT-CHAIN-SEALED', 'ab'.repeat(16), 'MAILBOX-PAYLOAD-BYTES', 'GROUP-ROW-PAYLOAD']) if (bytes.includes(s)) bad.push(`the extract holds the agent's or a group row's ${s.slice(0, 24)}`);
if (bad.length) { console.error(bad.join('\n')); process.exit(1); }
JS
  # The push key: copied 0600 beside the extract (as the timer does) and archived 0600, its bytes whole.
  PUSH_KEY=$t/push.key
  (umask 022; echo '{"v":"sigelo-relay-push/0","seal":"self-test"}' > "$PUSH_KEY")
  [ "$(keep_push_key "$s/x")" = push.key ] || die "self-test FAILED: keep_push_key named no push.key"
  m=$(ls -l "$s/x/push.key" | cut -c1-10)
  [ "$m" = -rw------- ] || die "self-test FAILED: the push key's copy is $m, not -rw------- (0600)"
  cmp -s "$PUSH_KEY" "$s/x/push.key" || die "self-test FAILED: the push key's copy differs"
  tar -czf "$s/state.tgz" -C "$s/x" relay-licences.db push.key
  m=$(tar -tvzf "$s/state.tgz" push.key | cut -c1-10)
  [ "$m" = -rw------- ] || die "self-test FAILED: the archive holds the push key $m, not -rw------- (0600)"
  rm "$s/x/push.key"; PUSH_KEY=$t/none
  [ -z "$(keep_push_key "$s/x")" ] && [ ! -e "$s/x/push.key" ] || die "self-test FAILED: keep_push_key without a key file"
  # --restore into a new relay database (its tables made by the relay's code), the extract twice: the
  # second time nothing is replaced (a home table keeps what it has; the rest equal)
  node --input-type=module - "$here" "$t/new.db" <<'JS' || die "self-test: making the restore target failed (above)"
import { pathToFileURL } from 'node:url';
const [, , here, file] = process.argv;
const { openDb } = await import(pathToFileURL(`${here}/db.mjs`));
const { relayPolicy } = await import(pathToFileURL(`${here}/allowance.mjs`));
const { homes } = await import(pathToFileURL(`${here}/home.mjs`));
const db = openDb(file);
const policy = relayPolicy({ db, host: 'relay.example', clock: () => 1767225600 }, { vendor: 'did:sigelo:zF5FYbH5zNLX5pfd7DZUjPirXeAFzLVxrdFyCrnexdpBG', freeQueue: 1 << 20 });
homes({ db, host: 'relay.example', clock: () => 1767225600, policy, sealKey: Buffer.alloc(32, 7) });
db.close();
process.exit(0);
JS
  DB=$t/new.db
  restore "$s/x/relay-licences.db" > "$t/restored" || die "self-test FAILED: --restore: $(cat "$t/restored")"
  restore "$s/x/relay-licences.db" > "$t/restored2" || die "self-test FAILED: --restore again: $(cat "$t/restored2")"
  node --input-type=module - "$t/new.db" <<'JS' || die "self-test FAILED: the restored database (above)"
import { DatabaseSync } from 'node:sqlite';
const db = new DatabaseSync(process.argv[2], { readOnly: true }), bad = [];
const one = (sql) => db.prepare(sql).get();
for (const t of ['licences', 'gifts', 'homes', 'home_epochs', 'home_doors', 'home_codes', 'home_names']) if (one(`SELECT count(*) AS n FROM ${t}`).n !== 1) bad.push(`${t}: not its one row`);
if (one('SELECT count(*) AS n FROM accounts').n !== 2) bad.push('accounts: not the two kept');
if (one('SELECT count(*) AS n FROM home_rows').n !== 0) bad.push('home_rows came back');
const g = one('SELECT seq, bytes, keep_bytes FROM homes');
if (g.seq !== 1 || g.bytes !== 0 || g.keep_bytes !== 0) bad.push(`homes: seq ${g.seq}, bytes ${g.bytes}, keep_bytes ${g.keep_bytes}`);
if (one("SELECT topic FROM home_names WHERE name = 'community'")?.topic !== 'g/' + 'cd'.repeat(16)) bad.push('home_names: the name lost its group');
if (bad.length) { console.error(bad.join('\n')); process.exit(1); }
JS
  echo "backup.sh --self-test: the scratch layout is 0711 with x/ 0700; the extract holds the twelve tables, the licensed operator's and the group owner's rows only, nothing of a mailbox or a group's rows ($(cat "$t/out")); the push key is archived 0600; --restore takes it back twice ($(cat "$t/restored2"))"
}

case ${1:-} in
  --self-test) [ $# -eq 1 ] || die "usage: backup.sh --self-test"; self_test; exit 0 ;;
  --extract) [ $# -eq 2 ] || die "usage: backup.sh --extract FILE"; extract "$2"; exit 0 ;;
  --restore) [ $# -eq 2 ] || die "usage: backup.sh --restore FILE"; restore "$2"; exit 0 ;;
  "") ;;
  *) die "unknown argument: $1" ;;
esac

[ "$(id -u)" = 0 ] || die "run as root (the timer does)"
[ -f "$RECIPIENT_FILE" ] || die "no $RECIPIENT_FILE: server-setup.sh --relay --backup age1… writes it"
R=$(cat "$RECIPIENT_FILE")
getent passwd "$ADMIN" >/dev/null || die "no user $ADMIN: the archives go to its ~/backup"
home=$(getent passwd "$ADMIN" | cut -d: -f6)
OUT=$home/backup
STAMP=$(date -u +%Y%m%dT%H%M%SZ)
umask 077
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
scratch "$tmp" sigelo-relay   # $tmp 0711 root's, $tmp/x 0700 sigelo-relay's (see scratch())
extract "$tmp/x/relay-licences.db"
pk=$(keep_push_key "$tmp/x")
list=""
for p in /etc/sigelo-relay.env "$RECIPIENT_FILE" /etc/letsencrypt /etc/nginx/conf.d/sigelo-relay.conf \
         /etc/systemd/system/sigelo-relay* /etc/systemd/journald@sigelo-relay.conf /etc/systemd/journald.conf.d/00-sigelo.conf \
         /usr/local/sbin/sigelo-relay-* /etc/sudoers.d/sigelo-relay /etc/ssh/sshd_config.d/00-sigelo.conf /etc/nftables.conf \
         /etc/fail2ban/jail.d/sshd.local /etc/fail2ban/jail.d/nginx-limit-req.local /etc/apt/apt.conf.d/20auto-upgrades \
         /etc/apt/apt.conf.d/52sigelo-relay /etc/apt/sources.list.d/nodesource.sources /etc/apt/preferences.d/nodejs \
         /etc/nginx/conf.d/sigelo-push.conf /etc/ntfy/server.yml /var/lib/ntfy/user.db /etc/turnserver.conf /etc/sigelo-turn.secret; do
  if [ -e "$p" ]; then list="$list ${p#/}"; fi
done
# Never the database or anything else of the relay's state directory: it holds the mailboxes.
case $list in *var/lib/sigelo-relay*) die "refused: the list names the relay's state directory" ;; esac
# A file first, then age: sh has no pipefail, and a failed tar in a pipe would still be encrypted.
# shellcheck disable=SC2086
tar -czf "$tmp/state.tgz" -C "$tmp/x" relay-licences.db $pk -C / $list
tar -tzf "$tmp/state.tgz" | grep -qx relay-licences.db || die "the archive lacks relay-licences.db"
[ -z "$pk" ] || tar -tzf "$tmp/state.tgz" | grep -qx push.key || die "the archive lacks push.key"
install -d -m 0700 -o "$ADMIN" -g "$ADMIN" "$OUT"
part=$OUT/.relay-state-$STAMP.tmp
age -r "$R" -o "$part" "$tmp/state.tgz"
chown "$ADMIN:$ADMIN" "$part"; chmod 0600 "$part"
mv "$part" "$OUT/relay-state-$STAMP.tgz.age"
( cd "$OUT" && ls -t relay-state-*.tgz.age | tail -n +8 | xargs -r rm -f )
echo "backup.sh: $OUT/relay-state-$STAMP.tgz.age, $(wc -c < "$OUT/relay-state-$STAMP.tgz.age") bytes: relay-licences.db${pk:+ $pk}$list"
