# Hosted map read

**HOSTED-MAP-a · Thinking · 2026-12-17 · `feat/hosted-map-a`**

The signed-in Hub already draws a picture. On the hosted gateway that picture URL is handled as a request for one note, so the canister answers 404 and the panel prints `Not found`. This artifact is the ground truth for **HOSTED-MAP-b**. It does not add the route.

```yaml
phase: HOSTED-MAP-a
outputs:
- id: hosted-map-freeze
  path: docs/HOSTED-MAP-FREEZE.md
  frozen: true
frozen_inputs:
- id: note-map-open
  path: docs/NOTE-MAP-OPEN-FREEZE.md
  notes: A generic note-by-path response cannot stand in for the picture. An unavailable backend shows an unavailable notice.
- id: seven-tier-test-policy
  path: .overseer/policy/test-tiers.yaml
review_stamp:
  gate: mechanical
  reviewed_at: '2026-12-17T23:19:02Z'
  mechanical_verdict: pass
  produced_by: checklist_engine
  provider_kind: rule_engine
  reviewer_mode: agent
  reviewer_model: null
  reviewer_provider: local
  checklist_ids:
  - C1
  - C2
  - C3
  - C4
  - C5
  - C6
  - C7
  - C8
  checklist_source: builtin
  findings_count: 0
  override_applied: false
  kit_version: 0.1.0
  artifact_digest: sha256:c46870376e3d65bbcd6ae69c408f8be274c10a6a84f17160984a6a00b94f07e0
```

HOSTED-MAP-b is a fresh Auto chat. It implements this contract and stops. It does not deploy, push staging, flip an environment variable, change the public homepage sample, or start map history.

## Route

The hosted picture is one method and one pathname.

| Piece | Value |
| --- | --- |
| Method | `GET` |
| Pathname | `api/v1/notes/map` |
| Vault | Request header `X-Vault-Id`. Missing or blank means `default`. |
| Identity | The gateway's existing caller id from the bearer. Never a user id from the query, the body, or a client `x-user-id` header. |
| Success body | The picture object below. `Content-Type` JSON. `Cache-Control: private, no-store`. |

The pathname match ignores the query string and one trailing slash. These are not the picture, and they stay on the existing single-note proxy:

- `api/v1/notes/map.md`
- `api/v1/notes/folder/map`
- `api/v1/notes/map/extra`
- any other method, including `DELETE` and `PUT` of a note whose path is `map`

Register both of the following. Either one alone can still treat the picture as a note.

1. An Express `GET` handler for that pathname, placed with the facets handler and before the `app.use` fallback that calls `proxyToCanister` (`hub/gateway/server.mjs:3037`, `hub/gateway/server.mjs:4974`).
2. Inside `proxyToCanister`, the `GET` branch that sends every `api/v1/notes/…` path except facets to the single-note reader (`hub/gateway/server.mjs:3892`) also excludes this exact pathname. The canister's own router treats that suffix as a note (`hub/icp/src/hub/main.mo:408`, `hub/icp/src/hub/main.mo:1109`). The picture handler must not call that note URL.

A note that is actually stored at path `map` remains a note in the caller's vault. The list used to build the picture includes it. The picture's `nodes` or `choices` carry its path and title when the caller may see it. The HTTP response of `GET api/v1/notes/map` is the picture object, never `{ path, frontmatter, body }` and never `{ error: "Not found" }` merely because that note exists or does not exist. `GET api/v1/notes/map.md` still returns the single-note document for a note stored at `map.md`.

This phase does not add a second URL for the body of a note stored at path `map`. The local Hub already reserves that exact pathname for the picture (`hub/server.mjs:2772` before `hub/server.mjs:2830`). Opening that one path from a circle is unchanged client code and is not this phase.

## Query

The handler reads the query the current Hub already sends from `readControls` (`web/hub/note-map.mjs:1715`) and `renderVaultMap` (`web/hub/hub.js:4234`). Unknown keys are ignored, except the refused keys in the next section, which are rejected before any canister read.

