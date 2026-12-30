// SPDX-License-Identifier: AGPL-3.0-only
// The vault at the relay (multi-device M4, design §4, §5): the parked copy of the device list, the records and the sealed
// snapshot, as SGV1 parts (device.mjs) on a mailbox topic V_j claims. Off by default: the seat refreshes it only once the
// human turned on "Keep a sealed copy of my devices and contacts at the relay" (Settings → Devices; device vault on).
// The relay learns its size and when it was refreshed; it reads nothing. Without it, a restore needs another device online.
//
//   readerIdentity({ K, recovery, attestation?, issuer? })  V_j's identity file: worker VAULT_I of K_j, rotation 0;
//                                   attested by the operator for VAULT_DAYS at a refresh (a restore reads unattested)
//   await readVault(carrier, { relay, topic, quietMs, waitMs, before?, claim?, consume? })  V_j's carrier: the topic claimed (again),
//                                   what is queued on it read and acknowledged (the relay deletes it), → [Uint8Array]. before:
//                                   a copy's seq, whose parts alone stay unacknowledged; claim false: the writes found it live
//   await publishVault(carrier, { relay, topic, parts })   any logged-in identity writes the parts, up to the first
//                                   refusal → [refusal]
//   await refreshVault({ seat, reader, relay, topic, parts })  the refresh: the seat publishes the new parts first; only
//                                   once the relay took every one does V_j log in (renewing its attestation) and take the
//                                   older copies. A refused write leaves the old copy whole: one copy stays either way
//   await probeVault(reader, { relay, topic, R })  a seat new to its epoch: the highest seq of the copies there, read, not taken
//   refreshDue(st, { now, hash })   the rule: on a change at most hourly (VAULT_MIN_S), at least daily (VAULT_MAX_S)
//   repostDue(kept, now)            a keep device: the seat silent KEEP_SILENCE_S, its copy reposted at most every KEEP_REPOST_S
//   VAULT_SAYS                      the one sentence under the switch
//   vaultPro(carrier)               the relay's word at this identity's last login: true (Pro), false (free), null (untold).
//                                   The relay writes the copy only for an account on a Pro licence (vault_pro, relay/allowance.mjs);
//                                   V_j reads it whatever the tier, so a copy written before a licence lapsed restores until it expires
//   VAULT_NEEDS_PRO, pausedUntil(st)  the switch's sentence without Pro; the day a paused copy expires (unix seconds)
// A restore's read leaves the copy (consume false): a restore that stops short (it offers add or take, or refuses) can run
// again; the seat it takes writes a new one at once and so drops the old; a seat that lives writes one within the hour of
// the list's change (the device added) and at least daily.
import { VAULT_I, VAULT_TOPIC, readVaultHeader, sealedSeq } from './device.mjs';
import { workerIdentity } from './enrol.mjs';
import { fail } from './kdf.mjs';

export const VAULT_MIN_S = 3600, VAULT_MAX_S = 86400, KEEP_SILENCE_S = 86400, KEEP_REPOST_S = 7 * 86400;
export const VAULT_LOCAL_V = 'sigelo-vault-local/1';
export const VAULT_SWITCH = 'Keep a sealed copy of my devices and contacts at the relay';
export const VAULT_SAYS = 'The relay learns only its size and when it was refreshed; without it, restoring from your words needs another of your devices online.';
export const VAULT_NEEDS_PRO = 'Needs a Pro licence on the relay';
// How long the relay keeps a part written under Pro (relay/allowance.mjs TIERS.pro.retentionDays).
export const VAULT_KEEP_DAYS = 90;
export const vaultPro = (carrier) => { const t = carrier?.groupTier?.tier; return t === 'pro' ? true : t === 'free' ? false : null; };
/** A copy kept while the licence lapsed: the last refresh plus VAULT_KEEP_DAYS, or null (none written). */
export const pausedUntil = (st) => (Number.isSafeInteger(st?.at) ? st.at + VAULT_KEEP_DAYS * 86400 : null);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const QUIET_MS = 1500, WAIT_MS = 15000;

/** V_j's identity file (worker VAULT_I of K_j): attestation and issuer when the seat refreshes, none for a restore's read. */
export function readerIdentity({ K, recovery, attestation, issuer }) {
  return workerIdentity({ K, i: VAULT_I, n: 0, recovery, attestation, issuer });
}

