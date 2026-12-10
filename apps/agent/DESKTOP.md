<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# On your computer

Your page runs on this machine and opens in your browser. Node ≥ 22.18.

The desktop app (a window, a tray, notifications): [apps/desktop/README.md](../desktop/README.md).

```sh
npm i -g sigelo-agent
sigelo-agent keeper --from-words          # once: your identity from your 25 words
sigelo-agent service install --ui         # the page now and at every login
sigelo-agent ui                           # opens the running page in your browser
```

The link `ui` opens is the page's key: keep it to yourself. Bookmarks do not work: the key changes at each start.

**How it starts at login**

| System | What `service install --ui` writes |
|---|---|
| Linux | a systemd user unit, `sigelo-ui-<tag>.service`, restarted if it stops |
| macOS | a LaunchAgent, `io.sigelo.ui.<tag>`, kept alive |
| Windows | `sigelo-ui-<tag>.cmd` in your Startup folder (no admin): a minimised window; closing it stops the page until the next login |

**Notifications.** Settings → Notifications → Notifications in this browser: allow once. While the tab is in the background, a message brings a notification with the sender's name, never the text; a click opens that chat. The tab's title shows the unread count, `(3) Sigelo`. A closed tab notifies nothing.

**Calls** work in the browser tab.

**Check and stop**

```sh
sigelo-agent service status --ui          # installed, running, its pid
sigelo-agent service remove --ui          # stopped, and no longer started at login
```

Linux log: `journalctl --user -u sigelo-ui-<tag>`. macOS log: `me.local.ui.log` beside your identity file.

One page per identity: while the service runs, `ui --app` (the GTK app) is refused; remove the service first.
