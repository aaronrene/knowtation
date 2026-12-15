# Open a note from the map

**NOTE-MAP-OPEN-a · Thinking · 2026-12-12 · `task/note-map-colors`**

The homepage shows a labeled sample. In the signed-in Hub, a reader can follow a circle or its sentence to a saved note. Both actions use the note's vault-relative path, even when two notes have the same title.

```yaml
phase: NOTE-MAP-OPEN-a
outputs:
- id: note-map-open
  path: docs/NOTE-MAP-OPEN-FREEZE.md
  frozen: true
frozen_inputs:
- id: note-map-open-plan
  path: docs/NOTE-MAP-OPEN-PLAN.md
- id: seven-tier-test-policy
  path: .overseer/policy/test-tiers.yaml
review_stamp:
  reviewed_at: '2026-12-12T15:56:45Z'
  verdict: pass
  reviewer_mode: agent
  reviewer_model: thinking-high
  reviewer_provider: local
  kit_version: 0.1.0
  artifact_digest: sha256:247f31b92227597695b5cf326815e734cfd7602230e6d9a4dab559c46db93f35
```

This artifact is the ground truth for three builds. The inputs and source references below are pinned to Muse `67638913`. The test matrix specifies future acceptance evidence.

| Build | Entry condition | Deliverable |
| --- | --- | --- |
| Slice 1 · NOTE-MAP-OPEN-b | Freeze review passes. Start in a fresh Auto session. | Open the note, read its neighborhood and use the view controls. |
| Slice 2 | Slice 1 passes build verification against its column below. | Walk a typed chain and expand one circle. |
| Slice 3 | Slice 2 passes build verification against its column below. | Propose a missing note and export the neighborhood as Mermaid. |

Each build runs its seven tiers locally and records a build-verification verdict before advancing. This review covers the specification alone. KD-P1 stays at FINDINGS. Saved domain records, durable manual pins, drifting physics, a second 3D engine, color by search query, a history slider, reverse links copied into frontmatter, images on every circle and a map chat are outside these slices.

## Shared map and note identity

- **Public sample.** Both homepage variants load only the bundled sample pictures. Clicking a pinnable sample note keeps its selection and hover text pinned, including when the visitor is signed in. The host supplies no note-open action. The sample cannot request a vault, reader, proposal, memory or attachment. See `web/index.html:2332` and `web/hub/note-map.mjs:801`.
- **Signed-in read.** Use the Hub's existing map read, `GET api/v1/notes/map`, and the current caller's authorized vault and readable notes. The server obtains the existing knowledge graph through the vault's trusted read path. The note set and explicit links come from `buildKnowledgeGraph`. Preserve its truncation flag, limit and notice. Apply read scope before selecting endpoints, counts, choices, captions and related records. Reject a supplied graph, nodes, edges, vault root or second vault before reading or resolving anything. Return the existing one-vault refusal with empty picture data. If the active backend cannot serve an authorized picture, show an unavailable notice. The explicit map route currently lives in the Node Hub. A deployment's generic note-by-path response or bundled sample cannot stand in for it. A denied reader or optional source yields no protected label, path, count or sentence. See `hub/server.mjs:556`, `hub/server.mjs:2773`, `mcp/resources/graph.mjs:11` and `lib/note-neighborhood.mjs:1059`.
- **Projection.** Preserve the existing `focus`, `nodes`, `edges`, `list`, `direct` and truncation fields. Bind each drawn relationship and its reading row to stable endpoint keys, type and one server-authored sentence. Keep `list` as the ordered strings for compatibility. Group duplicate mentions of the same typed relationship. Classify each mark as saved note, unresolved target, domain preview, tag, file or memory. Only a saved note has a reader action. Use typed, collision-safe identities for decorations. A label or a DOM path alone cannot make a mark openable. See `lib/note-neighborhood.mjs:628` and `web/hub/note-map.mjs:322`.
- **Layout.** Reuse neighborhood rings and the settled, turnable Explore layout. Linked notes attract and other notes repel during the bounded Explore layout. For identical saved notes, edges, focus, depth, mode and filters, keep note coordinates stable across reloads and input iteration order. For identical overlay selections, expanded paths and semantic/citation results, also reproduce the full picture and sentence order. Hover, selection, recolor and camera moves leave those coordinates in place. Overlays attach around the resulting note positions. Pan, zoom, drag and orbit operate the camera. The finite entrance/recenter motion stops at rest and respects reduced motion. See `lib/note-neighborhood.mjs:381`, `lib/note-neighborhood.mjs:458` and `web/hub/note-map.mjs:836`.

