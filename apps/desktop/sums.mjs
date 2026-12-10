#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// SHA256SUMS for the files of a directory (not recursive; SHA256SUMS itself left out), in sha256sum's format,
// sorted by name: the unsigned desktop builds are checked by it (`sha256sum -c SHA256SUMS`).
//
//   node sums.mjs <dir>
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
if (!dir) { console.error('usage: node sums.mjs <dir>'); process.exit(2); }
const names = readdirSync(dir).filter((f) => f !== 'SHA256SUMS' && statSync(join(dir, f)).isFile()).sort();
if (!names.length) { console.error(`sums: no file in ${dir}`); process.exit(1); }
const text = names.map((f) => `${createHash('sha256').update(readFileSync(join(dir, f))).digest('hex')}  ${f}\n`).join('');
writeFileSync(join(dir, 'SHA256SUMS'), text);
process.stdout.write(text);
