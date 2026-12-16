// SPDX-License-Identifier: AGPL-3.0-only
// Regression (final audit #4; test-web.mjs 2b2 runs the same case on CI): receiver.mjs levelOf reads page.mjs's data.notify. page.mjs writes `true` for a topic set to "On"
// (POST /api/notify, level on for a did#id key) and page.mjs topicLevel reads `true` as on; receiver.mjs's lv() reads anything
// but undefined and "off" as quiet (before the fix), so a topic the operator set to On explicitly gets no notification from the receiver
// (noteOf → null), including the case the design names: the contact on Quiet, one topic On.
//   node apps/web/copy.mjs && node apps/web/test-receiver-level.mjs   → ALL PASS
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const C = await import(pathToFileURL(join(HERE, 'copy.mjs')).href);
const map = C.importMap(readFileSync(join(HERE, 'index.html'), 'utf8'));
const WEB = pathToFileURL(HERE + '/').href;
registerHooks({
  resolve(spec, ctx, next) {
    if (!ctx.parentURL?.startsWith(WEB) || /\/(test-[a-z-]+|copy)\.mjs$/.test(ctx.parentURL)) return next(spec, ctx);
    const page = C.resolve(spec.startsWith(WEB) ? C.PAGE + spec.slice(WEB.length) : spec, C.PAGE + ctx.parentURL.slice(WEB.length), map);
    return { url: WEB + page.slice(C.PAGE.length), format: 'module', shortCircuit: true };
  },
});
const { levelOf, noteOf } = await import(pathToFileURL(join(HERE, 'receiver.mjs')).href);

let fails = 0, n = 0;
const ok = (c, what) => { n++; console.log(`${c ? 'ok  ' : 'FAIL'} ${what}`); if (!c) fails++; };
const did = 'did:key:z6MkAuditContact', topic = 'abcdef', m = { from: did, label: '', content: 'hello', topic, name: 'bo' };
const contact = { did, name: 'bo', tier: 'own' };
const data = (notify) => ({ notify, topics: { [did]: { [topic]: { name: 'Plans', state: 'open' } } }, settings: {} });
// page.mjs: POST /api/notify {chat: did, topic, level: "on"} → data.notify["did#id"] = true; a contact on quiet → data.notify[did] = false.
ok(levelOf(data({ [did]: false, [`${did}#${topic}`]: true }), did, topic) === 'on', 'a topic set to On over a contact on Quiet: on (page.mjs topicLevel says on)');
ok(noteOf(m, { contact, data: data({ [did]: false, [`${did}#${topic}`]: true }) })?.title === 'bo · Plans', 'its message is notified "bo · Plans"');
ok(levelOf(data({ [`${did}#${topic}`]: true }), did, topic) === 'on', 'a topic set to On explicitly (contact at its default): on');
ok(noteOf(m, { contact, data: data({ [`${did}#${topic}`]: true }) }) !== null, 'its message is notified');
ok(levelOf(data({ [`${did}#${topic}`]: false }), did, topic) === 'quiet' && levelOf(data({ [`${did}#${topic}`]: 'off' }), did, topic) === 'off', 'quiet (false) and off stay as they are');
console.log(fails === 0 ? `\nALL PASS test-receiver-level.mjs (${n} ok)` : `\nFAIL test-receiver-level.mjs (${fails} of ${n} failed)`);
process.exit(fails === 0 ? 0 : 1);
