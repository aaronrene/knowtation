# Build verification — NOTE-MAP-OPEN-b round 5

**Verdict:** pass (V1–V8). V9 does not unlock DONE.
**Frozen spec:** `docs/NOTE-MAP-OPEN-FREEZE.md`
**Diff scope:** the remaining citations in `docs/reviews/2026-12-12-note-map-open-b-isr-round2-blocked.md`
**Session:** builder/fixer. This pass does not mark NOTE-MAP-OPEN-b DONE.

### Evidence

| type | sha256 | ref | notes |
| --- | --- | --- | --- |
| test_output | `f1850df345be6c99681c5649618de1c8cb69c21a06ab1f71ed2052359a922223` | `node --test test/note-neighborhood.test.mjs` | 44 passed, 0 failed |

`subject_sha256` `3ca7e933afb265d8b6ea51426b8e02ecc29272baad87e2e23b94b282e83e5c0c` uses the same ten-file order as round 4.

Ledger `verification_evidence` round 5 entry_hash `f4c4a72183fd55e61c0bc7253a33e27a75bc926f90d498133af2646be8c6ca31`.

### What changed

- A saved note past the 500-note graph cap, or outside the reader’s scope, is no longer labeled missing. The existence check uses the full vault path list. A name that is truly absent can still be proposed.
- A map proposal is stored with the absent-note fingerprint. A different fingerprint is refused. Approval still uses exclusive create.
- A new draft key is a new proposal. The same key, for the same author, returns the existing one. Another author’s proposal is left alone.
- `[[Atlas]]` no longer matches `[[Atlas Index]]`.
- Expanding a visible note does not make a filtered-out neighbor expandable.
- A meaning line names a known passage once. It does not also call that passage a written link.
- Mermaid encoding escapes its own marker, so two different titles stay different.
- Opening the map with no note open shows the chooser.

### Honest summary

These are the round-2 gaps, closed on `task/note-map-colors`. The phase stays open until a different chat reviews this revision and records a pass.
