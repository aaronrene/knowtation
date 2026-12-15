# Independent second review — NOTE-MAP-OPEN-b, round 2

**Verdict — blocked.** The map can still publish a saved target as missing when the graph is truncated. The proposal endpoint also relies on the submitting client to supply the create-only precondition. Both affect the security or data-integrity requirements in the freeze and require human review under the build-verification skill.

Reviewed Muse `9cff1fdb..60d0bcc3` on `task/note-map-colors`. All source locations below refer to the fixer revision `60d0bcc3`. The [frozen contract](../NOTE-MAP-OPEN-FREEZE.md) and the [round-four build evidence](./2026-12-12-note-map-open-b-isr-fix-bv-round4-pass.md) identify the review subject.

## Disposition of the nine fixes

| Finding | Result | Evidence at the fixer revision |
| --- | --- | --- |
| ISR1 · Browser imports | Resolved | The shared renderer imports its helper from the same directory at `web/hub/note-map.mjs:9`. I loaded the module and verified that both assets are under the homepage publish root and the Hub static root. See `deploy/frontend/netlify.toml:9` and `hub/server.mjs:4621`. |
| ISR2 · Create-only approval | Stored precondition enforced. Submission gap remains. | Approval honors the stored absent fingerprint at `hub/server.mjs:3620` and passes it to the exclusive writer at `lib/write.mjs:159`. Two fixture writes produced one creation and one `EEXIST`. At submission, the endpoint takes the fingerprint from the request at `hub/server.mjs:3559`. A map proposal can therefore enter review without the precondition that activates exclusive creation. The official modal supplies it. Freeze lines 78 and 94 require it on the submitted proposal. |
| ISR3 · Hidden saved targets | Blocked | The catalog includes scoped-out paths inside the graph, but `mcp/resources/graph.mjs:54` has already capped that graph at 500. The loader derives its catalog from those nodes at `lib/note-neighborhood.mjs:1666`. In a temporary vault of 501 ordinary notes, `loadVaultPicture` returned the saved target `note-500.md` as an unresolved mark with a proposed path. The response builder at `lib/note-neighborhood.mjs:1395` has the same incomplete catalog for restricted readers. A protected target outside the cap can consequently appear by name. The draft's later truncation check occurs after the response. Freeze lines 41, 78 and 94. |
| ISR4 · Submission intent | Same-draft retry works. Distinct drafts can be conflated. | The modal assigns a key per draft at `web/hub/hub.js:4705`. The store falls back to content equality even when two nonempty keys differ, and its comparison omits the author at `hub/proposals-store.mjs:196`. In a temporary store, retrying one draft correctly returned its ID. Submitting identical content with a fresh key also returned that ID. A separate author can consequently receive a pending record attributed to the first author. Freeze lines 78 and 91. |
| ISR5 · Fresh link resolution | Open | I ran the current preflight predicate on a source changed from `[[Atlas]]` to `[[Atlas Index]]`. It accepted the old target at `web/hub/hub.js:4128`. The graph parser returned only `Atlas Index`. The target recheck at `web/hub/hub.js:4158` also supplies a constant zero for basename matches and checks only the suggested path at line 4181. It misses a newly saved match in another folder. Freeze line 78. |
| ISR6 · Filtered expansion | Open | For a one-hop chain A–B–C–D with the selected tag on A, B and D, expanding B displayed A and B. Replaying B then C accepted C and displayed D, raising the count from two to three. C was invisible after the first selection. `lib/note-neighborhood.mjs:467` admits discovered neighbors to the next selection without reapplying the filter. Freeze line 74. |
| ISR7 · Meaning passages | Passage lookup works. The sentence misstates the relation. | I exercised the Hub callback at `hub/server.mjs:2786` with deterministic search results, real note sections and the map loader. A path-only hit had no passage. A verified heading produced `The known passage is "Dawn".. The link names the heading "Dawn".` The generic suffix at `lib/note-neighborhood.mjs:243` describes a written link on a semantic edge. The assertion at `test/note-neighborhood.test.mjs:574` matches only the expected substring. Freeze lines 66 and 68. |
| ISR8 · Mermaid export | Edge lookup fixed. Literal text still changes. | The exporter uses the direction on the displayed row at `web/hub/note-map.mjs:353`. Two different titles on the same fixture node, `Say "hi"` and `Say #quot;hi#quot;`, produced byte-identical exports. The encoder at `web/hub/note-map.mjs:278` collides with literal input. A parser cannot recover both titles. Freeze lines 80, 88 and 93. |
| ISR9 · Map re-entry | Open-note case fixed. Closing the reader retains its focus. | The Hub clears the reader path at `web/hub/hub.js:551`. Its tab handler passes an empty patch at `web/hub/hub.js:4288`, which preserves the previous request at `web/hub/note-map.mjs:405`. Exercising the tab handler with the request gate selected B in one-hop Neighborhood when B was open, then requested B again with the reader closed. Freeze line 49 requires the chooser on the second entry. |