| Query | Accepted values | Picture effect |
| --- | --- | --- |
| `focus` | Vault-relative path | Neighborhood center. Empty in Neighborhood yields the chooser notice below. |
| `mode` | `neighborhood`, `explore`, `atlas`, `thread`, `path` | Anything else is `neighborhood`. |
| `hops` | `2` or `2` as a number | Any other value is one hop. |
| `link_type` | `wikilink`, `markdown`, `follows`, `summarizes`, `causal_chain` | Anything else clears the line filter. |
| `tag` | String | Place filter in every mode, including Atlas. |
| `project` | String | Place filter when `mode` is not `atlas`. When `mode` is `atlas`, it is only the atlas boundary (`shapeVaultPicture` input `project`) and `filters.project` is null, matching `loadVaultPicture` (`lib/note-neighborhood.mjs:1896`). |
| `folder` | String | Atlas folder boundary. |
| `hubs` | `1` or `true` | Hubs-only filter. |
| `unlinked` | `1` or `true` | Unlinked-only filter. |
| `show_tags` | `1`, `1` as a number, or `true` | Tag rings from tags already on the loaded notes. |
| `show_files` | `1`, `1` as a number, or `true` | Echoed on `filters.showFiles`. No file marks. There is no hosted attachment read. |
| `path_to` | Vault-relative path | Second note for `mode=path`. |
| `expand` | One string, or repeated strings | Same expansion list the local reader passes through `expandQuerySelections` (`lib/note-neighborhood.mjs:525`). |
| `chain` | String | Causal-thread id. When absent, thread mode uses the focus note's `causal_chain_id`. |
| `motion` | `recenter` | Any other value is `still`. The Hub also sets recenter on the object it draws (`web/hub/hub.js:4253`). |
| `vault_id` | Present only as a check | Equal to the header vault is ignored. Different is a one-vault refusal. The header remains the only vault that is read. |

The per-note **Show connections for** control and the Explore segment target do not add query fields. They filter the picture the server already returned (`web/hub/note-map.mjs:1559`, `web/hub/note-map.mjs:701`). The server must not collapse coincident edges into one and must not pre-filter the edge list down to one note.

## JSON the Hub already draws

Return the object `shapeVaultPicture` already returns (`lib/note-neighborhood.mjs:1668`). Do not wrap it. Do not add a client graph. Do not run `withDomainPreview`. The public homepage sample stays the bundled pictures.

`renderVaultMap` treats a body whose `nodes` is not an array as unavailable (`web/hub/hub.js:4249`). On HTTP status other than success it prints `error` (`web/hub/hub.js:978`). A readable picture, an empty picture, and an unavailable backend are therefore HTTP 200 with `nodes` as an array. `list` is the same sentences as `edges`, in the same order (`lib/note-neighborhood.mjs:1664`).

Fields the current drawing uses:

| Field | Role |
| --- | --- |
| `nodes[]` | Circles and other marks. Saved notes use `kind: "saved"`, `key`, `path`, `title`, `name`, `label`, `project`, `tags`, `x`, `y`, `z`, `r`, `labelVisible`, `quiet`, `pointed`, `inbound_count`. |
| `edges[]` | Lines and reading rows. Each explicit edge has `from`, `to`, `type`, `sentence`, `dash`, `arrow`, `x1`, `y1`, `x2`, `y2`. `list[]` repeats `sentence` in that order. |
| `mode`, `wide`, `focus`, `hops`, `vaultId` | Explore is `mode: "explore"` and `wide: true`. The frame and the hop buttons read these. |
| `matched`, `matched_note_count`, `notice`, `sizeLegend` | The count line, the notice, and the size legend. |
| `filters` | `linkType`, `tag`, `project`, `hubsOnly`, `unlinkedOnly`, `showTags`, `showFiles`. The Filter and Tag controls restore from these. |
| `choices[]` | `{ path, title }` for the Note menu. |
| `legend[]` | `type`, `label`, `dash`, `arrow`, `sample`. |
| `direct`, `reliance`, `impact`, `hubSentences`, `walk`, `expanded`, `project`, `folder`, `pathTo`, `motion` | The rest of the existing panel. `walk` uses `causal` and `follows`, each with `previous` and `next`. |

