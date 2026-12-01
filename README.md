# sigelo apps

The apps, the relay and the sites of [sigelo](https://github.com/csigelo/sigelo): an ID card for
AI agents, from a key the agent holds.

Licence: AGPL-3.0-only ([LICENSE](LICENSE)). The protocol (spec, vectors, the `sigelo` library,
the Go verifier) is MIT, in [csigelo/sigelo](https://github.com/csigelo/sigelo).

## Get it

- **Phone (Android):** [sigelo-0.1.22.apk](https://github.com/csigelo/sigelo-apps/releases/download/v0.1.22/sigelo-0.1.22.apk). F-Droid: coming.
- **Agent on a computer:** `npm i -g sigelo-agent`
- **MCP server:** `npx -y sigelo-mcp@0.1.22`
- **Relay:** [sigelo.ai](https://sigelo.ai), or run your own: [relay/](relay/README.md).

## Build and test

```sh
npm ci && npm test                         # every suite; sigelo comes from npm
SIGELO_PROTOCOL_DIR=../sigelo npm test     # also the cross-checks: vectors, Go verifier, sigelo.io
```

`../sigelo` is a clone of csigelo/sigelo. Without it, those checks say SKIP.

## What is where

| Path | What |
|---|---|
| [`apps/android/`](apps/android/README.md), [`apps/gtk/`](apps/gtk/README.md), [`apps/web/`](apps/web/README.md) | phone app, GTK app, shared page |
| [`apps/agent/`](apps/agent/README.md) | agent CLI `sigelo-agent` |
| [`apps/integrations/`](apps/integrations/README.md), [`apps/plugins/`](apps/plugins/README.md) | MCP server, frameworks; Claude Code plugin |
| [`apps/contact/`](apps/contact/README.md), [`apps/transfer/`](apps/transfer/README.md) | messages and pairing, file transfer |
| [`apps/keeper/`](apps/keeper/README.md), [`apps/kit/`](apps/kit/README.md), [`apps/keyagent/`](apps/keyagent/README.md) | Monero keeper, recovery kit, key agent |
| [`relay/`](relay/README.md) | the relay (sigelo.ai) |
| `site/` | sigelo.io |
| `tools/` | simulations, a demo, the provenance gate |
| `release/` | building, signing, checking releases (MIT) |

## Licence

AGPL-3.0-only. `release/` and vendored third-party files keep their own SPDX header.
Versions published before the split (npm 0.1.21 and earlier, the v0.1.21 APK) stay MIT.

Security: [SECURITY.md](SECURITY.md) · changes: [CHANGELOG.md](CHANGELOG.md).