## Slice 1 · Reader and neighborhood

**Open.** The signed-in host supplies one open action to the renderer in every map mode, including Explore. Click a filled saved-note circle, press Enter on that selected circle, or activate its target in a reading row. Each invokes the existing `openNote(path)` exactly once, showing that path's body in the existing detail panel. A relationship touching the focus opens the other note from its sentence. For a line between two non-focus notes, expose each named saved endpoint as a separate keyboard-accessible target. A filled note with no incident row gets a simple reading-row action naming that note. Disambiguate equal titles in action labels with their relative paths. With a non-note endpoint only the saved-note name may open. Keep arrow-key selection, visible focus and hover's first three incident-line sentences. A drag, pan or pinch must never dispatch an open. A deleted or unavailable target yields the reader's unavailable state and zero writes. See `web/hub/hub.js:10323` and `web/hub/note-map.mjs:546`, `:641`.

**Start local.** On entering the signed-in map with an open note, center its current path in Neighborhood at one hop. Two hops is the only depth increase. Follow incoming and outgoing saved typed links for distance. Without an open note show the existing chooser. An unavailable focus or empty vault gives an empty picture and a notice. Keep Explore available by explicit choice. An older request must never replace a newer note's picture or repopulate the previous vault after a switch. See `web/hub/hub.js:4109` and `lib/note-neighborhood.mjs:252`.

**Size.** The legend reads “Bigger means more notes point here.” Drive radius from the number of distinct saved notes directly pointing at this one in the bounded, readable graph. Two link types from one source count once. Self links, transitive-only dependents, meaning lines and decorations add zero. Keep the 11-unit quiet radius and capped square-root growth to 36. Give hubs a visible outline and show small and large circles in the size legend, including in a monochrome view. Preserve the existing transitive reliance/impact explanation separately. Current sizing uses `dependent_count`, while gravity already supplies `inbound_count`. See `lib/note-neighborhood.mjs:32`, `:804` and `lib/selected-note-graph.mjs:39`.

**Color and overlays.** Project is the initial color. “Color by tag” uses the first distinct nonempty tag in lexical order on that note with a stable tag-to-color mapping, and the existing unassigned color for an untagged note. Toggling back restores project colors. Color choices never filter notes. Show tags and Show files are independent switches, both initially off. Derive both overlays after selecting the visible saved notes.

| Mark | Inclusion and appearance | Interaction |
| --- | --- | --- |
| Tag | One small open ring with a tag label and a distinct membership line. Use up to 12 distinct visible tags and at most 8 visible note connections per tag. Choose tags in lexical order and members by canonical note path. Indicate omitted memberships/tags when capped. | Switching it off removes its marks, lines and sentences. |
| File | One labeled square per visible authorized attachment ID linked to a visible note, with a distinct attachment line. Join through `linked_note_refs` and `noteRefFromPath`. Use the stored display label. A loose vault file with no visible owner contributes nothing. | Shows a file name or safe display label. No preview fetch or reader action. See `lib/attachments/attachment-store.mjs:82`, `:194`, `:585`. |
| Memory | Beside the visible open note in Neighborhood only, show a labeled diamond for an authorized vault memory that explicitly cites this exact note through a recorded note path. Match `data.path`, members of `data.paths` or `data.exported[].path`. Deduplicate by event ID. Use a short type/date label. | A citation sentence names the open note. Omit uncited events, title-only matches, other vaults and global events. Use the existing memory read policy and omit opaque or unavailable records. See `lib/memory.mjs:20`, `:103`. |
| Domain / unresolved | Keep the labeled dashed domain circle and existing dashed unresolved mark. Both have no saved-note path. | Selection and hover may explain them. Clicking, pressing Enter or reading their label causes zero opens, creates or proposals. |

Overlay relations, including memory citations, stay outside saved-note degree, pathfinding, hop traversal and matched-note counts. The saved-note endpoint of an overlay sentence remains identifiable. Recompute eligible decorations on filter, focus or vault changes.

