# Independent second review — NOTE-MAP-OPEN-b, round 1

**Verdict — blocked.** The browser cannot load the shared map renderer. The review also found a scope issue in the map response and a risk of overwriting an intervening note during proposal approval. Those two findings require human review under the build-verification skill. The roadmap DONE gate stays closed.

| Review input | Verified value |
| --- | --- |
| Branch and diff | Muse `task/note-map-colors`, `3ba6bce4..b239a6f7`, covering all three builds |
| Contract | [NOTE-MAP-OPEN-FREEZE.md](../NOTE-MAP-OPEN-FREEZE.md), frozen, review verdict `pass` |
| Recomputed freeze digest | `sha256:247f31b92227597695b5cf326815e734cfd7602230e6d9a4dab559c46db93f35` |
| Independent actor | `01a26be6-6a48-71f0-8585-76b2991262bf` |
| Producer | `note-map-open-b-slice3-bv-round1` |
| Verified Mode B entry | Round 3, `df5dabe4da7d24c105b35029e74b757a6dc96c4abb56bac31966eaa87db97aa3` |
| Verified ISR entry | Round 1, `943887ec388f0614ed345f7995a9f2e6356180b893685ce5c71c13d7f99ee09b`, bound to the Mode B entry above. The ledger chain verified after append. Mode D returned exit 38 because DONE requires a passing verdict. |

## Findings

Locations refer to Muse `b239a6f7`. The contract references are line numbers in the frozen artifact.

| ID | Severity | Finding and evidence |
| --- | --- | --- |
| ISR1 | Critical · browser entry points | Both the homepage and Hub import the renderer. Its static dependency at `web/hub/note-map.mjs:9` resolves to `/lib/note-map-propose.mjs`. A temporary Node Hub served the renderer as JavaScript with HTTP 200 and returned HTTP 404 for that dependency. The Hub serves `web/hub` at `hub/server.mjs:4604`. The homepage publishes `web` without an asset build at `deploy/frontend/netlify.toml:8`. Neither root contains the helper. The homepage sample import at `web/index.html:2332` fails, as does the Hub module that sets `globalThis.NoteMap` at `web/hub/index.html:2708`. Contract lines 40–47. |
| ISR2 | Critical · data integrity | The Hub advertises create-only support at `web/hub/hub.js:4171`. Approval permits the request to supersede the proposal's stored precondition at `hub/server.mjs:3611`. The state check precedes a separate write at `hub/server.mjs:3709`. The writer opens the destination with overwrite semantics at `lib/write.mjs:155`. An intervening create by another writer is unprotected at the point of creation. The test at `test/note-neighborhood.test.mjs:2201` submits its second approval after the first has finished. It proves the sequential conflict case. Contract lines 78, 92 and 94. |
| ISR3 | High · confidentiality | The loader removes scoped-out saved notes at `lib/note-neighborhood.mjs:1577`. The missing-link pass at `lib/note-neighborhood.mjs:1302` resolves the readable focus note's references against just the remaining paths. A reference to an excluded saved note can consequently produce an unresolved mark carrying its written target in the JSON key and label at `lib/note-neighborhood.mjs:1306`. A restricted picture must omit that protected target. Contract lines 41 and 94. |
| ISR4 | High · duplicate proposals | The map submission at `web/hub/hub.js:4739` carries no identifier for retrying the same draft. The store creates a fresh proposal ID at `hub/proposals-store.mjs:205`. The passing stress test sends the same payload twice and explicitly requires two distinct pending records at `test/note-neighborhood.test.mjs:1857`. The frozen limit is one pending proposal per submission intent, including after a lost response. Contract line 91. |
| ISR5 | High · stale or ambiguous proposals | The preflight discards the source read and records only its existence at `web/hub/hub.js:4145`. It then checks the single suggested pathname. It cannot establish that the source still contains that link. For a bare wiki target, `lib/note-map-propose.mjs:43` suggests a root-level filename even when the resolver has found multiple matching basenames in different folders (`lib/note-links.mjs:96`). The stale reference or ambiguous target can reach the draft. Contract line 78. |
| ISR6 | High · filtered expansion | Replay accepts paths from the unfiltered neighborhood at `lib/note-neighborhood.mjs:1261`. View filters run later at `lib/note-neighborhood.mjs:1331`. In a three-note fixture A–B–C with the selected tag on A and C, the initial one-hop picture contained only A. Requesting expansion of the invisible B was accepted, added C, and changed the match count from 1 to 2. Contract line 74 requires each selection to be visible in the picture produced so far. |
| ISR7 | High · meaning passages | The real Hub requests `fields: 'path'` at `hub/server.mjs:2789`. That result contains only path, score, project and tags at `lib/search.mjs:115`, so the Hub's section-heading branch cannot receive section metadata. The fixture supplies it directly at `test/note-neighborhood.test.mjs:565`. The authenticated map route consequently cannot produce the required known-passage sentence. Contract lines 66, 68 and 89. |
| ISR8 | High · Mermaid fidelity and cost | `web/hub/note-map.mjs:273` deletes ordinary words and punctuation from labels and sentences. A fixture note titled `Click "Save" [v2]` exported as `Save v2`. The export also searches the edge array again for each displayed row at `web/hub/note-map.mjs:353`, making edge lookup quadratic. Contract lines 80, 88 and 93 require literal text and one pass over displayed relations. |
| ISR9 | High · map re-entry | Opening a different note from the list updates the reader path, but updates the map focus only while the map tab is active (`web/hub/hub.js:10469`). Re-entering the tab calls `renderVaultMap()` without a patch (`web/hub/hub.js:4257`). A prior map focus, depth and mode survive because defaults are set only for missing values (`web/hub/hub.js:4197`). Re-entry can therefore show the previous note or Explore while a different note is open. Contract line 49. |

