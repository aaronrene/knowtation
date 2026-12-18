# Node.js 24.24.0 security pin land — 2026-12-18

**Verdict:** land **DONE**. CI, `.nvmrc`, the Hub image, and the bundled Mac runtime are on Muse `main` and GitHub `main` at Node.js **24.24.0**. Hosted-map docs from `feat/hosted-map-a` were not included. The next product step on the Knowtation board is unchanged.

## Operator authorization

Exact sentence in the land chat (2026-12-17):

`Yes, let's do as you recommend. Let's Land do whatever you need to do please and then revise the note to Gabriel after you're done.`

## Scope

| Check | Result |
| --- | --- |
| Pin only, not the hosted-map freeze | **Yes** — cherry-pick of `sha256:72ae2252…` onto Muse `main` |
| Live posture / CapabilityGate / vault-write / REAL_NETWORK flip | **No** |
| Secrets / real money / Delegation write env | **No** |
| Direct `git push origin main` | **No** |

## Muse

| Muse SHA | Note |
| --- | --- |
| `sha256:5a8bfdfea61244cfc4d6c904446d1efb2379ab83f7f04af2ca78a353a07917bb` | Muse `main` before the pin |
| `sha256:81bb2d8576b93e05a1a4f5dd9a43acc39d3aad253c95f874873088cdfd5acce0` | Cherry-pick: Pin Node.js 24.24.0 for the December security release |
| `sha256:ac7016a492b39b5cd127c91cacac182c2e1221e018b867a238096e4dbc712e1b` | Pre-bridge `npm audit fix` lock bump (`semver` 7.8.6 in root, gateway, and bridge locks) |

## SD-14 GitHub path

| Step | Evidence |
| --- | --- |
| Export | Isolated mirror; `muse-mirror` tip after bringing GitHub `main` merge commits in: `18a3a47` |
| PR | [#342](https://github.com/aaronrene/knowtation/pull/342) `muse-mirror` → `main` |
| Required checks after pin | `test (24.24.0)` SUCCESS; `Secret scanning (TruffleHog)` SUCCESS. Branch protection required context updated from `test (20)` to `test (24.24.0)` so the check name matches the workflow. |
| Merge | merge commit `829b188fad27be1e8da42542df9835b46a4667dc` (2026-12-18T12:54:39Z) |
| GitHub `main` pins verified | `.nvmrc` `24.24.0`; CI `node-version: ["24.24.0"]`; `FROM node:24.24.0-alpine3.25`; runtime engines node `24.24.0` / npm `11.21.3`; release-lock darwin-arm64 SHA-256 `a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14` |
| Never | `git push origin main`; feature→GitHub-`main`; `gh pr merge --admin` |

## Local machine (same session)

| Item | Value |
| --- | --- |
| macOS | Sequoia 15.8.5, build 24H5411b |
| Node | v24.24.0 (`/opt/homebrew/bin/node`, keg `node@24`) |
| npm | 11.21.3 |
