# Build verification — NOTE-MAP-OPEN-b slice 2 round 1

**Verdict:** pass
**Frozen spec:** docs/NOTE-MAP-OPEN-FREEZE.md
**Diff scope:** `task/note-map-colors` working tree for slice 2. Slice 1 stays as built. Slice 3 is not in this diff.

This review ran in the builder session. `honesty.require_independent_second_reviewer` is not set, so V9 is N/A. The phase is not marked DONE. Slice 3 has not started.

### Findings

| ID | Sev | path:line | Claim vs reality |
| --- | --- | --- | --- |
| — | — | — | No open findings. |

### Evidence

| type | sha256 | ref | notes |
| --- | --- | --- | --- |
| test_output | 6ec18bcbf97f4282ae93669f9d70759b18daadb303fb26820d2445359ffd4c00 | node --test test/note-neighborhood.test.mjs | 35 passed, 0 failed. Seven existing groups. Slice 2 adds one test to each group. |

`subject_sha256` `3fa5d50e90866852e328fab434313e376a039ec3b0cb4e811f1e330aaafef0da` binds `lib/note-neighborhood.mjs`, `web/hub/note-map.mjs`, `web/hub/hub.js`, `web/hub/hub.css`, `web/hub/note-map.css`, and `test/note-neighborhood.test.mjs` in that order.

The repository suite (`npm test`) reported 4710 passed and 21 failed. The failures are the pre-existing missing `chai` package in the external-protocol files and the missing `better-sqlite3` native binding. All seven note-map groups passed inside that run. This review does not claim the repository suite is all green.

### Checklist

| # | Result | Evidence |
| --- | --- | --- |
| V1 | pass | Walk pairs and expand live in `web/hub/note-map.mjs` (`walkMarkup` at line 426, `expandMarkup` at line 441). Choices and expansion live in `lib/note-neighborhood.mjs` (`walkChoices` at line 337, `applyExpansion` at line 413). Replay uses repeated `expand` in `web/hub/hub.js` at line 4130. |
| V2 | pass | Causal next follows the path-ordered edge from A to B. Follows previous walks from the follower to the followed note. An empty direction is a disabled button with no `data-open-path`. A fork is path-sorted. Each control calls the existing reader once. Expansion adds one hop of explicit incident edges, keeps focus, hops, and filters, and ignores a second selection of the same path. Explore does not apply expansion. A changed focus or vault deletes `expand`. |
| V3 | pass | The slice 2 column is covered in the seven existing groups: opposite directions, the date-versus-path fixture, forks, cycles, one filtered branch, keyboard and pointer, the node cap, repeated coordinates, one reader open, and refused hidden targets. |
| V4 | pass | No proposal action and no Mermaid export. |
| V5 | pass | Slice 1 tests in the same file still pass. The homepage sample still has no walk or expand controls. |
| V6 | pass | This review does not mark NOTE-MAP-OPEN-b DONE. Slice 3 remains the next build. |
| V7 | pass | Labels are escaped. Unsafe, stale, and out-of-scope paths are refused and are not echoed. The test JWT secret is a local fixture string. |
| V8 | pass | Ledger `verification_evidence` round 2, `bv_verdict: pass`, entry `8ce9bceb84b9f38bccdf2cab1aa8f6b1e2740f71047b8895c92062f09288f109`, bound to the test output above. Chain verify exit 0. |
| V9 | N/A | `honesty.require_independent_second_reviewer` is unset. |

### Honest summary

Slice 2 puts Previous and Next on the open note for the causal chain and for follows, using the graph’s path order, and adds “Expand this circle” for one hop of explicit neighbors. The same reader opens the next note. A second expansion of that circle adds nothing. Hub and agent replay repeat `expand` in selection order. Changing the root note or the vault clears that selection. Propose-a-note and Mermaid export are not built.
