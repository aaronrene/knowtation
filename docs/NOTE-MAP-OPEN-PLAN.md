# Note map — plan before the build

**Status:** research and plan. This file is not a freeze and it is not a build.
**Date:** 2026-12-12
**Branch:** `task/note-map-colors`
**Next session:** a new **Thinking** chat for **NOTE-MAP-OPEN-a**. Paste the fence in `docs/KNOWTATION-OVERSEER-HANDOVER.md`. That chat freezes all three slices below, then runs freeze review until the verdict is pass. The first Auto chat builds slice 1 only.

The public homepage stays a labeled sample. The signed-in Hub is where a circle opens a note. One vault. The existing graph only. A client does not supply the graph.

## What the first build includes

These are the habits people already have, matched to tools Knowtation already has.

| Habit | What to build |
| --- | --- |
| Click a circle and the note opens | In the signed-in Hub, a filled circle opens that note in the reader that already exists. The sentence under the picture opens the same note. Enter on the selected circle does too. |
| The public picture is a sample | The homepage click keeps pinning the circle. It does not open a note and it does not read a private vault. |
| Bigger means more connections | Radius is already 11 when nothing leads back, and grows with the square root of that count up to 36. Make that difference easier to see. The legend says: bigger means more notes point here. |
| Hover shows the connection | Already built. Hover names up to three sentences for the lines that touch the circle. Keep it. |
| Tags | A **Show tags** switch, off at the start. It adds a circle only for tags already on the notes in view, with its own line style, and a cap so one popular tag cannot become the center of the vault. |
| Files | A **Show files** switch, off at the start. It adds the files attached to the notes in view, as squares. Those squares stay out of paths and out of the size count. |
| Groups have colors | Project stays the default color. A **color by tag** switch recolors from a tag the note already has. |
| Filters combine | Allow one place filter (a tag or a project) together with one line type. The picture says how many notes matched, including zero. |
| Related by meaning | When a note is open, show up to eight “close in meaning” lines. The sentence still says this was not a link anyone wrote. Name the passage when a section is already known. The long search stays the search box. |
| Memory | Memories that cite the open note can sit beside it as their own mark. They are not notes, and they do not appear on the overview of the whole vault. |
| The useful picture is local | The signed-in map opens on the neighborhood of the note you have open. The orbit overview stays available. Depth stays 1, with 2 as the second step. |
| Domain circles | A dashed circle does not open a note in this build. It stays the labeled drawing until a saved community, event, place, persona, or topic exists. |
| Missing notes | A link to a note that does not exist does not create one. |

The layout stays settled. Linked notes pull together, the others push apart, and then the picture holds still so a sentence and a circle stay paired and the overview can be turned. Hover, zoom, and drag stay.

## Same freeze, later build slices

The Thinking session specifies these in the same freeze. They are built only after the earlier slice has build verification **pass**.

| Later item | Why it is worth keeping | Why it waits |
| --- | --- | --- |
| Previous and next along a causal chain or a follows chain | Breadcrumbs (474,143 downloads) and ExcaliBrain (366,862) are used because people want to walk a typed relationship, not stare at every link at once. | The data is already on the notes. It is a trail on the open note, and it can follow the first build. |
| Expand one circle | Juggl and NosyGraph exist because a depth slider for the whole picture still shows too much. People want to open the neighbors of one circle. | Hops of 1 and 2 already exist. Per-circle expand is a second interaction. |
| Propose a note for a missing link | People use unresolved circles as a to-do list. | Creating a note is a write. It stays on the approval path. The first build only refuses the silent create. |
| A Mermaid picture of the open note’s neighborhood | Agents and people can read the same sentences. A small diagram of those sentences is an export, not a second map. | The sentence list already exists. Export comes after the click works. |
| Drag a hub and leave it there | People lose the picture when every open rearranges it. | This map already lays the same graph out the same way. Manual pins are only needed if that stable layout is not enough. |

## What stays out

