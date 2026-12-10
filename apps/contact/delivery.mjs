// SPDX-License-Identifier: AGPL-3.0-only
// Delivery of digital goods (design/market.md §7 "released", "delivered"): pure code, no I/O.
//
// Two ways out, the seller's choice (settle.mjs settings `ahead`):
//   file   at payment the file itself goes over the file lane (sigelo-file/0, ≤ 8 MiB, file.mjs), else as a transfer.
//   key    at signing the file goes ahead sealed (XChaCha20-Poly1305 under a fresh 32-byte key, nonce first; its name
//          with ".sealed"); at payment only the key goes, in the release line. The buyer opens it with the key and keeps
//          the plain file beside the sealed one.
// Either way the buyer's app checks SHA-256 of the plain bytes against the agreement's deliverable: equal is delivered,
// else missed (agreement.mjs).
import { xchacha20poly1305 } from '@noble/ciphers/chacha.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, concatBytes, hexToBytes, randomBytes } from '@noble/hashes/utils.js';
import { MAX_FILE } from './file.mjs';
import { fail } from './kdf.mjs';

export const SEALED_EXT = '.sealed', NONCE = 24, KEY_HEX = /^[0-9a-f]{64}$/;
/** The largest file the file lane carries; past it, a transfer (transfer-node.mjs), or the release waits for one. */
export const FILE_LANE_MAX = MAX_FILE;
export const shaOf = (b) => bytesToHex(sha256(b));

/** A file sealed for sending ahead: → { key (hex), sealed (nonce ‖ ciphertext), sha256 of the sealed bytes }. */
export function seal(bytes, key = randomBytes(32), nonce = randomBytes(NONCE)) {
  const sealed = concatBytes(nonce, xchacha20poly1305(key, nonce).encrypt(bytes));
  return { key: bytesToHex(key), sealed, sealed_sha256: shaOf(sealed) };
}
/** The plain file out of a sealed one with its key, or throws market_delivery (a wrong key, altered bytes). */
export function open(sealed, keyHex) {
  if (!KEY_HEX.test(String(keyHex)) || !(sealed instanceof Uint8Array) || sealed.length < NONCE + 16) fail('market_delivery', 'a sealed file and its key');
  try { return xchacha20poly1305(hexToBytes(keyHex), sealed.subarray(0, NONCE)).decrypt(sealed.subarray(NONCE)); } catch { return fail('market_delivery', 'the key does not open this file'); }
}
/** Whether bytes are what the agreement promised: their SHA-256 and size. */
export const matches = (deliverable, bytes) => deliverable?.sha256 === shaOf(bytes) && deliverable.size === bytes.length;
/** How a file of this size goes: 'file' (the lane) or 'transfer'. */
export const laneOf = (size) => (size <= FILE_LANE_MAX ? 'file' : 'transfer');
