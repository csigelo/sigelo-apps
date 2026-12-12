// SPDX-License-Identifier: AGPL-3.0-only
// The self-contained app's start (index.html): boot.mjs with the page's globals. It sets
// globalThis.sigeloLocal = { call, onChange, mode, share, unlock, profiles } and only then adds ui.js to the
// page (a classic script by its src, so it finds its files beside itself and the CSP allows it): ui.js reads
// sigeloLocal when it starts, and a deferred script in index.html could run before this module when the
// import graph waits on a top-level await. The profiles (profiles.mjs), the
// picker, the first run and the forms: boot.mjs's header.
import mqtt from './vendor/mqtt.esm.js';
import { boot } from './boot.mjs';

const app = boot({
  shell: globalThis.SigeloShell ?? null, box: document.getElementById('setup'), main: document.getElementById('app'), mqtt,
  storage: globalThis.localStorage, session: globalThis.sessionStorage,
  reload: () => { location.hash = ''; location.reload(); },
});
globalThis.sigeloLocal = app.local;
document.head.append(Object.assign(document.createElement('script'), { src: './vendor/ui.js' }));