Explore segment selection reads saved-note edges only. One segment is one unordered pair of saved `key`s. Coincident wiki and markdown links between the same two notes stay two edges, two sentences, and two `type` values, with their own `x1`, `y1`, `x2`, `y2`. The client groups that pair (`web/hub/note-map.mjs:850`). The per-note filter reads `edge.from`, `edge.to`, `edge.type`, `edge.sentence`, and each saved note's `key`, `path`, `name`, `title`, and `label` (`web/hub/note-map.mjs:250`).

Neighborhood with no focus returns the existing chooser: `nodes`, `edges`, and `list` empty, `notice` `Choose a note to see what it touches.`, and `choices` for the caller's visible notes. A focus that is missing, unsafe, outside the vault, or outside scope returns the same empty picture with `notice` `That note is not in this vault picture.` Choices list only notes the caller may see. Neither case is HTTP 404.

Explore with no focus still draws every visible saved note and every explicit edge. That is the whole-vault view the Hub already requests. It is not turned into the chooser notice.

An empty authorized vault is a successful read: the chooser notice in Neighborhood, and an Explore picture with zero notes and `0 notes matched`. It is not the unavailable notice.

## How the gateway builds the picture

The picture is computed on the gateway from the canister list for the caller's authorized vault. It is not `loadVaultPicture`. That function refuses to run without a filesystem `vaultPath` (`lib/note-neighborhood.mjs:1830`) and then reads the disk (`mcp/resources/graph.mjs:12`). HOSTED-MAP-b must not pass a `vault_path`, a vault root, or a data directory into that reader, and must not write the canister notes out to a temporary folder to satisfy it.

Add `pictureFromCanisterNotes` in `hub/gateway/hosted-note-map.mjs`. It takes the vault id, the canister note rows, the query, and the scope object. It does not read the filesystem, the network, or `process.env`. The route performs the canister call and then calls this function.

### Who may be read

Use the same caller and vault checks as the hosted note list, with the agent exception below.

- No caller id: HTTP 401 `{ error: "Unauthorized", code: "UNAUTHORIZED" }` and no other fields.
- Header vault not in `allowed_vault_ids` when that array is present: HTTP 403 `{ error: "Access to this vault is not allowed.", code: "FORBIDDEN" }` and no other fields (`hub/gateway/server.mjs:3885`).
- Bearer is `agent_access` and `assertAgentVaultAllowed` is false for this vault: HTTP 403 with that same object, before any canister call. Do not fall through to the caller's id the way the facets handler can when hosted context comes back null (`hub/gateway/server.mjs:2197`, `hub/gateway/access-token-authz.mjs:189`).
- Canister `x-user-id` is the hosted context's `effective_canister_user_id` when that is a non-empty string, otherwise the caller id. `x-actor-id` is the caller id. Also send the same canister auth headers the note-list proxy sends (`hub/gateway/server.mjs:3488`). Do not copy the facets fetch, which omits those auth headers (`hub/gateway/server.mjs:3051`).
- The upstream URL is the canister note list (`hub/icp/src/hub/main.mo:1097`), with no picture query string forwarded. The list body is `{ notes: [{ path, frontmatter, body }], total }`. `frontmatter` may be a JSON string. Parse it with `materializeListFrontmatter`. `body` is the markdown body, not a second copy of the frontmatter.

### Refused client picture

