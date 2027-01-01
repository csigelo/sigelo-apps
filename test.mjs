#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// Every suite of the apps, the relay and the sites, one after the other (a phone runs this too).
//
//   npm ci && npm test      at the root (in a tree that also holds ts/, build it first: cd ts && npm ci && npx tsc)
//   node test.mjs <word>…   only the suites whose name starts with one of the words (and sigelo.io: `site`)
//
// The protocol comes from the registry (`sigelo`, each package's own lockfile). Its repository's
// files (test vectors, the Go verifier) are used where SIGELO_PROTOCOL_DIR names a checkout of
// csigelo/sigelo (CI does); without one, the suites that need them say SKIP, and sigelo.io
// (site/), which publishes them, is not built. Ends `ALL PASS (<n> suites)` or exits 1.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = dirname(fileURLToPath(import.meta.url));
const PROTO = process.env.SIGELO_PROTOCOL_DIR || (existsSync(join(ROOT, 'SPEC.md')) ? ROOT : null);
const env = { ...process.env, npm_config_loglevel: 'warn', npm_config_update_notifier: 'false' };
delete env.SIGELO_IDENTITY; // never the maintainer's live identity (tests make their own)
const ci = 'npm ci --ignore-scripts --no-audit --no-fund --loglevel=error';   // not --silent: a failed install said nothing in CI (2026-12-03)
const last = (re) => (out) => re.test(out.trimEnd().split('\n').at(-1) ?? '');

// [name, directory, command, the output's test]
const SUITES = [
  // installs first: the contact, agent and page suites run the relay in process (relay/server.mjs), and
  // contact's test-carrier.mjs loads the MCP contact tools through apps/agent's install, its transfer
  // tests sigelo-transfer beside it
  ['install: relay, transfer, contact, agent', '.', `(cd relay && ${ci}) && (cd apps/transfer && ${ci}) && (cd apps/contact && ${ci}) && (cd apps/agent && ${ci})`, () => true],
  ['transfer: loopback data channel', 'apps/transfer', `${ci} && npm test`, last(/^ALL PASS/)],
  ['contact: tests and fixtures', 'apps/contact', `${ci} && npm test && node gen-invite.mjs --check && node gen-envelope.mjs --check && node gen-carrier.mjs --check && node gen-short.mjs --check && node gen-device.mjs --check && node gen-sync.mjs --check && node gen-vault.mjs --check && node gen-domains.mjs --check`, () => true],
  ['agent CLI (apps/agent)', 'apps/agent', `${ci} && npm test`, (o) => ['identity', 'contact', 'ui', 'watch', 'enrol'].every((f) => new RegExp(`^ALL PASS test-${f}\\.ts `, 'm').test(o)) && last(/^ALL PASS/)(o)],
  ['keeper (apps/keeper)', 'apps/keeper', `${ci} && npm test`, (o) => /^ALL PASS$/m.test(o)],
  ['mcp server', 'apps/integrations/mcp', `${ci} && npm test`, (o) => /ALL PASS/.test(o)],
  ['key agent', 'apps/keyagent', `${ci} && node test.mjs`, last(/^ALL PASS keyagent/)],
  ['recovery kit', 'apps/kit', 'sh test/run.sh', (o) => !/^FAIL/m.test(o)],
  ...['a2a', 'pap', 'web-bot-auth', 'chatwoot'].map((d) => [`integrations: ${d}`, `apps/integrations/${d}`, `${ci} && node test.mjs`, (o) => /^ALL PASS/m.test(o)]),
  ['plugins: the bundles are what the sources build', 'apps/plugins', `${ci} && node build.mjs --check`, () => true],
  ['web app: vendored files, page, shell', '.', 'node apps/web/copy.mjs && node apps/web/copy.mjs --check && node apps/web/test-web.mjs && node apps/web/test-perf.mjs && node apps/web/test-group-files.mjs && node apps/web/test-shell.mjs', (o) => !/^FAIL/m.test(o)],
  ['desktop: the Tauri project checked (its build is desktop.yml\'s)', '.', 'node apps/desktop/test-desktop.mjs', last(/^ALL PASS/)],
  ['android: the page into the assets, the project checked', '.', 'node apps/android/assets.mjs && node apps/android/check.mjs', (o) => !/^FAIL/m.test(o)],
  ['relay: tests', 'relay', 'npm test && node test/allowance.mjs', last(/^ALL PASS/)],
  ['relay: nginx allowlist, deploy, backup, the broker\'s lineage, stats chart', 'relay', 'sh deploy/sigelo-relay-apply --self-test >/dev/null && sh deploy/sigelo-relay-apply --check deploy/nginx.conf >/dev/null && sh deploy/test-deploy.sh | tail -1 && sh deploy/backup.sh --self-test >/dev/null && sh deploy/cert-lineage.sh --self-test >/dev/null && node deploy/stats-chart.mjs --self-test >/dev/null', last(/^ALL PASS/)],
  ['relay: sigelo.ai build and tests', 'relay', 'node site/build.mjs >/dev/null && node site/test.mjs', last(/^ALL PASS/)],
  ['sigelo.io deploy: sudo rules, the watchdog', '.', 'sh site/deploy/server-setup.sh --self-test >/dev/null && sh site/deploy/watch.sh --self-test', last(/^ALL PASS/)],
  ['licences (release/licence.mjs)', '.', `node ${existsSync(join(ROOT, 'release', 'licence.mjs')) ? 'release/licence.mjs' : 'MISSING'}`, last(/^ALL PASS/)],
  ['word budgets', '.', 'node tools/docs-test/check-budgets.mjs', (o) => /^ALL PASS/m.test(o)],
];

