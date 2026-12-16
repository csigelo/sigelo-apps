// SPDX-License-Identifier: AGPL-3.0-only
// Second audit, progress-line scrubber: a path with a space in it (the common "~/My Documents/…", a project folder
// named "work with spaces") kept everything after the first space: scrub()'s path rule stops at whitespace and the rest
// ("projects/sigelo/apps/x.ts") has no leading / so it was left as it was. design/progress.md §1 says "a path its last part".
// Reaches: ACP titles, a subagent's description, a plan entry, a Grep pattern, a thought's first line.
//   node apps/agent/test-audit2.ts
import { done, ok } from './test-helpers.ts';
import { planOf, progressStep, scrub } from './sigelo-agent-host.ts';

const P = '/home/someone/work with spaces/sigelo/apps/agent/sigelo-agent-host.ts';
ok('scrub: a path with a space: its last part only', scrub(`Edit ${P}`) === 'Edit sigelo-agent-host.ts', scrub(`Edit ${P}`));
ok('scrub: ~/Secret Plans/merger-2027/notes.md: notes.md only', scrub('Read ~/Secret Plans/merger-2027/notes.md') === 'Read notes.md', scrub('Read ~/Secret Plans/merger-2027/notes.md'));
ok('scrub: a quoted path with a space', scrub(`open "${P}"`) === 'open "sigelo-agent-host.ts"', scrub(`open "${P}"`));
const plan = planOf([{ content: `Edit ${P} first`, status: 'in_progress' }])!;
ok('a plan entry: no folder of the path', !plan[2].includes('projects/sigelo'), plan[2]);
const step = progressStep('Agent', { subagent_type: 'general-purpose', description: `Read ${P} and summarise` });
ok('a subagent\'s description: no folder of the path', !step.text.includes('projects/sigelo'), step.text);
const acp = progressStep(`Reading ${P}`, {}, { kind: 'other' });
ok('an ACP title (kind other): no folder of the path', !acp.text.includes('projects/sigelo'), acp.text);
// The same audit (host #6): what still leaked. Each case: [what it gives, what it should].
const C = (c: string): string => progressStep('Bash', { command: c }).text;
const cases: [string, string][] = [
  // (a) a short flag's value was "the one argument"; an ACP kind other title kept the whole text.
  [C('redis-cli -a SEKRET ping'), 'working: Bash: redis-cli ping'], [C('mongo -p SEKRET'), 'working: Bash: mongo'], [C('openssl enc -k SEKRET'), 'working: Bash: openssl enc'],
  [C('node -e SEKRET'), 'working: Bash: node'], [C('docker login -u bob -p SEKRET'), 'working: Bash: docker login'], [C('ls -la /home/bob/notes'), 'working: Bash: ls notes'],
  [progressStep('Run redis-cli -a SEKRET', {}, { kind: 'other' }).text, 'working: Run redis-cli'],
  // (b) a Windows path: its backslashes taken for the shell's escapes ("C:Usersbobsecret.txt").
  [C('type C:\\Users\\bob\\notes.txt'), 'working: Bash: type notes.txt'], [C('cat \\\\server\\share\\acme\\x.txt'), 'working: Bash: cat x.txt'],
  // (c) a URL without a scheme, pwd= and pass=, user:pass@ without a scheme, UNC and relative paths, a JWT, an e-mail address.
  [scrub('open example.com/cb?code=SEKRET&sig=X'), 'open example.com'], [scrub('www.x.com/reset/SEKRET'), 'www.x.com'], [scrub('Deploy with pwd=SEKRET'), 'Deploy with pwd=[redacted]'],
  [scrub('curl -d user=bob&pass=SEKRET'), 'curl -d user=bob&pass=[redacted]'], [scrub('login as admin:SEKRET@db'), 'login as [redacted]@db'], [scrub('\\\\server\\share\\acme\\x'), 'x'],
  [scrub('relative src/acme/secret.ts here'), 'relative secret.ts here'], [scrub('path "src/acme/secret.ts"'), 'path "secret.ts"'], [scrub('Email bob@acme.com about it'), 'Email [redacted] about it'],
  [scrub('use eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2lnbmF0dXJl now'), 'use [redacted] now'], [scrub('step 3/4 done'), 'step 3/4 done'],
  [scrub('src\\acme\\x.ts and a\\u202eb'), 'x.ts and a\\u202eb'],
];
ok('the leaks found by the audit\'s probes: closed', cases.every(([a, b]) => a === b), JSON.stringify(cases.filter(([a, b]) => a !== b)));
done(import.meta.filename);
