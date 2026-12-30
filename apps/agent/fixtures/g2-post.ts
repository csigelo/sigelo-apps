// SPDX-License-Identifier: AGPL-3.0-only
// What no CLI verb posts in a home group, for the tests (the app's page does: POST /api/groups/file, POST /api/groups/:gid/request).
// Run with an identity's environment (SIGELO_IDENTITY, else HOME's):
//   node fixtures/g2-post.ts file <group> <path> [text]   → the message posted (group2.mjs sendFile) as JSON
//   node fixtures/g2-post.ts request <group> <member>      → the contact request sent (market.mjs groupRequest) as JSON
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { bundleOf, load } from '../sigelo-agent.ts';
import { signer } from '../sigelo-agent-keys.ts';
import { actingFile, contactLib, contactModule } from '../sigelo-agent-contact.ts';

const path = actingFile('group', undefined, false), [verb, group, arg, text] = process.argv.slice(2);
const { lib } = await contactLib();
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const G2 = await contactModule<any>('group2'), file = G2.groups2Path(path);
const c = new lib.Carrier({ identity: () => { const s = load(path); return { sign: signer(path, s).sign, bundle: bundleOf(s) }; }, ...lib.pathsFor(path), ...lib.optionsFromEnv(), keep: true });
if (verb === 'file') {
  console.log(JSON.stringify(await G2.sendFile({ carrier: c, file, group, name: basename(arg!), type: 'image/png', bytes: new Uint8Array(readFileSync(arg!)), ...(text && { text }) })));
} else if (verb === 'request') {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const MK = await contactModule<any>('market'), m = MK.makeMarket({ carrier: c, base: path.replace(/\.json$/, '') });
  const x = G2.contactable({ carrier: c, file, group, member: arg });
  console.log(JSON.stringify(await m.groupRequest({ gid: x.gid, group: x.group, member: x.member, post: (code: string) => G2.askContact({ carrier: c, file, group: x.gid, member: x.member.did, invite: code }) })));
} else { console.error('g2-post: file <group> <path> [text] | request <group> <member>'); process.exit(2); }
process.exit(0);
