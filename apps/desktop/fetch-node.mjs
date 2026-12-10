#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The Node the desktop app carries: node.json's archive for a target, its SHA-256 checked, its `node` (node.exe)
// as src-tauri/binaries/node-<triple>[.exe] (Tauri's externalBin naming) and its LICENSE beside the agent.
//
//   node fetch-node.mjs [--target <rust triple>]   default: this machine's
//   node fetch-node.mjs --check                    node.json's shape only (no download)
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const N = JSON.parse(readFileSync(join(HERE, 'node.json'), 'utf8'));
const HOSTS = { 'linux x64': 'x86_64-unknown-linux-gnu', 'linux arm64': 'aarch64-unknown-linux-gnu', 'darwin arm64': 'aarch64-apple-darwin', 'darwin x64': 'x86_64-apple-darwin', 'win32 x64': 'x86_64-pc-windows-msvc', 'win32 arm64': 'aarch64-pc-windows-msvc' };
const die = (m) => { console.error(`fetch-node: ${m}`); process.exit(1); };

/** node.json: a version, and for each triple an archive of that version with a 64-hex sum. → [problems] */
export function check(n = N) {
  const bad = [];
  if (!/^\d+\.\d+\.\d+$/.test(n.version ?? '')) bad.push('version');
  for (const t of Object.values(HOSTS)) {
    const a = n.archives?.[t];
    if (!a) { bad.push(`${t}: missing`); continue; }
    if (!a.file?.startsWith(`node-v${n.version}-`) || !/\.(tar\.xz|tar\.gz|zip)$/.test(a.file)) bad.push(`${t}: file ${a.file}`);
    if (!/^[0-9a-f]{64}$/.test(a.sha256 ?? '')) bad.push(`${t}: sha256`);
  }
  return bad;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args[0] === '--check') { const b = check(); if (b.length) die(b.join('; ')); console.log(`ok node.json: node ${N.version}, ${Object.keys(N.archives).length} archives`); process.exit(0); }
  const target = args[0] === '--target' ? args[1] : HOSTS[`${process.platform} ${process.arch}`];
  const a = N.archives[target ?? ''];
  if (!a) die(`no archive for ${target ?? `${process.platform} ${process.arch}`}: one of ${Object.keys(N.archives).join(', ')}`);
  const tmp = mkdtempSync(join(tmpdir(), 'sigelo-node-'));
  try {
    const url = `https://nodejs.org/dist/v${N.version}/${a.file}`;
    const r = await fetch(url);
    if (!r.ok) die(`${url}: HTTP ${r.status}`);
    const bytes = Buffer.from(await r.arrayBuffer()), sum = createHash('sha256').update(bytes).digest('hex');
    if (sum !== a.sha256) die(`${a.file}: SHA-256 ${sum}, node.json says ${a.sha256}`);
    const arc = join(tmp, a.file), top = a.file.replace(/\.(tar\.xz|tar\.gz|zip)$/, ''), win = target.includes('windows');
    writeFileSync(arc, bytes);
    const inner = win ? `${top}/node.exe` : `${top}/bin/node`;
    // Windows: its own bsdtar (System32), which reads a zip; Git Bash's GNU tar, first on PATH there, does not.
    const tar = process.platform === 'win32' ? join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'tar.exe') : 'tar';
    execFileSync(tar, ['-xf', arc, '-C', tmp, inner, `${top}/LICENSE`], { stdio: 'inherit' });
    const bin = join(HERE, 'src-tauri', 'binaries'), out = join(bin, `node-${target}${win ? '.exe' : ''}`);
    mkdirSync(bin, { recursive: true });
    copyFileSync(join(tmp, inner), out);
    if (!win) chmodSync(out, 0o755);
    const agent = join(HERE, 'src-tauri', 'agent');
    mkdirSync(agent, { recursive: true });
    copyFileSync(join(tmp, top, 'LICENSE'), join(agent, 'NODE-LICENSE'));
    console.log(`ok node ${N.version} for ${target}: ${out} (archive SHA-256 ${sum})`);
  } finally { if (existsSync(tmp)) rmSync(tmp, { recursive: true, force: true }); }
}
