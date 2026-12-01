// SPDX-License-Identifier: AGPL-3.0-only
// A group of contacts (sigelo-group/1) as one was made before design/groups-build.md step 8, for the tests: no surface makes
// one any more (the CLI, the MCP server and the app make home groups). Run with an identity's environment (SIGELO_IDENTITY, else HOME's):
//   node fixtures/g1-create.ts <name> <brake> <contact>...   → the group.mjs create result as JSON
import { bundleOf, load } from '../sigelo-agent.ts';
import { signer } from '../sigelo-agent-keys.ts';
import { actingFile, contactLib, contactModule } from '../sigelo-agent-contact.ts';

const path = actingFile('group', undefined, false), [name, brake, ...members] = process.argv.slice(2);
const { lib } = await contactLib();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const G = await contactModule<any>('group');
const c = new lib.Carrier({ identity: () => { const s = load(path); return { sign: signer(path, s).sign, bundle: bundleOf(s) }; }, ...lib.pathsFor(path), ...lib.optionsFromEnv(), keep: true });
console.log(JSON.stringify(await G.create({ carrier: c, file: G.groupsPath(path), name, members, brake: brake === 'off' ? 'off' : Number(brake) })));
