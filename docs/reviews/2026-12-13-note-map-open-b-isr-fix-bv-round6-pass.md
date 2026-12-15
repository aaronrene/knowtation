# Build verification — NOTE-MAP-OPEN-b round 6

**Verdict:** pass (V1–V8). V9 does not unlock DONE.
**Frozen spec:** `docs/NOTE-MAP-OPEN-FREEZE.md`
**Diff scope:** the three behavior gaps in `docs/reviews/2026-12-12-note-map-open-b-isr-round3-findings.md`, plus the competing-approval case already named in the freeze.
**Session:** builder/fixer. This pass does not mark NOTE-MAP-OPEN-b DONE.

### Evidence

| type | sha256 | ref | notes |
| --- | --- | --- | --- |
| test_output | `3f02864f3e823fea8ab2c0a78d814212e954396cd7712126153d16cd0bbbc63c` | `node --test test/note-neighborhood.test.mjs` | 45 passed, 0 failed |

`subject_sha256` `0b90a61d3e8479b778c6e59c4fecf64eb47f85cb67eb99ae84f85f32127b1cb8` uses the same ten-file order as rounds 4 and 5.

Ledger `verification_evidence` round 6 entry_hash `f19fed9feebaca0e7ec5932af92278a70bb97a62c8bf4f1a9a3d34bfc13459a3`.

### What changed

- Clicking Propose reloads the map first. If `shelf/Atlas.md` now exists, `[[Atlas]]` no longer opens a draft for `Atlas.md`.
- A truncated picture may still propose a target the full vault catalog has confirmed is absent. Truncation without that confirmation still refuses.
- A literal `#` is encoded as Mermaid’s `#35;`, so the text `#quot;` survives a Mermaid entity decode. `#hash;` is no longer used.
- Two approvals of the same new path are sent together. One create succeeds.

### Honest summary

These are the round-3 behavior gaps, closed on `task/note-map-colors`. The phase stays open until a different chat reviews this revision. No new browser harness was added.
