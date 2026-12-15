# Independent second review — NOTE-MAP-OPEN-b, round 3

**Verdict — findings.** Three discrepancies remain in the missing-note and Mermaid behavior. The saved round-5 run passed all 44 tests. Its end-to-end and data-integrity cases still omit steps required by the freeze.

Reviewed Muse `9d370dce..50d6e3b9` on `task/note-map-colors`. The scope was the remaining [round 2 citations](./2026-12-12-note-map-open-b-isr-round2-blocked.md) against the [frozen contract](../NOTE-MAP-OPEN-FREEZE.md). Source locations below refer to `50d6e3b9`.

## Open findings

| Citation | Observed behavior | Frozen requirement |
| --- | --- | --- |
| ISR5 · Fresh target resolution | After the picture loads, saving `shelf/Atlas.md` makes the graph resolver resolve `[[Atlas]]` to that path. In an in-memory trace of the Hub click handler, it read only `source.md` and `Atlas.md`, then opened a draft for `Atlas.md`. The handler supplies a basename match count of zero and checks only the suggested path. The longer-title case (`Atlas Index`) is fixed. See `web/hub/hub.js:4142`, `:4167`, `:4196` and `lib/note-links.mjs:34`. | Line 78 requires fresh resolution when proposing from a missing mark. |
| ISR3 · Confirmed absence in a truncated picture | The loader now uses the full vault path list and suppresses a saved target beyond the graph cap. For a genuinely absent target it supplies a proposal path, and the renderer displays the button. Clicking it still returns the unavailable notice because the Hub passes the picture’s truncation flag to an unconditional refusal. The test at `test/note-neighborhood.test.mjs:1793` checks the proposed path. The test at `:770` expects the refusal. See `lib/note-neighborhood.mjs:1424`, `web/hub/note-map.mjs:582`, `web/hub/hub.js:4180` and `web/hub/note-map-propose.mjs:117`. | Line 78 requires a proposal flow for a verified missing target. The claim at line 20 of the [fixer report](./2026-12-12-note-map-open-b-isr-fix-bv-round5-pass.md) reaches beyond the map response. |
| ISR8 · Literal Mermaid labels | The two titles cited in round 2 now produce different export bytes. I passed both exports through the locally installed VS Code Mermaid parser (`mermaid.core-TWSVWPNT.js`), its entity decoder, and DOM text decoding. `Say "hi"` round-tripped. `Say #quot;hi#quot;` decoded to `Say &hash;quot;hi&hash;quot;`. The exporter emits `#hash;` for each literal hash. The test substitutes its own decoding rules and checks that the two exports differ. See `web/hub/note-map.mjs:279` and `test/note-neighborhood.test.mjs:877`. | Lines 80, 88 and 90 require literal label text through local parsing. |
| V3 · Acceptance evidence | The end-to-end case collects the renderer callback, compares export strings, and searches Hub source. It never cancels a modal, submits it, inspects the review tray, or invokes a Mermaid parser. The approval case waits for the first approval to finish before it even creates the second proposal. It establishes rejection after creation. See `test/note-neighborhood.test.mjs:1719`, `:1745`, `:1752`, `:2338` and `:2347`. | Lines 90 and 92 require the full interaction and competing approvals. |

## V1–V8

| Check | Result | Basis |
| --- | --- | --- |
| V1 · Deliverables | Pass | The Hub loads the renderer and exposes its proposal helpers at `web/hub/index.html:2708` and `web/hub/note-map.mjs:9`. The prior import finding stays closed. |
| V2 · Interfaces and behavior | Findings | ISR3, ISR5 and ISR8 above. The filtered-expansion replay now checks each discovered neighbor before admitting it (`lib/note-neighborhood.mjs:468`). A meaning edge uses only the verified-passage sentence (`:215`, `:244`). Re-entry with a closed reader clears the focus and returns the chooser (`web/hub/hub.js:551`, `:4274`, `lib/note-neighborhood.mjs:1266`). |
| V3 · Test matrix | Findings | The existing log and test bodies establish the limits described above. |
| V4 · Scope | Pass | Draft-key reuse is confined to pending map proposals with matching vault and author. A fresh key creates a distinct intent (`hub/proposals-store.mjs:192`). |
| V5 · Retained requirements | Findings | The freeze digest matches. Fresh resolution and literal export still fall short of lines 78 and 80. |
| V6 · Governance | Findings | The roadmap correctly holds DONE. Its line 126 and the handover’s line 3 claim the round-2 gaps are closed. |
| V7 · Safe defaults | Pass on the cited blockers | The map submission route sets the absent fingerprint and rejects a conflicting one (`hub/server.mjs:3555`). Approval uses the stored precondition and exclusive create (`hub/server.mjs:3632`, `:3734`, `lib/write.mjs:159`). The map loader resolves the cited saved target using the full path catalog and filters the graph before projection (`lib/note-neighborhood.mjs:1700`, `:1704`, `:1420`). |
| V8 · Evidence and claims | Findings | The ledger, subject and saved output match. The full-closure claim at line 31 of the fixer report conflicts with the observed behavior. |

## Evidence

| Type | SHA-256 | Reference |
| --- | --- | --- |
| Frozen artifact | `247f31b92227597695b5cf326815e734cfd7602230e6d9a4dab559c46db93f35` | Recomputed with the freeze’s Overseer Kit revision `bef115d`. The artifact is frozen and its specification verdict is pass. |
| Reviewed subject | `3ca7e933afb265d8b6ea51426b8e02ecc29272baad87e2e23b94b282e83e5c0c` | Recomputed over the ten paths in the fixer’s declared order. |
| test_output | `f1850df345be6c99681c5649618de1c8cb69c21a06ab1f71ed2052359a922223` | Rehashed the existing `/private/tmp/note-map-isr-fix2-test.out` for `node --test test/note-neighborhood.test.mjs`. Seven groups, 44 passed, zero failed. |
| Round 5 verification_evidence | `f4c4a72183fd55e61c0bc7253a33e27a75bc926f90d498133af2646be8c6ca31` | Mode B matched the phase and frozen spec. |
| Round 3 independent_second_review | `196d07eec465c34265d749b22aba5028b1d99c9b2357f1057456c024eff72869` | Bound to the round-5 evidence above. The ledger chain verified after append. Mode D returned exit 38 because DONE requires an independent pass. |

Independent actor `01a26c45-8024-7d43-85dc-b8abd7b35648`. Fixer producer `note-map-open-b-isr-fix-bv-round5`.