**Filters.** Combine at most one place (`tag` or `project`) with one saved line type (`wikilink`, `markdown`, `follows`, `summarizes` or `causal_chain`). Choose the place within the current view, retain only lines with both endpoints there, then apply the line type. With a line type, count distinct saved endpoints of surviving lines. With a place alone, count all saved notes there, including isolates. With neither, count visible saved notes. Print “1 note matched” or “N notes matched”, including zero. An unmatched focus can remain in the reader and contributes zero to the picture. Switching place replaces the prior place. Ambiguous combinations receive a validation notice and cannot silently broaden the view. Preserve the existing standalone hub and unlinked filters and the atlas project/folder boundary. See `lib/note-neighborhood.mjs:567` and `web/hub/note-map.mjs:863`.

**Meaning.** From the open focus in Neighborhood, include at most eight distinct readable, in-graph related notes. Skip the focus, duplicates and any pair with an existing explicit link in either direction. Use the existing ranked semantic results. Keep the distinct, undirected meaning line and the sentence “This is not a link that was written.” If the hit identifies a known passage in that exact target, append its recorded heading to the sentence. Path-only hits carry no passage claim. Preserve existing Markdown fragment wording for written links. Search failure leaves the explicit neighborhood usable. Search-box retrieval and indexing are independent of camera, hover and color changes. Today the hook returns paths only. Preserve that input and allow a hit to carry its verified target/section association. See `hub/server.mjs:2779`, `lib/note-neighborhood.mjs:118`, `:765` and `lib/section-source-note.mjs:40`.

**Agent read.** An authorized read-only agent can request the same focus, depth, place, line type and enabled overlays through the same authenticated map GET. The ordered `list` comes from the same shaped relationship rows as the human connection list. Equal scope and options give identical sentence strings in identical order, including the meaning disclaimer, known passage and memory citations. Reuse the GET query fields `focus`, `mode=neighborhood`, `hops=1|2`, `tag` or `project`, and `link_type`. Add `show_tags=1` and `show_files=1` (absent or 0 means off). Color and camera are presentation only. The reply adds `matched_note_count`. In the same order as `list`, use `edges[].from`, `.to`, `.type` and `.sentence` to identify each reading row and its endpoint actions. Keep the existing sorted saved/meaning rows first, then overlay rows in stable type and endpoint-key order. A standalone note-open action is a navigation control outside the relationship list. Narrower credentials reduce the projection before sentences are built. No chat turn, LLM paraphrase, write, or raw note/memory body is part of this read.

## Slice 2 · Walk and expand

**Previous / Next.** Put two separately labeled pairs on the open note, one for the causal chain and one for follows. Within the readable bounded graph, an edge “A comes before B” means Next from A opens B and Previous from B opens A. “B follows A” means Previous from B opens A and Next from A opens B. Use actual incident graph edges of that type and the same reader action. For these controls, the graph's path-ordered causal edges are authoritative even when the separate Causal thread view orders the same notes by date. Test a fixture where the orders disagree. An end, singleton or missing endpoint disables that direction. At a fork, offer the eligible saved notes sorted by path and let the reader choose. Each click takes one step, including on cycles. Never infer an edge from titles, dates, kinship of tags or a shared project. See `mcp/resources/graph.mjs:34` and `lib/note-links.mjs:122`.

**Expand this circle.** A separate keyboard-accessible action on a visible saved note adds its one-hop, inbound and outbound explicit neighbors from the same bounded graph. Keep the reader, root focus, global depth and filters. Union the eligible results by note path and typed edge, and add only relationships incident to the expanded circle. A second expansion of it adds nothing. Other circles keep their prior neighborhoods. Expansion never invokes Explore, recurses, or starts a fresh vault scan for each neighbor. For Hub/agent replay of a slice 2 neighborhood, repeat the query parameter `expand` with the selected saved paths in selection order. Resolve each against the picture produced so far. Ignore duplicates, refuse unavailable selections, and bound unique expansions by the graph's node limit. Keys express selections only. A changed root or vault clears expansion state. Counts and rows describe the resulting filtered picture.

## Slice 3 · Missing links and Mermaid

**Propose a note.** A distinct “Propose a note” action on an unresolved link opens the existing proposal flow with source note and target for review. The user confirms the intended safe, vault-relative note path and draft before submitting a standard new-note proposal through `POST api/v1/proposals`. Re-resolve the source reference and check whether the target is now saved, hidden or outside the bounded picture. Truncation alone never proves absence. Ambiguous or unverifiable targets stay unavailable. Bind the submitted proposal to the existing absent-note fingerprint (`absentNoteStateId()`, `lib/note-state-id.mjs:45`). The approval path must enforce that saved precondition at creation, including if two approvals race. If a backend cannot enforce create-only apply, keep this action unavailable there. A successful submit leaves a pending proposal and the missing mark. Only explicit approval by an authorized reviewer through the existing review/apply path may produce a note. Cancel, rejection, denied approval, duplicate submission and a target created in the meantime must leave existing notes intact. A successful apply followed by a refresh resolves to one saved note. See `docs/PROPOSAL-LIFECYCLE.md:18`, `:121` and `docs/HUB-API.md:229`.