/**
 * V_j's read: its carrier (an identity of V_j) at relay, the topic claimed, everything queued on it taken until quietMs
 * pass with nothing new (at most waitMs). → the parts read, in the relay's order. Acknowledged: the relay deletes them.
 * before (a refresh): a part of copy `before` is left unacknowledged, so the relay keeps it; every other part goes, older
 * copies and any with a higher seq (only the seat writes copies, in rising seq: a higher one is not the seat's). claim false (after the refresh's writes, which found the claim live):
 * the queue a login brings is read without subscribing again. consume false (a restore's read): nothing is acknowledged, so
 * the copy stays whole whatever the restore decides; the seat it takes drops the older copies at its first refresh.
 */
export async function readVault(carrier, { relay, topic, quietMs = QUIET_MS, waitMs = WAIT_MS, before, claim = true, consume = true }) {
  if (!VAULT_TOPIC.test(topic)) fail('device_vault', 'topic: m/ and 32 hex');
  const got = [], keep = (b) => { try { return before !== undefined && readVaultHeader(b).seq === before; } catch { return false; } };
  let last = Date.now();
  await carrier.home(relay, async (h) => {
    if (claim) await h.claim([topic]);
    const start = Date.now();
    last = Math.max(last, start);
    while (Date.now() - last < quietMs && Date.now() - start < waitMs) await sleep(100);
  }, { inbox: [topic], onInbox: (t, bytes) => {
    if (t !== topic) return;
    if (keep(bytes)) return false;
    got.push(Uint8Array.from(bytes)); last = Date.now();
    if (!consume) return false;
  } });
  return got;
}

/** The parts written to topic by this carrier's identity (any logged-in one may write to a mailbox). → the relay's refusals ([] when all went). */
export async function publishVault(carrier, { relay, topic, parts }) {
  if (!VAULT_TOPIC.test(topic)) fail('device_vault', 'topic: m/ and 32 hex');
  const refused = [];
  await carrier.home(relay, async (h) => { for (const p of parts) { const r = await h.publish(topic, p); if (r) { refused.push(r); return; } } });
  return refused;
}

/**
 * One refresh: the seat publishes the new parts (all of one seq); only once the relay accepted every one does V_j (reader)
 * log in and take the older copies, so a refused write (vault_pro: a licence lapsed since the login; a quota) leaves the
 * old copy whole. A first refresh, or one after the claim lapsed (no_reader): V_j claims, then the seat writes again. Any
 * refusal is thrown (vault_pro, device_vault_publish). → { dropped }: the older parts taken.
 */
export async function refreshVault({ seat, reader, relay, topic, parts, quietMs, waitMs = 5000 }) {
  if (!Array.isArray(parts) || parts.length === 0) fail('device_vault', 'no parts');
  const { seq } = readVaultHeader(parts[0]), o = { relay, topic, quietMs: quietMs ?? 800, waitMs };
  let r = await publishVault(seat, { relay, topic, parts });
  if (r.length && r[0].code === 'no_reader') {
    await readVault(reader, { ...o, before: seq });
    r = await publishVault(seat, { relay, topic, parts });
  }
  if (r.some((x) => x.code === 'vault_pro')) fail('vault_pro', VAULT_NEEDS_PRO);
  if (r.length) fail('device_vault_publish', `the relay refused the copy: ${r.map((x) => x.code).join(', ')}`);
  const old = await readVault(reader, { ...o, before: seq, claim: false });
  return { dropped: old.length };
}

/**
 * A seat new to its epoch (the seat moved here: given, taken, failed over): the copies at the relay read as V_j, none taken.
 * → the highest seq sealed under R there (0: none), so the switch (a copy there: on) and the counter move with the seat and
 * its next copy is the newest (a keep device keeps only a higher seq).
 */
export async function probeVault(reader, { relay, topic, R, quietMs = 800, waitMs = 5000 }) {
  return sealedSeq(await readVault(reader, { relay, topic, quietMs, waitMs, consume: false }), R);
}
/** Whether the seat refreshes now: never refreshed, a day since, or the copy's content changed (hash) and an hour since. */
export function refreshDue(st, { now, hash }) {
  if (!st?.on) return false;
  if (!Number.isSafeInteger(st.at)) return true;
  return now - st.at >= VAULT_MAX_S || (hash !== st.hash && now - st.at >= VAULT_MIN_S);
}

/** A keep device reposts its copy when the seat has been silent a day and its last repost is a week old (so at most two copies wait). */
export function repostDue(kept, now, { silence = KEEP_SILENCE_S, every = KEEP_REPOST_S } = {}) {
  return Array.isArray(kept?.parts) && kept.parts.length > 0 && Number.isSafeInteger(kept.heard) && now - kept.heard >= silence && now - (kept.posted ?? 0) >= every;
}