Before the canister call, reject the request when the query or a JSON body contains any of these keys with a truthy value: `vault_path`, `vaultPath`, `vault_root`, `vaultRoot`, `second_vault`, `secondVault`, `other_vault`, `otherVault`, `graph`, `nodes`, `edges` (`lib/note-neighborhood.mjs:124`). Also reject `user_id`, `uid`, `x-user-id`, and `x_user_id` when present in the query or body. A `vault_id` query that is not the header vault is the same refusal. The response is HTTP 400:

```json
{ "error": "A picture is one vault.", "code": "one_vault", "nodes": [], "edges": [], "list": [] }
```

No `choices`, `notice`, titles, paths, counts, or sentences. This matches the local boundary response (`hub/server.mjs:2816`). Do not read the canister on this response.

### Rows that become the graph

Keep a row only when `path` is a string that passes the local relative-path rule: trimmed, at most 512 characters, no NUL, no backslash, not absolute, and no `.` or `..` segment (`lib/note-neighborhood.mjs:93`). Stable-sort the kept rows by path. When two rows share a path, keep the earlier row from the canister list and drop the later one. A dropped or unreadable row adds no title and no edge.

On each kept row set `project` with `effectiveProjectSlug` (`lib/vault.mjs:422`) and `tags` with `normalizeTags` (`lib/vault.mjs:28`). When the scope has a non-empty `projects` or `folders` list, keep only rows `applyScopeFilterToNotes` keeps (`hub/lib/scope-filter.mjs:13`). Apply that filter before any edge is built, as the local reader does (`lib/note-neighborhood.mjs:1836`). A note removed by scope appears in no array and in no sentence.

Build graph nodes `{ path, title, tags, project, vaultId }` from those rows. `title` is the frontmatter title or null. Build edges in this order, then leave their relative order as the builders emit it:

1. `buildNoteLinks` on `{ path, body }` (`lib/note-links.mjs:105`).
2. `buildFrontmatterLinks` on `{ path, frontmatter }` (`lib/note-links.mjs:123`).
3. Causal edges as in `buildKnowledgeGraph` (`mcp/resources/graph.mjs:31`): group by `normalizeSlug` of `causal_chain_id`, skip a group of one, sort the paths, and link each path to the next with `type: "causal_chain"`.

If more than 500 nodes remain, sort by path, keep the first 500, drop edges whose ends are outside that set, and set `truncated: true`, `node_limit: 500`, and `note` to `Graph truncated to 500 nodes; refine with list/search tools.` That cap is `MCP_RESOURCE_PAGE_SIZE` (`mcp/resources/pagination.mjs:2`). The same notes in a different canister iteration order produce the same node array, edge array, and coordinates.

`catalogPaths` is every kept path before the 500-node cap. `catalogComplete` is true on a fully parsed list. Pass the kept note records through as `notes` so unresolved marks and link headings can be read from bodies already fetched. `meaningPaths` is `[]`. `attachments` is `[]`. `memories` is `[]`. Do not call search, the attachment store, or the memory manager. Tag rings still work because the tags are on the notes. File squares and memory diamonds are absent even when `show_files` is set. Explicit wiki, markdown, follows, summarizes, and causal edges are still drawn.

Thread mode builds `chainNotes` from the kept rows, not from `listNotesForCausalChainId`. Match on the chain id above. Sort by date string, then path. Each entry is `{ path, title, date }`.

Then call `shapeVaultPicture` with that graph, the query fields in the table above, and `motion`. Its return value is the HTTP body.

### When the canister cannot be read

If `CANISTER_URL` is unset, the upstream status is not OK, the body is not JSON, or `notes` is not an array: HTTP 200 and an empty picture. `nodes`, `edges`, `list`, `choices`, `direct`, and `impact` are empty arrays. `matched_note_count` is 0. `matched` is `0 notes matched`. `notice` is `The note map is unavailable.` Do not forward the canister status or body. A canister 404 `{ error: "Not found" }` must not reach the Hub. Log the upstream status only. Do not log note titles, paths, or bodies.

