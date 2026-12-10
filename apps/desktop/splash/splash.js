// SPDX-License-Identifier: AGPL-3.0-only
// The window's first page: the agent started (main.rs `start`), then its page; else why not, and Start again.
// After the agent stopped by itself the window comes back here with #stopped: its last words, and Start again.
'use strict';
const ipc = (cmd) => window.__TAURI_INTERNALS__.invoke(cmd);
const say = document.getElementById('say'), why = document.getElementById('why'), again = document.getElementById('again');
function show(line, detail) {
  say.textContent = line;
  why.textContent = detail || '';
  why.hidden = !detail;
  again.hidden = false;
  again.focus();
}
async function go() {
  again.hidden = true; why.hidden = true;
  say.textContent = 'Starting your page…';
  let r;
  try { r = await ipc('start'); } catch (e) { r = { ok: false, message: String(e && e.message || e) }; }
  if (r && r.ok) { location.replace(r.url); return; }
  show('Your page did not start.', r && r.message);
}
again.addEventListener('click', go);
if (location.hash === '#stopped') {
  history.replaceState(null, '', location.pathname);
  ipc('why').then((r) => show('Your page stopped.', r && r.message), () => show('Your page stopped.', ''));
} else go();
