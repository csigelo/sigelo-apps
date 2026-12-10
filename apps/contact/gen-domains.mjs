// SPDX-License-Identifier: AGPL-3.0-only
// Writes ui.js's DOMAINS block from domains.mjs (uiBlock), as the other gen-*.mjs write their fixtures.
//   node gen-domains.mjs           write the block into apps/agent/ui.js
//   node gen-domains.mjs --check   exit 1 when the block differs from the module
import { readFileSync, writeFileSync } from 'node:fs';
import { UI_BLOCK_RE, uiBlock } from './domains.mjs';

const file = new URL('../agent/ui.js', import.meta.url), text = readFileSync(file, 'utf8'), now = text.match(UI_BLOCK_RE)?.[0];
if (!now) { console.error('apps/agent/ui.js: no DOMAINS block'); process.exit(1); }
if (!process.argv.includes('--check')) { writeFileSync(file, text.replace(UI_BLOCK_RE, () => uiBlock())); console.log('apps/agent/ui.js: DOMAINS block written'); }
else if (now !== uiBlock()) { console.error('apps/agent/ui.js: the DOMAINS block differs from apps/contact/domains.mjs (node apps/contact/gen-domains.mjs)'); process.exit(1); }
else console.log('apps/agent/ui.js: the DOMAINS block is domains.mjs\'s');
