# Build verification — Explore segment selection, round 2

**Verdict — pass.** BV1 and BV2 closed on Muse `feat/explore-segment-selection` at `205312ba2041`. The two requested suites passed all 66 tests, with zero failures and zero skips.

The contract is “Next map phase” in the Knowtation roadmap. The feature branch starts at `02832bf491be`. Round two reviews the fixes from `9ff45b05b25e` to `205312ba2041`. [Roadmap acceptance criteria](../KNOWTATION-ROADMAP.md#next-map-phase--model-auto-build-verification-passed-on-featexplore-segment-selection) · [Round-one findings](./2026-12-17-explore-segment-selection-bv-round1.md)

## Round-one findings

| Finding | Round-two observation |
| --- | --- |
| BV1 · Held Enter or Space | In separate signed-in Chrome sessions, Tab from the map focused Beacon–Chart. The first keydown selected its two rows and focused **Open Beacon**. Three trusted repeat keydowns and the keyup reached that button. The reader stayed closed and the browser issued zero note requests through release. A fresh press of the same key opened the reader and issued exactly one GET for `beacon.md`. |
| BV2 · Click after drag | A mouse drag starting between Beacon and Chart changed the projected endpoints and left **All connections** selected. Chrome delivered its native trailing click to the map stage under pointer capture. On a second drag, the verifier also dispatched a click directly to the segment while the release event was bubbling. That click left all three rows visible. After each drag, a standalone click on Beacon–Chart, with no intervening pointerdown, selected exactly its two rows. The reader stayed closed. |

## Roadmap acceptance

The four-note walkthrough exposed two named segments with one Tab stop. Left and Right moved focus between them. A pointer click on Beacon–Chart showed “Beacon links to Chart with a markdown link.” followed by “Beacon links to Chart with a wiki link.” Moth–Lamp showed only “Moth links to Lamp with a wiki link.” Starting with Connections collapsed and filtered to Moth, Enter on Beacon–Chart opened the fold and focused its first Open button. Tabbing into the wiki row changed the button’s accessible description and switched the highlight from dashed to solid. The neighborhood test also asserts that Moth–Lamp stays dim in both rows.

Inspection preserved the reader, camera coordinates and four-note count. **All connections** restored the original three rows and removed the temporary pair choice. The grouping test covers reversed endpoints, row order, a separate crossing pair and note names containing markup and quotes. The renderer escapes note-derived HTML and assigns the temporary option label with `textContent`. The feature diff covers the Hub renderer, CSS, neighborhood tests and documentation. Map history stays a separate phase.

## Evidence

| Type | Artifact | SHA-256 |
| --- | --- | --- |
| Test output | [Neighborhood and PDF suites](../evidence/explore-segment-selection/round-2/regressions.tap) | `97772cb2ec40d4f1cd12625b3e46255c6ff4d75291163b23c2e24c80bc6e3e49` |
| Test output | [Chrome walkthrough, keyboard and pointer traces](../evidence/explore-segment-selection/round-2/browser-trace.txt) | `4060f49e4707e6244483f7942770cc0c039a248cd4a6360e407c4a513396e3ee` |
| Screenshot | [Beacon–Chart with keyboard focus](../evidence/explore-segment-selection/round-2/segment-focus.png) | `a11122727e67843e7c58fedeb5713941602a6894798d1eae67b780c909694140` |

The tests ran with loopback access using `node --test --test-reporter=tap test/note-neighborhood.test.mjs test/pdf-text.test.mjs`. The browser used a disposable signed-in Hub and reduced motion. The held-key runs used repeated browser keydowns before one release. The later standalone clicks used DOM events with `detail: 0`.

Overseer Kit 0.1.0 (source revision `bef115d`, matching the version in this checkout’s lockfile) verified the ledger chain and matched the round-two evidence entry `85c5d75fc903713fd56efe20c3c70363430b43d57578bde4046dc7ff68fa3585`. The globally installed CLI rejects this checkout’s `kit` configuration. Kit footprint status is unverified in this Muse worktree. The implementation passes V1–V8. For formal DONE, V9 still needs an independent-review ledger entry tied to the builder session ID. The handover and Muse commit identify the build agent without supplying that session ID.
