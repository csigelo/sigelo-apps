<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Sigelo on a computer (desktop app)

Your page in a window of its own, with a tray and notifications. Tauri 2; the agent runs beside it.

## Build, run, package

Needs Node ≥ 22.18, Rust (stable), and on Linux WebKitGTK 4.1 (`libwebkit2gtk-4.1-dev`, `libayatana-appindicator3-dev`).

```sh
(cd apps/contact && npm ci) && (cd apps/agent && npm ci)
cd apps/desktop && npm ci
npm run ready          # icons, Node (checked against node.json), the agent staged
npm run dev            # run it
npm run build          # package: AppImage and .deb, .exe and .msi, or .dmg
npm test               # checks; cargo test in core/
```

`SIGELO_AGENT` runs another agent, e.g. `'["node", "<checkout>/apps/agent/cli.ts"]'`. CI builds all three systems: `.github/workflows/desktop.yml`.

## What it does

- Starts `sigelo-agent ui --app` and shows its page. Closing the window keeps the app in the tray; Quit stops both.
- Tray: Open Sigelo, Open in browser, online or offline with the unread count, Start at login, Quit.
- Notifications: the sender's name and a generic line, never the text. A click opens that chat.
  Closed to the tray, Windows and Linux may slow the page's timers, so one can come late (not measured yet).
- One instance: a second start shows the first window. Started at login, it waits in the tray.
- Files: Save goes to Downloads; Open uses the system's viewer. Links open in your browser.

It needs an identity on this computer: `sigelo-agent keeper --from-words` once. While `service install --ui` runs, the app cannot start the page: remove the service first.

## Calls

Windows (WebView2) and macOS (WKWebView) can call in the window. On Linux, calls in the window depend on the distribution's WebKitGTK having WebRTC; many builds do not. Then the page shows no Call button and the tray says **Open in browser (calls)**: the same page, in your browser, takes calls.

## Unsigned builds

Nothing is signed yet. Check the download first:

```sh
sha256sum -c SHA256SUMS --ignore-missing
```

- Windows: SmartScreen warns; More info, then Run anyway.
- macOS: ad-hoc signed, not notarised. Right-click the app, Open, then Open again.
- Linux: `chmod +x` the AppImage, or install the .deb.

## Updates

Off. The updater needs a key the release holds offline, and signed installers. Until then, download a new version by hand. Turning it on means: the `tauri-plugin-updater` crate, the public key in `tauri.conf.json`, `createUpdaterArtifacts: true`, a signed `latest.json`.

## Layout

- `src-tauri/`: window, tray, notifications, the agent's start and stop (`src/lib.rs`).
- `core/`: the rules without Tauri (handshake, bridge checks, links, file names), tested by `cargo test`.
- `splash/`: the first screen, and why the page stopped.
- `../web/platform-tauri.mjs`: the page's side, injected into the window.
