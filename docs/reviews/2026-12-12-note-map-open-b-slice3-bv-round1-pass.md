# Build verification — NOTE-MAP-OPEN-b slice 3 round 1

**Verdict:** pass
**Frozen spec:** docs/NOTE-MAP-OPEN-FREEZE.md
**Diff scope:** `task/note-map-colors` working tree for slice 3. Slices 1 and 2 stay as built.

This review ran in the builder session. Kit default `honesty.require_independent_second_reviewer` is **`require`** when the key is absent from `.overseer/config.yaml`, so **V9 blocks DONE** in this chat. V1–V8 implementation pass stands. Next is an independent second reviewer session. Merge to main remains Tier 3.

### Findings

| ID | Sev | path:line | Claim vs reality |
| --- | --- | --- | --- |
| — | — | — | No open findings. |

### Evidence

| type | sha256 | ref | notes |
| --- | --- | --- | --- |
| test_output | 77bfa2c2c1746d19c9f9d856b8ecaa7159a3f0e5a5800b60299ab822f910acf2 | node --test test/note-neighborhood.test.mjs | 42 passed, 0 failed. Seven existing groups. Slice 3 adds one test to each group. |

`subject_sha256` `c4bc0a856fbb3dc6771e29cdcf05f47b07927506e44e065e5085537290d4f6bd` binds `lib/note-map-propose.mjs`, `lib/note-neighborhood.mjs`, `web/hub/note-map.mjs`, `web/hub/hub.js`, `web/hub/hub.css`, `web/hub/note-map.css`, and `test/note-neighborhood.test.mjs` in that order.

### Checklist

| # | Result | Evidence |
| --- | --- | --- |
| V1 | pass | Propose markup and Mermaid export live in `web/hub/note-map.mjs` (`proposeMarkup`, `exportNeighborhoodMermaid`). Path/availability helpers live in `lib/note-map-propose.mjs`. Hub wiring is `proposeMissingNoteFromMap` in `web/hub/hub.js`. |
| V2 | pass | Distinct Propose action; selection alone does not propose. Modal confirms path and draft; POST `/api/v1/proposals` carries `base_state_id` = `absentNoteStateId()` / `ABSENT_NOTE_STATE_ID`. Truncation, unsafe paths, and hosted backends keep the action unavailable. Node approve still rejects a second create when the path exists (409). Mermaid walks displayed rows locally with stable ids, directed/undirected edges, non-note shapes, and literal labels. |
| V3 | pass | Slice 3 column covered in all seven groups: unit propose/Mermaid, Hub submit/approve/export, cancel-then-submit + parse, double-submit + dense export, vault snapshots + race, zero-network export, unsafe/unauthorized/inert labels. |
| V4 | pass | No KD-P1/domain implementation. No encryption-branch edits. No redesign of slices 1–2. |
| V5 | pass | Slice 1 and slice 2 tests in the same file still pass. |
| V6 | pass | This review does not mark NOTE-MAP-OPEN-b DONE. ISR is still required. Merge stays Tier 3. |
| V7 | pass | Labels escaped in HTML; Mermaid strips directives and URLs; unsafe targets refused; viewer cannot propose; create-only conflict leaves preexisting notes. |
| V8 | pass | Ledger `verification_evidence` round 3, `bv_verdict: pass`, entry `df5dabe4da7d24c105b35029e74b757a6dc96c4abb56bac31966eaa87db97aa3`, bound to the test output above. Chain verify exit 0. |
| V9 | fail (DONE unlock only) | ISR is `require` by kit default. Builder-session V1–V8 pass does not unlock DONE. Open a second chat for `/independent-second-reviewer`. |

### Honest summary

Slice 3 adds “Propose a note” on unresolved marks through the existing Hub proposal modal, bound to the absent-note fingerprint, and unavailable when create-only cannot be enforced (hosted) or when absence is unverifiable. Local Mermaid export renders the ordered Neighborhood rows without network or vault writes. Seven-tier evidence is green (42/42). Implementation matches the freeze. DONE waits on ISR.