## Verification checklist

| Check | Result | Basis |
| --- | --- | --- |
| V1 · Deliverables | Fail | ISR1 prevents the public sample and signed-in browser controls from loading. |
| V2 · Interfaces and behavior | Fail | ISR2–ISR9 cover proposal creation, read scope, map replay, passage metadata, export and reader focus. |
| V3 · Test matrix | Fail | All 42 focused tests pass. The test named “cancels then submits … and parses Mermaid” wires an array callback at `test/note-neighborhood.test.mjs:1596`, checks the export with strings, and searches Hub source at line 1629. It exercises neither modal cancellation/submission nor a Mermaid parser. ISR2 and ISR4 identify two additional gaps in the integrity and retry tests. |
| V4 · Scope | Pass | The Muse diff contains the map implementation, its tests, and governance evidence. KD-P1 and the encryption lane are outside the diff. |
| V5 · Retained requirements | Fail | The freeze digest matches. ISR1 regresses the existing homepage sample and ISR8 loses displayed text during export. |
| V6 · Roadmap and handover | Pass | The roadmap at `docs/KNOWTATION-ROADMAP.md:126` and handover at `docs/KNOWTATION-OVERSEER-HANDOVER.md:3` reserve DONE for an independent pass. |
| V7 · Security and safe defaults | Blocked | ISR2 and ISR3 affect existing note contents and the restricted read boundary. |
| V8 · Claims and evidence | Fail | All three producer test logs match their recorded digests. The seven-file slice 3 subject also hashes to the recorded `c4bc0a856fbb3dc6771e29cdcf05f47b07927506e44e065e5085537290d4f6bd`. The passing artifacts establish test counts. The slice 3 report's claims about retry, concurrent approval, modal use and local parsing exceed the executed assertions. |

## Evidence

| Type | SHA-256 | Reference | Result |
| --- | --- | --- | --- |
| test_output | `9c0827787c742cdf2818c235113627c575c48123706ec24361988ab437b7df56` | [Independent focused test output](./2026-12-12-note-map-open-b-isr-round1-tests.txt) | `node --test test/note-neighborhood.test.mjs`, 42 passed in seven groups using temporary vaults and loopback Hub servers. |
| test_output | `0cae4d0acbc6250c771f66518ad247e344a2fa3e1ea468e11ac52f2909a6615e` | `npm test`, local capture `/tmp/knowtation-isr-01a26be6-suite.log` | 4,718 passed, 21 failed, 7 cancelled. The failures include missing `chai` and the `better-sqlite3` native binding, also reported in the slice 2 review. |

The freeze's Overseer Kit revision `bef115d` verified the ledger chain, the Mode B entry and the canonical freeze digest. Muse identified the branch and diff directly. The general kit status command cannot identify this pointer-based Muse worktree. The original slice evidence is preserved in the [slice 1](./2026-12-12-note-map-open-b-slice1-bv-round1-pass.md), [slice 2](./2026-12-12-note-map-open-b-slice2-bv-round1-pass.md) and [slice 3](./2026-12-12-note-map-open-b-slice3-bv-round1-pass.md) reports.