A focus whose row was dropped as unsafe or unreadable uses the unreadable-focus notice above, not this unavailable notice, as long as the list itself was read.

## Fail closed

Unauthorized, wrong-vault, disallowed-agent, and one-vault responses contain no note title, path, count, or sentence from any vault, including the caller's. Cross-user isolation is the canister key: user A's list is requested only with A's effective canister user id. User B's notes must not appear in A's picture even when the vault id string and the note paths are the same.

The handler does not write notes, proposals, or billing state. `GET` of this pathname is not a billed operation.

## Out of scope

- Live deploy, staging push, and environment or posture flips.
- The public homepage sample and `withDomainPreview`.
- Map history and `shapeVaultChange`.
- Local `establish-refresh` and issue 341.
- A Motoko change. The list already returns path, frontmatter, and body.
- Changing `loadVaultPicture` so it accepts a missing `vaultPath`.
- Hosted semantic search, attachment files, and memory diamonds.
- Enabling **Propose a note** on the hosted Hub. The page already keeps that action off.

## Seven-tier test matrix

Tests live in `test/hosted-note-map.test.mjs`. They use fixture rows and a fake canister fetch. They do not open a live host, read a private vault, or set a deploy variable. The phrase file+line in this section means each test asserts the behavior cited above, not a screenshot.

One fixture stores a note at path `map` whose title is distinct, with a wiki link to `map.md`, and stores a second note at path `map.md`. Another user's fixture uses a different title, path, and sentence that the first response must not contain.

| Tier | Evidence |
| --- | --- |
| Unit | `pictureFromCanisterNotes` returns `nodes`, `edges`, and `list` for a wiki link and a separate markdown link between the same pair. Path `map` is a saved node, not a `{ path, frontmatter, body }` document. Neighborhood with no focus and with an unknown focus returns the two notices and empty `nodes`. Explore with no focus returns every visible note. Scope drops the other project before edges exist. 501 notes keep 500 sorted paths and the truncation note. `show_files` adds no `kind: "file"` node. An unsafe path is omitted. A truthy `graph` throws before titles are copied into the result. |
| Integration | The gateway `GET` returns 200 and a `nodes` array. The fake canister sees the list URL and the caller's canister user id, never the picture pathname. A note at path `map` does not turn that response into 404 or into that note's body. `GET api/v1/notes/map.md` still returns the `map.md` document through the single-note proxy. Header vault selects the list. `vault_id` that disagrees is 400 with empty `nodes`, `edges`, and `list` and no title. |
| End-to-end | Build one Explore picture from four saved notes. Frontmatter titles are Beacon, Chart, Moth, and Lamp on `beacon.md`, `chart.md`, `moth.md`, and `lamp.md`. Beacon and Chart are joined by both a wiki link and a markdown link. Moth and Lamp are joined by one wiki link. Feed that picture to the existing `noteMapHtml` / `readingRows` path with note-open enabled. Explore shows one segment whose accessible name starts with `Beacon–Chart` and one whose name starts with `Moth–Lamp`. **Show connections for** lists each saved title plus **All connections**. The Beacon–Chart segment's two sentences stay distinct: one says `with a wiki link` and the other says `with a markdown link`. No browser is pointed at the public homepage. |
| Stress | 500 nodes at the cap, a note linked from all of them, and a repeated `expand`. The result stays within the cap. A second identical call does not add nodes. The unavailable-canister branch does not retry the note URL. |
| Data integrity | Shuffle the same rows and call twice. `nodes`, `edges`, `list`, and coordinates match. Scope removal survives the second call. The note at path `map` keeps its title and its edge to `map.md`. |
| Performance | Neighborhood, one focus, one hop, 500 notes of one link each: `pictureFromCanisterNotes` returns in under 250 ms with no network call. That is the local two-hop shaping budget applied to this smaller hop (`docs/NOTE-MAP-OPEN-FREEZE.md` performance row). Do not time Explore layout of 500 notes against that budget, and do not time a live canister. |
| Security | No bearer is 401 and the body has no `nodes`. Wrong `allowed_vault_ids` and a disallowed agent vault are 403 with no title, path, count, or sentence. Two users with the same vault id and the same path `map` see only their own title and sentence. Query or body `graph`, `nodes`, `edges`, `vault_path`, `vault_root`, `second_vault`, and `user_id` are rejected before fetch. A client `x-user-id` header does not change the canister user. A canister 404 body is not copied into the response. `hub/gateway/hosted-note-map.mjs` does not reference `vault_path` or `loadVaultPicture`. The new handler calls `pictureFromCanisterNotes` and the canister list. It does not call `loadVaultPicture`. Do not scan all of `hub/gateway/server.mjs` for `vault_path`; that file already uses the word for other routes. |

