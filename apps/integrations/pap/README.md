<!-- SPDX-License-Identifier: AGPL-3.0-only -->
# PAP: a sigelo identity method (profile draft)

**Not part of PAP, not endorsed by its authors.** A sigelo agent identifying
under the [Personal Agent Protocol](https://github.com/personal-agent-protocol/personal-agent-protocol)
draft 0.1 (commit `869ce57`, `content/spec.mdx`, 2026-10-15).

PAP 0.1 (4.1): "A Personal Agent's `client_id` MUST be an HTTPS URL that returns its metadata
document." The Company fetches it and its `jwks_uri` to check JWTs
(4.1, 4.2): a domain and an online key file.

## Shape

Token request ([example.json](example.json)):

| PAP 0.1 | this profile |
|---|---|
| `client_id` (HTTPS URL) | the original DID, `chain[0]`: survives rotation and recovery |
| metadata document, `jwks_uri` | `bundle` (SPEC §8) inside `client_assertion` |
| `client_assertion_type` | `https://github.com/csigelo/sigelo/tree/main/integrations/pap` |
| `client_assertion` (JWT) | JCS of `{bundle, proof}`; `proof`: SPEC §5.2 answer, `ctx` = Company's `auth.issuer`, `nonce` = its nonce |
| Session assertion `sub` | `user_id`, bound to the nonce |
| `client_name` | `client_name`, unsigned |

DPoP, Sessions, scopes and tokens stay PAP's. The nonce is issued like DPoP's (4.3), bound to
`client_id`, `user_id` and a short lifetime.

## What the Company checks, offline

`verify.mjs`: the bundle (SPEC §9); `client_id` = `chain[0]`; the chain extends the stored one;
the proof, a five-field challenge naming this `auth.issuer` and nonce, signed by the current
DID; an unexpired operator attestation (`ctx: "sigelo-relay/operator"`, `admission_by` =
`iss`, not the agent) naming its backer.

**Name the operators you trust.** Anyone can mint an operator and vouch for its own agent:
an attestation alone proves nothing. Pass `trusted: [<operator DID>, …]`
(CLI: `--trust <DID>`); only those count. Without it any operator
passes; `operators` in the result is a list to check, not a verdict.

```sh
node present.mjs <auth.issuer> <nonce> <user_id> > params.json
node verify.mjs params.json <auth.issuer> <nonce>
node test.mjs                                                    # ALL PASS
```

`sigelo-agent sign-challenge` signs; only `--pairwise` reads a key (K).

## One DID per business

A person's agent can use one DID per business, all recoverable from the 25 words.
`present.mjs --pairwise <auth.issuer>` derives the seed as keys.ts `k(K, "sigelo/v1/pap/ed25519/<n>/<issuer>")`
(the HKDF behind `agentIdentitySeed`) from keeper root K of `keeper --from-words`. The issuer is the
index, no table: each business always sees the same `client_id`. An operator attestation re-links
the DIDs: send none, or one from a per-business operator sub-identity (`--operator <file>`).
A company's agents want linkability: keep it.

## What PAP gets

- No domain, no fetch: an agent on a phone can be a `client_id`.
- Theft: the offline recovery key reclaims the `client_id`; a
  Company that stored the chain refuses the thief.
- Operator proof: allowlists can name operators, not only clients.

## What it does not solve

- PAP 0.1 requires an HTTPS `client_id`: Companies must opt in.
- One DID everywhere lets Companies match the person, unlike User IDs (4.2).
  Per-business DIDs avoid it but split reputation per Company.
- No domain, no `redirect_uris`: Device and Mediated Sign-In only.
- A recovery reaches only Companies that have seen the new chain.
- The operator attestation says which key vouches, not who holds it.