## Verification checklist

| Check | Result | Basis |
| --- | --- | --- |
| V1 · Deliverables | Pass | Both published module paths resolve. The map, export and proposal controls are present. |
| V2 · Interfaces and behavior | Findings | The table records observed differences in map output, proposal handling and re-entry. |
| V3 · Frozen test matrix | Findings | The test at `test/note-neighborhood.test.mjs:1659` collects a callback. Its export assertions at line 1685 compare strings. It never drives the modal through cancel, submit and tray inspection or invokes a Mermaid parser. The approval test at line 2254 starts its competing proposal after the first approval completes. Freeze lines 90 and 92 require those behaviors. |
| V4 · Scope | Findings | The idempotency lookup at `hub/proposals-store.mjs:192` applies to any proposal carrying a key, including sources outside the map fix. |
| V5 · Retained requirements | Findings | The freeze digest verified. ISR5–ISR9 identify retained requirements the implementation still misses. |
| V6 · Governance | Findings | The roadmap correctly holds DONE at `docs/KNOWTATION-ROADMAP.md:126`. The handover's claim at `docs/KNOWTATION-OVERSEER-HANDOVER.md:3` that all nine findings are fixed exceeds the reviewed behavior. |
| V7 · Safe defaults | Blocked | ISR2 and ISR3 require human review of proposal preconditions and restricted map output. |
| V8 · Evidence and claims | Findings | The ledger entry, tested file set and focused test log verified. The full-catalog claim at `docs/reviews/2026-12-12-note-map-open-b-isr-fix-bv-round4-pass.md:23` conflicts with the observed 501-note result. |

## Evidence

| Type | SHA-256 | Reference |
| --- | --- | --- |
| Frozen artifact | `247f31b92227597695b5cf326815e734cfd7602230e6d9a4dab559c46db93f35` | Recomputed the kit's canonical digest. The frozen flag and passing specification stamp match. |
| Reviewed subject | `7206d7259967bd61b790da15644acdd26c4523df0c33b972a9294e956b560f6b` | Recomputed from the ten paths in fixer-report order, each path and its file bytes terminated by NUL. |
| test_output | `7144ee1667a64f928db60da3e53a994fd50fe9d8d40cf72badaf746efcf5d7ef` | Rehashed the fixer's saved `/private/tmp/note-map-isr-fix-test.out`. Its focused run reports 44 passed, zero failed, seven groups. This review used that log and the independent synthetic checks described above. |
| Round-four verification entry | `2244841547ae1a2997399862f55f5bf6231ae23d34d40e41ff1e69f0eb32448c` | Mode B matched this entry for the phase and frozen spec. |
| Round-two independent review | `d84d75ad0ec3d341692b4733b8d95bc444c0fd3651b0f53ef6d0e65f4509bec2` | The ledger binds this blocked verdict to round four. The chain verified after append. Mode D returned exit 38 because DONE requires an independent pass. |

Independent actor `01a26c29-ddcb-75f0-8467-0ce749f45f00`. Producer `note-map-open-b-isr-fix-bv-round4`. The reviewed revision and branch come from Muse because the kit's general status command expects a Git checkout in this linked worktree.
