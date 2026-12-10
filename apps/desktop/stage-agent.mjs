#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The agent the desktop app carries (src-tauri/agent/, Tauri's resources): sigelo-agent and sigelo-contact packed
// from this tree (each `npm pack`: the agent's prepack builds dist/), plus the protocol (ts/) where this tree has it,
// installed into src-tauri/agent/node_modules with their dependencies from npm, no install scripts. The app runs
// <its node> agent/node_modules/sigelo-agent/dist/cli.js ui --app.
//
//   node stage-agent.mjs        after `npm ci` in apps/contact and apps/agent (and ts/, built, where it exists)
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url)), REPO = join(HERE, '..', '..');
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const run = (args, cwd) => execFileSync(npm, args, { cwd, stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8', shell: process.platform === 'win32' });
const packs = mkdtempSync(join(tmpdir(), 'sigelo-stage-'));
try {
  const dirs = [join(REPO, 'ts'), join(REPO, 'apps', 'contact'), join(REPO, 'apps', 'agent')].filter((d) => existsSync(join(d, 'package.json')));
  for (const d of dirs) run(['pack', '--pack-destination', packs, '--silent'], d);
  const tgz = readdirSync(packs).filter((f) => f.endsWith('.tgz')).map((f) => join(packs, f));
  if (!tgz.some((f) => /sigelo-agent-[\d.]+\.tgz$/.test(f))) throw new Error('npm pack made no sigelo-agent tarball');
  const out = join(HERE, 'src-tauri', 'agent');
  rmSync(join(out, 'node_modules'), { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  run(['install', '--prefix', out, '--omit=dev', '--ignore-scripts', '--no-save', '--no-package-lock', '--no-audit', '--no-fund', '--install-links', ...tgz], out);
  const cli = join(out, 'node_modules', 'sigelo-agent', 'dist', 'cli.js');
  if (!existsSync(cli)) throw new Error(`no ${cli} after the install`);
  rmSync(join(out, 'package.json'), { force: true });
  console.log(`ok the agent staged: ${cli}`);
} finally { rmSync(packs, { recursive: true, force: true }); }
