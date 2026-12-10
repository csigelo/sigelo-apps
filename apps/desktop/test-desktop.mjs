#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
// The desktop project's own checks, without building it (the build is CI's, .github/workflows/desktop.yml):
//   1. one version: the agent's package.json (tauri.conf.json reads it), package.json and both Cargo.toml files;
//   2. the ACL: the page (http://127.0.0.1:*) may call the bridge alone, the splash start and why; build.rs names those three;
//   3. the updater off (no plugin, no updater artifacts, no key); Node pinned (node.json), the agent a resource;
//   4. what the window injects exists and has no import; ui.js finds it (sigeloDesktop, kind tauri);
//   5. the workflow: three systems, their bundles, artifacts and SHA256SUMS, no release step, no secret, every action
//      pinned by its commit; every path it uses exists (release/publish.sh workflow_paths, where this tree has it), and
//      the apps export carries it (APPS_PATHS);
//   6. the README in its word budget (tools/docs-test/budgets.json);
//   7. core's `cargo test`, where cargo is installed (else SKIP; CI runs it).
//   node apps/desktop/test-desktop.mjs   → ALL PASS (n)
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { check as nodeCheck } from './fetch-node.mjs';

const HERE = dirname(fileURLToPath(import.meta.url)), REPO = join(HERE, '..', '..');
const read = (...p) => readFileSync(join(...p), 'utf8'), json = (...p) => JSON.parse(read(...p));
let count = 0, skips = '';
const fails = [];
const ok = (cond, what) => { count++; if (!cond) fails.push(what); };

// 1. One version.
const conf = json(HERE, 'src-tauri', 'tauri.conf.json'), agentV = json(REPO, 'apps', 'agent', 'package.json').version;
const cargoV = (p) => /^version = "([^"]+)"/m.exec(read(p))?.[1];
const versions = [json(HERE, 'package.json').version, cargoV(join(HERE, 'src-tauri', 'Cargo.toml')), cargoV(join(HERE, 'core', 'Cargo.toml'))];
ok(conf.version === '../../agent/package.json' && versions.every((v) => v === agentV), `one version: tauri.conf.json reads the agent's (${agentV}); package.json and both Cargo.toml say it (${versions})`);
ok(conf.identifier === 'io.sigelo.desktop' && conf.productName === 'Sigelo' && conf.app.withGlobalTauri === false && conf.app.windows.length === 0 && conf.build.frontendDist === '../splash',
  'tauri.conf.json: io.sigelo.desktop, Sigelo, no global __TAURI__, the window made in lib.rs (its handlers), the splash as the app\'s own page');

// 2. The ACL.
const cap = (n) => json(HERE, 'src-tauri', 'capabilities', `${n}.json`);
const page = cap('page'), splash = cap('splash');
ok(JSON.stringify(page.remote) === '{"urls":["http://127.0.0.1:*"]}' && JSON.stringify(page.permissions) === '["allow-bridge"]' && JSON.stringify(page.windows) === '["main"]',
  'capabilities/page.json: the page\'s origin (http://127.0.0.1:*) may call the bridge, nothing else (no plugin command)');
ok(splash.remote === undefined && JSON.stringify(splash.permissions) === '["allow-start","allow-why"]', 'capabilities/splash.json: the app\'s own page: start and why');
const build = read(HERE, 'src-tauri', 'build.rs'), lib = read(HERE, 'src-tauri', 'src', 'lib.rs');
ok(/commands\(&\["start", "why", "bridge"\]\)/.test(build) && /generate_handler!\[start, why, bridge\]/.test(lib), 'build.rs\'s app manifest and lib.rs\'s handler: start, why, bridge');
ok(!/withGlobalTauri"\s*:\s*true/.test(read(HERE, 'src-tauri', 'tauri.conf.json')) && !/tauri-plugin-(shell|fs|dialog|http)\b/.test(read(HERE, 'src-tauri', 'Cargo.toml')),
  'no shell, fs, dialog or http plugin: the page reaches the system through the bridge\'s ops only');

// 3. Updater off; Node and the agent.
const cargo = read(HERE, 'src-tauri', 'Cargo.toml');
ok(!/tauri-plugin-updater/.test(cargo) && conf.bundle.createUpdaterArtifacts === false && conf.plugins?.updater?.pubkey === '',
  'the updater: configured, off (no plugin in Cargo.toml, no updater artifacts, no key until the release holds one)');
ok(JSON.stringify(conf.bundle.externalBin) === '["binaries/node"]' && JSON.stringify(conf.bundle.resources) === '{"agent/":"agent/"}' && nodeCheck().length === 0,
  `Node beside the app (externalBin binaries/node-<triple>, node.json pinned: ${nodeCheck().join('; ') || 'ok'}), the agent a resource (agent/)`);
ok(lib.includes('join("agent").join("node_modules").join("sigelo-agent").join("dist").join("cli.js")') && read(HERE, 'stage-agent.mjs').includes("'sigelo-agent', 'dist', 'cli.js'"),
  'the app runs the agent where stage-agent.mjs puts it (agent/node_modules/sigelo-agent/dist/cli.js)');
