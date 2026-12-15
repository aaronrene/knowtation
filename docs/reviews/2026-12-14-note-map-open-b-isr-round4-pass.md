# NOTE-MAP-OPEN-b independent review, round 4

**Pass.** All three round-3 findings are closed on Muse `8d5425a7` (`task/note-map-colors`). The independent run of `node --test test/note-neighborhood.test.mjs` passed all 45 tests in seven tiers. This review covers the changes since `5249906e` against the [frozen spec](../NOTE-MAP-OPEN-FREEZE.md) and the [round-3 findings](./2026-12-12-note-map-open-b-isr-round3-findings.md).

| Round-3 behavior | Independent check |
| --- | --- |
| A saved `shelf/Atlas.md` resolves `[[Atlas]]` | The temporary-vault test first finds the `Atlas.md` proposal, then saves `shelf/Atlas.md` and gets no proposal path for the original mark. The Hub click handler fetches the map again, looks up that mark and returns before opening a draft when its path is gone. See `test/note-neighborhood.test.mjs:985` and `web/hub/hub.js:4141`. |
| Proposal on a truncated map | The 501-note fixture offers `Not In Vault.md` and suppresses the saved target beyond the 500-node limit. The Hub passes the fresh response’s catalog confirmation to the availability check. Without that confirmation, a truncated response refuses the proposal. See `lib/note-neighborhood.mjs:1421`, `web/hub/hub.js:4189` and `test/note-neighborhood.test.mjs:771`, `:1835`. |
| Literal Mermaid labels | Passed two exports through the installed VS Code Mermaid flowchart parser, its entity decoder and DOM text decoding. `Say #35;quot;hi#35;quot;` produced the literal label `Say #quot;hi#quot;`. The quoted title produced `Say "hi"`. See `web/hub/note-map.mjs:280` and `test/note-neighborhood.test.mjs:893`. |

| Build verification | Basis for pass |
| --- | --- |
| V1–V2 · Deliverables and interfaces | Traced the renderer’s mark key through the Hub’s authenticated map read to the existing proposal modal. The current map supplies the path and the full catalog supplies the absence confirmation. |
| V3 · Test matrix | Used the existing seven tiers. The proposal endpoints cover submit, pending state and discard. The data-integrity test submits two distinct proposals for one new path, sends both approvals together, asserts HTTP 200 and 409, and checks that the saved file contains exactly one proposal’s body. See `test/note-neighborhood.test.mjs:1388`, `:2384` and `:2468`. |
| V4–V5 · Scope and frozen requirements | The implementation diff touches the map loader, renderer, Hub action, proposal helper and focused tests. The recomputed frozen digest and ten-file subject match round 6. |
| V6–V7 · Governance and safe defaults | The board held DONE for the independent verdict. The Hub refuses an unavailable refreshed mark before the modal, and approval still enforces exclusive creation. |
| V8 · Evidence | The round-6 ledger entry binds the reviewed subject to the fixer’s test output. The independent run has its own saved output and digest below. |

### Evidence

| Type | SHA-256 | Reference |
| --- | --- | --- |
| Frozen artifact | `247f31b92227597695b5cf326815e734cfd7602230e6d9a4dab559c46db93f35` | Recomputed with the freeze’s Overseer Kit revision `bef115d`. |
| Reviewed subject | `0b90a61d3e8479b778c6e59c4fecf64eb47f85cb67eb99ae84f85f32127b1cb8` | Recomputed over the ten paths in fixer-report order, with a NUL after each path and its bytes. |
| Fixer test_output | `3f02864f3e823fea8ab2c0a78d814212e954396cd7712126153d16cd0bbbc63c` | As recorded in the [round-6 verification evidence](./2026-12-13-note-map-open-b-isr-fix-bv-round6-pass.md). |
| Independent test_output | `5c002bfcb7047b6194dad874109baa322db25d438b2e3f9ce9fa713598284663` | 45 passed, 0 failed, 0 skipped. [Focused test output](./2026-12-14-note-map-open-b-isr-round4-tests.txt) |
| Round-6 verification_evidence | `f19fed9feebaca0e7ec5932af92278a70bb97a62c8bf4f1a9a3d34bfc13459a3` | Mode B matched this entry. |
| Round-4 independent_second_review | `69efc148a4f05b4ec9ba069d7eea4f5a9a0c7f2d96c5280fbac778a4668d686a` | Bound to the round-6 entry above. Mode D matched the phase, spec and producer, and the ledger chain verified. |

Independent actor `01a275e4-bbab-7261-9dbf-c5a8091d78d4`. Fixer producer `note-map-open-b-isr-fix-bv-round6`.
