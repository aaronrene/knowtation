# Build verification — Explore segment selection, round 1

**Verdict — findings.** The recorded four-note walkthrough is reproducible. Two input sequences still violate the expected activation behavior.

**Review basis.** The contract is “Next map phase” in `docs/KNOWTATION-ROADMAP.md`, lines 46–52. The acceptance criteria are the same on both Muse revisions. The diff from `feat/explore-note-connections` at `02832bf491be` to `feat/explore-segment-selection` at `9ff45b05b25e` changes the map renderer, CSS, neighborhood tests, Hub README, roadmap and handover. Map history is outside this phase.

## Findings

| ID | Severity | Source at the reviewed revision | Observed behavior and regression to cover |
| --- | --- | --- | --- |
| BV1 | Major | `web/hub/note-map.mjs:1522`, `:1582`, `:1431` | Hold Enter on Beacon–Chart. Initial keydown selects the pair and focuses Open Beacon. Before keyup, a repeat keydown reaches the button and issues a GET for `beacon.md`, opening the reader. The recorded Chrome trace shows `repeat=false` on the SVG line followed by `repeat=true` on the button. The regression should verify that releasing the original key leaves the reader alone and that a fresh press opens the note. |
| BV2 | Moderate | `web/hub/note-map.mjs:1241`, `:1301`, `:1531` | Restore All connections, drag from a segment, release, then deliver a standalone click to Beacon–Chart. Chrome kept All connections selected. The drag flag suppresses the next independent click until another pointerdown resets it. The regression should cover a click delivered without a pointer sequence, as can occur with accessibility activation, while still suppressing the drag’s own click. The review exercised the DOM click path directly. |

## Verified behavior

- The disposable signed-in Chrome fixture showed four matched notes and three relationships. Tab from the map reached Beacon–Chart with a visible focus stroke. Left and Right moved the single segment tab stop. The accessible names included both notes and the correct counts.
- A pointer click on Beacon–Chart returned “Beacon links to Chart with a markdown link.” followed by “Beacon links to Chart with a wiki link.” Moth–Lamp returned only “Moth links to Lamp with a wiki link.” Space activated Moth–Lamp. With Connections collapsed and filtered to Moth, Enter on Beacon–Chart reopened the fold, selected the pair and focused Open Beacon. Each row supplied the focused button’s accessible description. Tabbing between rows switched the highlight from dashed to solid. The regression also checks that Moth–Lamp stays dim.
- Inspection preserved the reader state, projected coordinates and matched count. All connections restored the three rows and removed the pair option. A physical drag changed the projection and preserved the list. A fresh explicit Open fetched and opened Beacon.
- The second new test at `test/note-neighborhood.test.mjs:985` checks reverse-direction grouping, a separate crossing pair, row order, and literal titles containing markup and quotes. Note-derived endpoint keys, labels and sentences are escaped during HTML rendering. The temporary option and heading use DOM text assignments. The SVG coordinates rely on numeric geometry computed by the picture layout (`lib/note-neighborhood.mjs:704`).
- Both named regression suites passed, 66/66. The segment test at `test/note-neighborhood.test.mjs:833` uses discrete key events and ends its drag check at pointerup. Those boundaries explain why it passes alongside BV1 and BV2. The roadmap and handover accurately describe their walkthrough and hold the phase for review.

## Evidence

The references below are local artifacts in `/private/tmp/explore-review.JtVuaY/`. The browser replays used a temporary four-note vault and a disposable Chrome profile. The edge-case replay used a second keydown before keyup to produce the browser’s repeat event.

| Type | SHA-256 | Reference |
| --- | --- | --- |
| test_output | `9a131bb0d17523f93cd088e75f5b72619d95948dc5ef43e70c94740e5e3ed651` | `focused.log` — neighborhood and PDF suites with loopback access |
| test_output | `a93323489250050da416ab2d2c92fcfc81d7256dc7f41c13028b03a0c1db9548` | `browser.log` — walkthrough including explicit Open |
| test_output | `a8143e9f6fcb797d37e7549b89bd2cf8dd29e76a465592c79a97b28d09995b72` | `edge-confirmation.log` — both findings and the key event targets |
| screenshot | `f0179139d1826615e4633c376585967a9ee3b13006f297f8bd66084af4b401d2` | `segment-focus.png` — keyboard focus on Beacon–Chart |

The installed `ok status` rejected the repository’s `kit` configuration key, so kit footprint status is unverified. The review covered the two named suites and the browser walkthrough. The build-verification gate remains open.
