# Build verification — NOTE-MAP-OPEN-b round 4

**Verdict:** pass (V1–V8). V9 does not unlock DONE.
**Frozen spec:** `docs/NOTE-MAP-OPEN-FREEZE.md` (`frozen: true`, digest `sha256:247f31b92227597695b5cf326815e734cfd7602230e6d9a4dab559c46db93f35`)
**Diff scope:** fixer for the nine citations in `docs/reviews/2026-12-12-note-map-open-b-isr-round1-blocked.md`
**Session:** builder/fixer. This pass does not mark NOTE-MAP-OPEN-b DONE.

### Findings

None for V1–V8.

### Evidence

| type | sha256 | ref | notes |
| --- | --- | --- | --- |
| test_output | `7144ee1667a64f928db60da3e53a994fd50fe9d8d40cf72badaf746efcf5d7ef` | `node --test test/note-neighborhood.test.mjs` | 44 passed, 0 failed |

`subject_sha256` `7206d7259967bd61b790da15644acdd26c4523df0c33b972a9294e956b560f6b` binds, in order: `web/hub/note-map-propose.mjs`, `lib/note-neighborhood.mjs`, `web/hub/note-map.mjs`, `web/hub/hub.js`, `web/hub/hub.css`, `web/hub/note-map.css`, `test/note-neighborhood.test.mjs`, `lib/write.mjs`, `hub/server.mjs`, `hub/proposals-store.mjs`.

| Check | Result | What was verified |
| --- | --- | --- |
| V1 | pass | Propose helpers are `web/hub/note-map-propose.mjs`, imported by the renderer at `web/hub/note-map.mjs:9` as `./note-map-propose.mjs`. The browser no longer fetches `/lib/`. |
| V2 | pass | Absent-fingerprint approval ignores a client `base_state_id` (`hub/server.mjs:3620`) and writes with exclusive create (`lib/write.mjs:159`, `hub/server.mjs:3722`). Hidden saved targets are resolved against the full vault path list before the scope filter (`lib/note-neighborhood.mjs:1666`). One pending map proposal per intent (`hub/proposals-store.mjs:196`). The source body is re-read (`web/hub/hub.js:4177`). Expansion uses the filtered picture (`lib/note-neighborhood.mjs:835`). Known passages require a heading the note already records. Mermaid is one pass over displayed rows (`web/hub/note-map.mjs:353`). Re-entering the map recenters the open note (`web/hub/hub.js:4287`). |
| V3 | pass | Seven groups, 44 tests. They cover exclusive create, a forged fingerprint, a hidden target, an ambiguous basename, a filtered expand, one proposal id for a repeated draft, literal Mermaid text, and the map re-entry source. |
| V4 | pass | Fixes stay on the nine citations. Exclusive create applies only when the stored fingerprint is the absent-note id. Ordinary edits keep the previous approval check. |
| V5 | pass | Freeze requirements for propose, Mermaid, filters, and re-entry remain. The phase is not marked DONE. |
| V6 | pass | Roadmap and handover say the fixes landed and DONE still waits on a new independent review. |
| V7 | pass | No secrets. A lost race cannot overwrite an existing note. Mermaid drops directive blocks and `http` URLs and encodes `<` and `>` so a label is not a raw script tag. |
| V8 | pass | Test output hash above. Ledger `verification_evidence` round 4 entry_hash `2244841547ae1a2997399862f55f5bf6231ae23d34d40e41ff1e69f0eb32448c`. |
| V9 | not unlocked | ISR is required. This chat is the fixer. A new chat must record `independent_second_review` with a different `actor_session_id`. |

### Honest summary

The nine blocked findings are fixed on `task/note-map-colors`. The map module loads from the Hub folder. Approving a still-absent proposal cannot replace a note that appears in the meantime, and a later approval cannot swap in a weaker fingerprint. A note outside the reader’s scope is omitted instead of shown as missing. Repeating one map draft returns the same pending proposal. Ambiguous or stale links do not open a draft. A filter hides a note before expansion can pull it back. A known passage is used only when that note already has that heading. Mermaid keeps the words on the screen, including quotes and brackets, and drops directives and web addresses. Opening the map again centers the note that is open. The phase is not done until a different chat reviews this fix.