**Mermaid.** Export the active open-note Neighborhood as local Mermaid flowchart text from the exact ordered rows displayed below the map. Include the relation endpoints, direction for directed lines, non-note shapes and the human sentence on each relation, including known passages. Use stable generated IDs and encode labels as literal text. Preserve visible isolated notes. Exclude off-view notes, hidden overlays, raw bodies, Mermaid directives and clickable URLs. No export fetch, write, external renderer or second layout service. An empty view yields the empty-view message. The same projection produces byte-identical export text.

## Seven-tier test matrix

Use the existing seven groups in `test/note-neighborhood.test.mjs` and extend with focused Hub/browser and proposal fixtures where the behavior crosses those boundaries. Every cell describes evidence due **in that slice**. Run the focused tests plus the repository suite for each build. Use temporary fixture vaults, signed-in test identities, a deterministic semantic provider and the local approval flow. Never use a private vault for evidence.

| Tier | Slice 1 · Reader and view | Slice 2 · Walk and expand | Slice 3 · Propose and export |
| --- | --- | --- | --- |
| Unit | Distinguish saved, unresolved, domain, tag, file and memory keys. Assert direct-inbound radii for 0, 1, 4 and saturation, and exact legend copy. Test tag color, both caps, filter intersection, zero, and known/unknown passages. | Table-test opposite causal/follows directions, endpoints, forks and cycles. Expand one step only and deduplicate by path and typed edge. | Separate a proposal action from selection. Decode Mermaid labels and compare exact text and direction against the rows, including quotes, Unicode and equal titles. |
| Integration | Read the map from a temporary vault through the authenticated Hub route. Match circle/row targets to paths returned by the existing reader. Compare human rows to the agent response. Verify a visible attachment join, an exact memory citation and a path-only vs section-aware meaning hit. | Drive reader → previous/next → new focused picture. Expand one branch with filters active. Assert the reader stays put and another branch stays closed. | Submit through the existing proposal endpoint, inspect pending state, then separately approve and refresh. Reject a second proposal and verify its target remains unresolved. Export the active filtered/expanded projection. |
| End-to-end | In a browser, pin both homepage samples with zero vault traffic. In the signed-in Hub, click a circle, activate a sentence and press Enter on a selected circle with duplicate note titles. Assert the same path/body opens once each. Exercise drag, three hover sentences, Explore, depths 1/2, both switches, color restore, a zero count and inert marks. | Use keyboard and pointer on both chains, choose a fork, reach an end, and expand a single neighbor without changing reader or global depth. | From a real missing mark, cancel then submit and inspect the review tray before approval. Export Mermaid from the same screen and parse locally. Compare human/agent/export sentence order and text. |
| Stress | Use more than the current 500 graph limit, a common tag on all visible notes, shared files, duplicate citations and more than eight semantic hits. Assert truncation notice, caps and bounded fan-out. Interleave focus/vault changes and deliver responses in reverse order. | Expand a high-degree node twice and step through a cyclic follows fixture. Nodes stay bounded by the graph limit and interactions finish one step at a time. | Double-submit one draft, retry after a lost response and export a dense bounded neighborhood. At most one pending proposal per submission intent and one export row per visible relation. |
| Data integrity | Shuffle identical graph input and reload twice. Compare world coordinates, ordered rows and click targets. Check world positions again after settle, hover, camera and recolor. Toggling decorations cannot change saved edges, size, paths, note bytes or frontmatter. | Repeated expansion yields the same node/edge set. Distinct typed edges between the same notes survive. Walking a link leaves the original chain and note bytes intact. | Snapshot the vault before submit, after pending/reject and after approve. Only the approved new note appears. An intervening create survives unchanged. Two competing approvals can create the target only once. Two exports of one projection are byte-identical and leave the vault untouched. |
| Performance | Retain the existing local budgets of <250 ms for the 500-note two-hop shaping fixture and <800 ms for the 160-note Explore fixture. Instrument camera, hover and color changes for zero search/index calls and zero idle layout ticks after settle. | Compare expansion against the chosen node's incident neighbors. Assert zero per-neighbor graph builds and no whole-overview rendering. One walk dispatches one reader open. | Export walks the displayed rows once with zero retrieval or network calls. Opening a draft performs zero writes, and retrying it never fans out into per-neighbor proposals. |
| Security | Refuse caller-supplied graph and vault overrides. Test signed-out, wrong-vault and restricted-note readers, including two vaults with identical paths. No forbidden titles, counts, menus, tags, filenames, passages or memories reach HTML or agent JSON. Labels render literally. Non-notes dispatch zero reader/write calls. | Out-of-scope, stale and non-note targets cannot be walked or expanded. Verify no hidden neighbor appears in branch menus or counts. | Refuse unsafe targets, scope mismatch and unauthorized approval. Recheck target absence at apply. Assert zero direct note writes from the map. Adversarial note text remains inert through local Mermaid parsing. |