const only = process.argv.slice(2);
const picked = (name) => only.length === 0 || only.some((w) => name.startsWith(w));
let n = 0;
const fail = [];
for (const [name, dir, cmd, good] of SUITES.filter(([name]) => picked(name))) {
  const t0 = Date.now();
  const r = spawnSync('sh', ['-c', cmd], { cwd: join(ROOT, dir), env, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`, s = ((Date.now() - t0) / 1000).toFixed(0);
  const skips = (out.match(/^SKIP\b.*$/gm) ?? []).length;
  // the verdict reads stdout: npm's notices go to stderr
  if (r.status === 0 && good(r.stdout ?? '')) { n++; console.log(`ok   ${name} (${s} s${skips ? `, ${skips} SKIP` : ''})`); }
  else {
    // the suite's own FAIL lines first: the tail below is often a child's stderr (the 1624 s agent run printed only that)
    const fails = (r.stdout ?? '').split('\n').filter((l) => /^\s*FAIL\b/.test(l)).slice(0, 20);
    fail.push(name); console.log(`FAIL ${name} (exit ${r.status}, ${s} s)\n${[...fails, ...out.trimEnd().split('\n').slice(-15)].map((l) => `     ${l}`).join('\n')}`);
  }
}
if (!picked('site')) { /* not asked for */ }
else if (PROTO && existsSync(join(PROTO, 'SPEC.md'))) {
  const r = spawnSync('sh', ['-c', 'node site/build.mjs >/dev/null && node site/test/run.mjs'], { cwd: ROOT, env: { ...env, SIGELO_PROTOCOL_DIR: PROTO }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const out = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (r.status === 0 && last(/^ALL PASS/)(r.stdout ?? '')) { n++; console.log('ok   sigelo.io: build and tests'); } else { fail.push('sigelo.io'); console.log(`FAIL sigelo.io: build and tests\n${out.trimEnd().split('\n').slice(-15).map((l) => `     ${l}`).join('\n')}`); }
} else console.log('SKIP sigelo.io: build and tests (it publishes the protocol\'s files: SIGELO_PROTOCOL_DIR=<a checkout of csigelo/sigelo>)');
if (fail.length) { console.log(`FAIL ${fail.length} of ${n + fail.length} suites: ${fail.join('; ')}`); process.exit(1); }
console.log(`ALL PASS (${n} suites)`);