## Review record

Review findings cite file+line. A passing stamp records the CLI checklist. The Thinking verdict records the review of this contract.

| Round | Reviewer | Verdict | Resolution |
| --- | --- | --- | --- |
| 1 | Freeze-review loop (Thinking) | findings | F1–F4 fixed in this file. |
| 2 | Freeze-review loop (Thinking) | findings | F5 fixed in this file. The four round-1 fixes still hold. |
| 3 | Freeze-review loop (Thinking) | findings | F6 fixed in this file. F1–F5 still hold. |
| 4 | Freeze-review loop (Thinking) | pass | Re-read the route, query, picture fields, canister read, refusals, and all seven tiers. F1–F6 hold. No open findings. No security, irreversibility, real-money, or Tier-3 escalation. `ok review --freeze` on PATH exits 2 with `unknown_unmapped_settings: config: kit` before the checklist. The same stable checklist engine then returned pass, findings 0. |

Round 1 findings cite `docs/HOSTED-MAP-FREEZE.md` on `feat/hosted-map-a`.

| Finding | Severity / category | Reviewed location | Resolution |
| --- | --- | --- | --- |
| F1 | Major · completeness | `docs/HOSTED-MAP-FREEZE.md:185` | The 250 ms budget is Neighborhood, one focus, one hop. Explore layout of 500 notes is not timed against it. |
| F2 | Major · consistency | `docs/HOSTED-MAP-FREEZE.md:182` | The end-to-end fixture is four named notes with two link types on one pair and one link on the other. |
| F3 | Minor · security | `docs/HOSTED-MAP-FREEZE.md:186` | The source scan is `hub/gateway/hosted-note-map.mjs` plus the new handler's call. The rest of `hub/gateway/server.mjs` is not scanned for `vault_path`. |
| F4 | Minor · data-integrity | `docs/HOSTED-MAP-FREEZE.md:131` | Duplicate paths use a stable sort and keep the earlier canister row. |

Round 2 findings cite `docs/HOSTED-MAP-FREEZE.md` after the round-1 edits.

| Finding | Severity / category | Reviewed location | Resolution |
| --- | --- | --- | --- |
| F5 | Major · consistency | `docs/HOSTED-MAP-FREEZE.md:61` | `tag` stays a place filter in Atlas. `project` is the atlas boundary only in that mode, and `filters.project` is null there (`lib/note-neighborhood.mjs:1896`). |

Round 3 findings cite `docs/HOSTED-MAP-FREEZE.md` after the round-2 edit.

| Finding | Severity / category | Reviewed location | Resolution |
| --- | --- | --- | --- |
| F6 | Minor · completeness | `docs/HOSTED-MAP-FREEZE.md:182` | The four-note fixture sets frontmatter titles Beacon, Chart, Moth, and Lamp. The segment names and the two link sentences are the strings `shapeVaultPicture` already emits (`lib/note-neighborhood.mjs:236`, `web/hub/note-map.mjs:854`). |