## Review record

Review findings cite file+line on the reviewed Muse revision. A passing stamp records the CLI checklist. The Thinking verdict below records the review of the contract.

| Round | Reviewer | Verdict | Resolution |
| --- | --- | --- | --- |
| 1 | Freeze-review loop (Thinking) | findings | Six findings on Muse `338cecf4`, all fixed below. The CLI dry run passed its structural checks. |
| 2 | Freeze-review loop (Thinking) | findings | Two minor wording corrections on Muse `5a1cacb4`. The six previous contract fixes hold. |
| 3 | Freeze-review loop (Thinking) | **pass** | Re-read Muse `ef192e58` against the plan and all seven test tiers. The eight cited findings are resolved. No open findings or escalation. |

Round 1 findings cite `docs/NOTE-MAP-OPEN-FREEZE.md` at Muse `338cecf4`.

| Finding | Severity / category | Reviewed location | Resolution |
| --- | --- | --- | --- |
| F1 | Major · completeness | `docs/NOTE-MAP-OPEN-FREEZE.md:60`, `:66` | Named the query flags, count field, row keys, ordering and replay of expansion selections for the agent. |
| F2 | Major · consistency | `docs/NOTE-MAP-OPEN-FREEZE.md:64` | The causal trail follows the graph's path-ordered edges. Specified a future fixture where this disagrees with the existing date-ordered thread (`mcp/resources/graph.mjs:43`, `:65`). |
| F3 | Major · completeness | `docs/NOTE-MAP-OPEN-FREEZE.md:70`, `:84` | Identified the existing absent-note precondition and the observable outcome when create-only approvals compete (`hub/server.mjs:3593`, `lib/note-state-id.mjs:45`). |
| F4 | Minor · consistency | `docs/NOTE-MAP-OPEN-FREEZE.md:35` | Distinguished stable saved-note positions from sentence ordering when visible overlays change. |
| F5 | Minor · completeness | `docs/NOTE-MAP-OPEN-FREEZE.md:39` | Specified the sentence-list action for an isolated note and disambiguated same-title actions. |
| F6 | Minor · completeness | `docs/NOTE-MAP-OPEN-FREEZE.md:33` | Identified the implemented Node route and the unavailable state for backends without an authorized map read (`hub/server.mjs:2773`, `hub/gateway/server.mjs:3760`). |

Round 2 findings cite `docs/NOTE-MAP-OPEN-FREEZE.md` at Muse `5a1cacb4`.

| Finding | Severity / category | Reviewed location | Resolution |
| --- | --- | --- | --- |
| F7 | Minor · consistency | `docs/NOTE-MAP-OPEN-FREEZE.md:32` | Restricted the sample pin promise to currently pinnable sample notes. Preview marks lack the path used by the click handler (`web/hub/note-map.mjs:335`, `:801`). |
| F8 | Minor · evidence | `docs/NOTE-MAP-OPEN-FREEZE.md:101` | Corrected “added a disagreement fixture” to describe the test specified for slice 2. This phase produced no fixture or test result. |

The linked worktree stores its Muse root in a pointer file. For the mechanical stamp, run `ok review --freeze docs/NOTE-MAP-OPEN-FREEZE.md` on an identical copy in a temporary Muse repository with a local Git mirror, the same config and installed policy. The reviewer used Overseer Kit 0.1.0 at `bef115d`, whose review skills match this worktree. The stamp digest binds the result to the artifact in this branch.