| Left out | What the research said |
| --- | --- |
| Circles that keep drifting | The repeated complaint is that the picture rearranges and visual memory dies ([r/ObsidianMD, April 2026](https://www.reddit.com/r/ObsidianMD/comments/1sf2msz/3_years_in_still_not_sure_if_im_using_graph_view/), [October 2025](https://www.reddit.com/r/ObsidianMD/comments/1o8a9u2/persistent_graph/)). A settled layout answers that. Drift would fight the turn and the sentences. |
| A second 3D physics engine | 3D Graph has 85,464 downloads and its last release is about three years old. The overview here is already a picture you can turn. |
| Colors from a search query you type | Project color, plus one tag color switch, covers the groups people use. A query language is a second product. |
| A history slider | This is not an Obsidian graph habit. The map can already say what changed between two snapshots, in words. |
| A chat inside the map | Copilot (4,385,707 downloads, 8,088 stars) is a separate chat over the vault. The map opens the note. The chat stays the Hub. |
| Copying every reverse link into frontmatter | People with large hubs already worry that the note header becomes huge. Inbound links are computed for the picture. |
| Images as the face of every circle | A file switch that shows the file name is enough for the first build. |

## Research, checked 2026-12-12

Counts are all-time downloads from the Obsidian community page or Obsidian Stats unless another source is named. Stars and forks are from Obsidian Stats.

| Source | Count | What people use it for | What we take |
| --- | --- | --- | --- |
| [Smart Connections](https://community.obsidian.md/plugins/smart-connections) | 1.2 million on the community page. Obsidian Stats: 1,292,861 downloads, 5,594 stars, 349 forks. | Related notes and excerpts while you write, as a list and a small graph. Local embeddings. Hide, pin, and drag a match into the note. | Meaning stays a short list beside the open note, with the passage named when we have it. The cap stays. A large vault should not re-index on every keystroke. [Reddit, August 2025](https://www.reddit.com/r/ObsidianMD/comments/1n2rg5u/smart_connections_plugin_is_super_laggy_any_fix/), reports lag on large vaults. |
| [Copilot](https://www.obsidianstats.com/plugins/copilot) | 4,385,707 downloads, 8,088 stars, 792 forks. In the week of 2026-10-18 it was the most downloaded plugin that week (208,180). | Chat, search, and agents over the vault. | The agent receives the same neighborhood sentences a person sees. The map does not become the chat. |
| [Breadcrumbs](https://www.obsidianstats.com/plugins/breadcrumbs) | 474,143 downloads, 860 stars. Current in 2026. | Typed links (`up`, `down`, `next`, `prev`) and a trail, a tree, and previous/next. The core graph only shows that two notes link. | Previous/next on a causal chain or a follows chain is a later build. The first build already draws those types as different lines. |
| [ExcaliBrain](https://www.obsidianstats.com/plugins/excalibrain) | 366,862 downloads, 1,009 stars. | Parent, child, sibling, and friend around one note. [Reddit, August 2025](https://www.reddit.com/r/ObsidianMD/comments/1mn71c3/plugins_that_augment_the_graph_view/), prefers it to the native local graph. [Reddit, January 2026](https://www.reddit.com/r/ObsidianMD/comments/1qb7h9h/juggl_no_longer_maintained/), says its hierarchy stops at about three levels. | The signed-in default is the neighborhood of the open note. Depth stays 1 and 2. |
| [Juggl](https://community.obsidian.md/plugins/juggl) | 143k downloads. Last update about three years ago. | Pin, expand, hide, typed edge labels, saved workspaces. | [Reddit, January 2026](https://www.reddit.com/r/ObsidianMD/comments/1qb7h9h/juggl_no_longer_maintained/) and [September 2025](https://www.reddit.com/r/ObsidianMD/comments/1nqts1v/juggl_replacement/) treat it as unmaintained and glitchy on larger vaults. Take the idea of expanding one circle. Do not take the engine. |
| [Extended Graph](https://www.obsidianstats.com/plugins/extended-graph) | 88,630 downloads, 250 stars, 24 forks. Last release about a year before this note. | Pin hubs, save a view, filter by tags and properties. [Reddit, October 2025](https://www.reddit.com/r/ObsidianMD/comments/1o8a9u2/persistent_graph/), points here when a persistent-graph plugin is too clumsy. | Our layout is already the same every time for the same graph. Manual pins wait. |
| [3D Graph](https://www.obsidianstats.com/plugins/3d-graph) | 85,464 downloads, 392 stars, 38 forks. Last release about three years ago. | A force-directed 3D picture. | The turnable overview covers the cluster view. A second physics engine stays out. |
| [NosyGraph](https://www.reddit.com/r/ObsidianMD/comments/1wjssnw/plugin_intro_nosygraph_an_obsidian_graph_for/) | New in September 2026. No download count collected. | Typed links, lenses, expand and collapse, saved views. Built because the native graph is slow to open on a large vault. | Modes we already have (neighborhood, path, thread, one project) are the lenses. A saved-view editor waits. |
| Core graph, forum | [April 2026 thread, 54 points](https://www.reddit.com/r/ObsidianMD/comments/1sf2msz/3_years_in_still_not_sure_if_im_using_graph_view/) and [March 2025, 35 points](https://www.reddit.com/r/ObsidianMD/comments/1j3a8n9/is_graph_view_really_useful_for_you/). | The global graph is pretty and rarely useful. The local graph, filters, and color by tag are what people keep. One comment wants the gap between “search says these are related” and “I never linked them.” | That gap is the meaning line. The homepage orbit is the poster. The daily picture is the open note. |

A September 2026 catalog also lists Claudian, a local-agent plugin, and Local REST API with MCP among large installs. Those counts were not re-read from Obsidian Stats on this date, so they are not used as figures here. The Local REST API page does show a recent path-traversal fix. That is one more reason the map keeps one vault and refuses a client-supplied graph.

Obsidian’s own help, [Graph view](https://obsidian.md/help/plugins/graph), still describes the core picture: circles are notes, lines are internal links, a bigger circle has more notes pointing at it, and a click opens the note. Tags and attachments are switches. The local graph adds depth.

## How the sessions run

1. **NOTE-MAP-OPEN-a, Thinking. New chat.** Freeze slice 1, slice 2, and slice 3 from this plan. Include the seven-tier test matrix. Run freeze review until pass. Do not build.
2. **NOTE-MAP-OPEN-b, Auto. Another new chat.** Build slice 1 only. Build verification passes before anyone marks that slice done.
3. **Slice 2 Auto.** Previous/next, then expand-one-circle. Only after slice 1 verification passes.
4. **Slice 3 Auto.** Propose a missing note through the approval path, then the Mermaid neighborhood. Only after slice 2.
5. **Domain, parked.** Dashed circles become saved community, event, place, persona, and topic records when those records exist. KD-P1 stays at FINDINGS. This plan does not start domain Auto.

Open the Thinking chat fresh. The research chat that wrote this plan does not do the freeze.

## December 16 usability follow-up

The homepage review found two circles with one incoming note and different stored radii. Both public pictures now come from the current Explore projection. History 8 and Roads 5 each have a base radius of 21. Rooms has twelve incoming notes and keeps its label. The Hub uses the same direct count when ranking persistent Explore labels, with path order breaking ties.

Connection rows highlight one directed pair of endpoint keys and its relationship type. This distinguishes two different lines between the same notes. The color key follows the selected color mode. Selecting an unresolved square displays its authored sentence and preserves the current neighborhood and expansion.

After changing the projection or sample notes, run `node scripts/write-note-map-homepage-sample.mjs` and commit both generated JSON files with the change. Run `node --test test/note-neighborhood.test.mjs` to compare both bundled pictures with freshly generated projections and exercise the row, color, and square interactions. For the reader’s controls, see the [Hub guide](../hub/README.md#reading-the-note-map).
