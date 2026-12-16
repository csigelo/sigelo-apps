<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# Web Bot Auth: a sigelo agent signs its HTTP requests

[Web Bot Auth](https://datatracker.ietf.org/doc/draft-ietf-webbotauth-httpsig-protocol/) is
Cloudflare's scheme for agents signing HTTP requests: RFC 9421, Ed25519, tag
`web-bot-auth`, `keyid` = RFC 7638 JWK thumbprint, a `Signature-Agent` header naming the
origin that serves `/.well-known/http-message-signatures-directory`. The key is the sigelo
identity key. Read 2026-10-16: draft-ietf-webbotauth-httpsig-protocol-00 (2026-09-01; absorbs
the directory draft), Cloudflare's docs (updated 2026-10-08), cloudflare/web-bot-auth
at 2e52f5d.

```sh
node sign.mjs GET https://shop.example/ https://agent.example   # through sigelo-agent sign-http
sigelo-agent bundle > bundle.json
node directory.mjs agent.example bundle.json   # { status, headers, body }: serve it at the well-known path
node verify.mjs request.json directory.json https://agent.example
npm test                                       # ALL PASS
```

- **sign.mjs** covers `@authority`, `@method`, `@path` and `signature-agent`; `expires` = 60 s. It sends
  `Signature-Agent: "https://…"` (Cloudflare's form); the draft's `sig1="https://…"` is
  `form: "dictionary"`.
- **directory.mjs**: a JWKS with the current key, plus the previous key for 7 days after a rotation,
  with `exp`. The DID and SPEC §8 bundle sit in a top-level `"sigelo"` member, which readers MUST
  ignore if not understood (RFC 7517 §5); the directory signature covers it.
- **verify.mjs**: `verify`: plain Web Bot Auth against your resolved
  directory; `verifyDeep` also checks the bundle offline: chain, rotation grace from the
  rotation `iat`, attestations from an `operator` DID you name.

`test.mjs` reproduces byte for byte [`cloudflare-vectors.json`](cloudflare-vectors.json): Cloudflare's Ed25519 vectors and the
draft's signed directory (E.2.3). `example/`: a
signed request and its directory.

## Behind Cloudflare, today

Cloudflare passes `Signature`, `Signature-Input` and `Signature-Agent` to the origin,
which (or a Worker in front) fetches the agent's directory once, caches it and runs `verifyDeep` itself.

Cloudflare's own check needs its registry: the Verified Bots form (Request Signature) takes the
directory URL; only then does `cf.bot_management.verified_bot` reflect the signature. Nothing
here is registered, verified or listed by Cloudflare. Site-installed door: [accept/pass](https://github.com/csigelo/sigelo/blob/main/accept/pass/README.md).

## Domain separation

A sigelo signing input starts with `sigelo\n` (byte `0x73`, SPEC §3); every RFC 9421 signature
base line starts with a quoted component name: first byte `"` (`0x22`). No
byte string is both, so a signature over one never verifies as the other. `signHttp`
(`apps/agent/sigelo-agent-keys.ts`) enforces it, signing only printable ASCII starting with `"` and ending in `"@signature-params"`, tagged `web-bot-auth` or
`http-message-signatures-directory`. Tests check both directions.

## Limits

- The draft: "SHOULD NOT reuse a signing key for different purposes" (§6.5). The separation
  above makes reuse safe, but it goes against that SHOULD.
- The key agent (K3) signs sigelo bodies only, so `sign-http` needs a `file` or `keychain` key.
- After rotation sigelo-agent drops the previous key, so it cannot sign the directory: it is
  listed without a possession proof, which Cloudflare requires.
- `verify.mjs` neither fetches nor tracks nonces. **Replay window:** it accepts a signature covering
  `@method` and `@path`, lifetime at most 300 s (`MAX_AGE`), created at most 300 s ago. Within it a captured
  request replays on the same method, path and host; a site that must stop it keeps seen `nonce`s 300 s.
  Cloudflare's vectors cover `@authority` alone: `test.mjs` checks them with `{maxAge: Infinity, require: []}`.
