<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Where the identity key rests

```sh
sigelo-agent init --recovery "$(sigelo-agent recovery-key --out recovery.key)"  # keychain if one answers
sigelo-agent keys status          # provider, "signs" and a code; the keeper root's form; never a key
sigelo-agent keys wrap            # plain file → keychain
sigelo-agent keys unwrap --plain  # keychain → plain hex
sigelo-key-agent start            # prints SIGELO_KEY_AGENT=<socket>
export SIGELO_KEY_AGENT=<socket>
sigelo-agent keys to-agent        # file or keychain → the agent; the file says {"provider":"agent"}
```

`SIGELO_KEY_PROVIDER=file|keychain|agent` picks a new identity's form; `keychain` named with no
store fails closed (`keychain_unavailable`). No provider falls back to another; no MCP tool moves
or shows a key.

A socket or directory not yours, or not 0700: `key_agent_unsafe`.

## What each protects

| Provider | A copied file | Code running as you | Root |
|---|---|---|---|
| `file` | the key | the key | the key |
| `keychain` | nothing: its key is in the OS store | the key, while the session is unlocked | the key |
| agent, your user | nothing | signatures on known bodies; the store stays readable, the agent restartable with `--allow-rotate` | the key |

The agent signs challenges, relay logins, invite proofs, messages, prekeys, notices, handover snapshots and both
group contracts' bodies naming its DID (a supergroup card: its original DID); bindings and invoices with
`--allow-payments`; attestations with `--allow-attest <ctx>`; a rotation only by `rotate`, on an agent started with `--allow-rotate` (`policy_rotation`). Never a
signed statement (UI-API.md). An agent under another user, the boundary against code running as you: not supported yet.

## Choosing

- **Laptop or desktop with a keychain:** the default `keychain`; add the agent when a model has a
  shell.
- **Server, daemon, hosted agent:** the agent as a unit (`sigelo-key-agent install-unit --store-plain`),
  `SIGELO_KEY_AGENT` in its clients' env; a `host claude` unit's drop-in: `Wants=` and
  `After=sigelo-key-agent.service`, `Environment=SIGELO_KEY_AGENT=%t/sigelo/agent.sock`. Same uid: it reads the store.
- **Plain file** (`"provider": "file"`, 0600 hex): what `init` writes where no keychain answers, with a
  warning. Fine for tests; wrap or move it later.

`keys wrap` and `to-agent` do not unleak older copies: rotate after moving a copied key.

## Per OS

| OS | Store | Notes |
|---|---|---|
| macOS | login Keychain, `security` | written with `-T ""`: reads ask first ("Always Allow" undoes it). Untested on macOS |
| Linux | Secret Service (GNOME Keyring, KWallet, KeePassXC) through `secret-tool` | Debian, Ubuntu: `apt install libsecret-tools`. Any session process reads an unlocked item unasked. Tested: GNOME Keyring 48 |
| Windows | DPAPI, current user, via PowerShell (not Credential Manager) | the blob is in the file's `dpapi` field; a lost profile loses it. Untested on Windows; the agent's pipe permissions unchecked |

Checklist and results: [KEYCHAIN.md](KEYCHAIN.md). A wrapped file copied to another machine is `keychain_missing`: `keys unwrap --plain` on the old one, `keys wrap` on the new.
A locked store prompts or refuses (`keychain_unavailable`), never a plain key.

## Rotation and recovery

- `sigelo-agent rotate`: `file` writes the new hex; `keychain` seals it under the same item; the agent
  (started with `--allow-rotate`, for a planned rotation) makes the key, pending until the file is written.
- `recover --recovery-key <file>`: on a clean machine with a copy of the identity file, never the
  stolen host, the recovery key brought from offline. The new key is plain hex, whatever
  held the old one: `keys wrap` or `keys to-agent` again (until then, `SIGELO_KEY_AGENT`
  set is `key_agent_mismatch`).
- The 25 words: any Monero language; the app shows its language's list, keeps them English.

Planned: hardware keys (FIDO2 `hmac-secret`, OpenPGP cards) through the agent.