ok(conf.bundle.macOS?.signingIdentity === '-' && existsSync(join(HERE, 'src-tauri', 'Info.plist')) && /NSMicrophoneUsageDescription/.test(read(HERE, 'src-tauri', 'Info.plist')),
  'macOS: an ad-hoc signature (Apple silicon runs nothing unsigned), no notarisation; the microphone and camera said why (Info.plist)');

// 4. What the window injects, and ui.js's side.
const plat = read(REPO, 'apps', 'web', 'platform-tauri.mjs'), ui = read(REPO, 'apps', 'agent', 'ui.js');
ok(lib.includes('include_str!("../../../web/platform-tauri.mjs")') && !/^\s*import\b/m.test(plat) && /^export function install\(g\)/m.test(plat),
  'lib.rs injects apps/web/platform-tauri.mjs (no import in it; install(globalThis) last)');
ok(/globalThis\.sigeloDesktop\?\.kind === 'tauri'/.test(ui) && /DESK \? \(o\) => DESK\.notify\(o\)/.test(ui) && /DESK\?\.onOpen\?\./.test(ui) && /DESK\.status\(/.test(ui),
  'ui.js: the desktop found by sigeloDesktop.kind; its notify, its tap (onOpen) and the tray\'s line (status)');

// 5. The workflow.
const wfPath = join(REPO, '.github', 'workflows', 'desktop.yml'), wf = existsSync(wfPath) ? read(wfPath) : '';
const uses = [...wf.matchAll(/uses:\s*(\S+)/g)].map((m) => m[1]);
ok(wf && ['x86_64-unknown-linux-gnu', 'x86_64-pc-windows-msvc', 'aarch64-apple-darwin'].every((t) => wf.includes(`target: ${t}`)) && /bundles: 'appimage,deb'/.test(wf) && /bundles: 'nsis,msi'/.test(wf) && /bundles: 'dmg'/.test(wf),
  'desktop.yml: Linux (AppImage, .deb), Windows (.exe, .msi), macOS on Apple silicon (.dmg)');
ok(/upload-artifact@/.test(wf) && /node apps\/desktop\/sums\.mjs/.test(wf) && !/release|secrets\.|contents: write|id-token/.test(wf.replace(/^#.*$/gm, '').replace(/--release|\/release\//g, '')),
  'desktop.yml: artifacts with SHA256SUMS; no release step, no secret, read-only');
ok(uses.length > 0 && uses.every((u) => /@[0-9a-f]{40}$/.test(u)), `desktop.yml: every action pinned by its commit (${uses.filter((u) => !/@[0-9a-f]{40}$/.test(u))})`);
const pub = join(REPO, 'release', 'publish.sh');
if (existsSync(pub)) {
  const sh = read(pub), fn = /\nworkflow_paths\(\) \{\n  node -e '([\s\S]*?)' "\$1"\n\}/.exec(sh)?.[1];
  const tmp = mkdtempSync(join(tmpdir(), 'sigelo-wfp-')), f = join(tmp, 'wfp.cjs');
  writeFileSync(f, `process.argv.splice(1, 0, ${JSON.stringify(f)});\n${fn ?? 'process.exit(3)'}`);
  const r = spawnSync(process.execPath, [f, REPO], { encoding: 'utf8' });
  rmSync(tmp, { recursive: true, force: true });
  ok(fn && r.status === 0, `release/publish.sh workflow_paths: every path the workflows use exists (${(r.stderr || r.stdout).trim().slice(0, 400)})`);
  const apps = /^APPS_PATHS="([^"]+)"/m.exec(sh)?.[1].split(/\s+/) ?? [];
  ok(apps.includes('apps') && apps.includes('.github/workflows/desktop.yml'), 'release/publish.sh APPS_PATHS: the apps repository carries apps/desktop and desktop.yml');
} else skips += ', SKIP publish.sh (not in this tree)';

// 6. The README in its budget.
const budgets = json(REPO, 'tools', 'docs-test', 'budgets.json'), budget = budgets['apps/desktop/README.md'];
const words = read(HERE, 'README.md').split(/[ \t\n\r\f\v]+/).filter(Boolean).length;   // as check-budgets.mjs counts
ok(Number.isInteger(budget) && words <= budget, `README.md: ${words} words, budget ${budget} (tools/docs-test/budgets.json)`);

// 7. core's own tests.
const cargoOk = spawnSync('cargo', ['--version'], { encoding: 'utf8' }).status === 0;
if (cargoOk) {
  const r = spawnSync('cargo', ['test', '--locked', '--quiet'], { cwd: join(HERE, 'core'), encoding: 'utf8' });
  ok(r.status === 0 && /test result: ok\. \d+ passed/.test(r.stdout), `core: cargo test (${(r.stdout + r.stderr).trim().split('\n').filter((l) => /test result|error/.test(l)).join(' | ').slice(0, 300)})`);
} else skips += ', SKIP core cargo test (no cargo here)';

for (const f of fails) console.log(`FAIL ${f}`);
if (fails.length) { console.log(`${fails.length} FAILED, ${count - fails.length} passed`); process.exit(1); }
console.log(`ALL PASS (${count})${skips}`);
