/**
 * Shape one vault's existing knowledge graph into a note map.
 *
 * The graph is built only by `buildKnowledgeGraph`. Reliance and distance come
 * only from `queryNoteGraph`. This module does not parse a second kind of link.
 * A picture that names two vaults is refused before any node is placed.
 */

import { buildKnowledgeGraph, listNotesForCausalChainId } from '../mcp/resources/graph.mjs';
import { MCP_RESOURCE_PAGE_SIZE } from '../mcp/resources/pagination.mjs';
import { deriveAllAttachments, noteRefFromPath } from './attachments/attachment-store.mjs';
import { applyScopeFilterToNotes } from '../hub/lib/scope-filter.mjs';
import { compareNoteLinks, createNoteLinkResolver, noteLinkReferences } from './note-links.mjs';
import {
  proposeUnresolvedAvailability,
  freshProposePath,
  sourceStillNamesTarget,
  suggestedPathForUnresolved,
  unresolvedBasenameKey,
} from '../web/hub/note-map-propose.mjs';
import { GraphSelectionError, compareNoteGraphs, queryNoteGraph } from './selected-note-graph.mjs';
import { listMarkdownFiles, readNote } from './vault.mjs';

export { freshProposePath, proposeUnresolvedAvailability, sourceStillNamesTarget, suggestedPathForUnresolved };

/** Line style is the signal. Color is not required to tell these apart. */
export const EDGE_STYLES = Object.freeze({
  wikilink: { dash: '', arrow: true, label: 'Wiki link', sample: 'solid line' },
  markdown: { dash: '7 4', arrow: true, label: 'Markdown link', sample: 'dashed line' },
  follows: { dash: '2 3', arrow: true, label: 'Follows', sample: 'dotted line' },
  summarizes: { dash: '12 4 2 4', arrow: true, label: 'Summarizes', sample: 'long dash then dot' },
  causal_chain: { dash: '4 2 1 2', arrow: true, label: 'Causal chain', sample: 'dash-dot line' },
  meaning: { dash: '1 8', arrow: false, label: 'Close in meaning', sample: 'wide dots, labeled meaning, no arrow' },
});

const EXPLICIT_TYPES = ['wikilink', 'markdown', 'follows', 'summarizes', 'causal_chain'];
const MODES = new Set(['neighborhood', 'atlas', 'thread', 'path', 'explore']);
const OVERLAY_TYPES = ['tag', 'file', 'memory'];

/** Human legend for circle size. Quiet is 11. The largest circle is 36. */
export const SIZE_LEGEND = 'Bigger means more notes point here.';

/** Distinct tag marks, then distinct membership lines from one tag. */
export const TAG_MARK_CAP = 12;
export const TAG_LINK_CAP = 8;

/**
 * Overlay lines. They are not saved-note links and they do not change circle size.
 * Dash patterns stay different from {@link EDGE_STYLES}.
 */
export const OVERLAY_STYLES = Object.freeze({
  tag: { dash: '1 4', arrow: false, label: 'Tag', sample: 'open ring' },
  file: { dash: '6 2', arrow: false, label: 'File', sample: 'labeled square' },
  memory: { dash: '3 1 1 1', arrow: false, label: 'Memory', sample: 'labeled diamond' },
});

/**
 * Circle radius in map units. The count is distinct saved notes that point
 * directly at this note. Zero keeps the quiet radius. Growth stops at 36.
 * @param {number} inboundCount
 * @returns {number}
 */
export function gravityRadius(inboundCount) {
  const count = Number.isFinite(inboundCount) ? inboundCount : 0;
  if (count <= 0) return 11;
  return Math.min(36, 15 + Math.round(Math.sqrt(count) * 6));
}

/**
 * @param {number} count
 * @returns {string}
 */
export function matchedNoteLabel(count) {
  const n = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
  return n === 1 ? '1 note matched' : `${n} notes matched`;
}

/**
 * Raised when a picture would mix notes from more than one vault.
 */
export class VaultBoundaryError extends Error {
  constructor() {
    super('one_vault');
    this.name = 'VaultBoundaryError';
    this.code = 'one_vault';
  }
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isSafeRelative(value) {
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (!text || text.length > 512) return false;
  if (text.includes('\0') || text.includes('\\') || text.startsWith('/')) return false;
  if (text.split('/').some((part) => part === '..' || part === '.')) return false;
  return true;
}

/**
 * @param {{ vaultId?: string, graphs?: unknown[], vaults?: string[], secondVault?: unknown, otherVault?: unknown }} input
 */
export function assertOneVault(input) {
  if (!input || typeof input !== 'object') throw new VaultBoundaryError();
  if (input.secondVault || input.otherVault) throw new VaultBoundaryError();
  if (Array.isArray(input.graphs) && input.graphs.length !== 1) throw new VaultBoundaryError();
  if (Array.isArray(input.vaults) && new Set(input.vaults.filter(Boolean)).size !== 1) throw new VaultBoundaryError();
  if (typeof input.vaultId !== 'string' || !input.vaultId.trim()) throw new VaultBoundaryError();
  const nodes = input.graph?.nodes;
  if (Array.isArray(nodes)) {
    for (const node of nodes) {
      if (node && node.vaultId && node.vaultId !== input.vaultId) throw new VaultBoundaryError();
    }
  }
  return input.vaultId;
}

/**
 * @param {string} clientQueryKey
 * @param {Record<string, unknown>} query
 */
export function rejectClientVaultOverride(query) {
  if (!query || typeof query !== 'object') return;
  for (const key of [
    'vault_path', 'vaultPath', 'vault_root', 'vaultRoot',
    'second_vault', 'secondVault', 'other_vault', 'otherVault',
    'graph', 'nodes', 'edges',
  ]) {
    if (query[key]) throw new VaultBoundaryError();
  }
}

/**
 * Heading written at the start of a search snippet. Not yet checked against the note.
 * @param {unknown} snippet
 * @returns {string}
 */
export function passageHeadingCandidate(snippet) {
  const match = String(snippet || '').match(/^#{1,6}[ \t]+([^\n]+)/);
  if (!match) return '';
  const heading = match[1].trim();
  if (!heading || heading.length > 180) return '';
  return heading;
}

/**
 * A snippet heading counts only when that same note already records it.
 * @param {unknown} snippet
 * @param {string[]|null|undefined} headings
 * @returns {string}
 */
export function verifiedPassageHeading(snippet, headings) {
  const heading = passageHeadingCandidate(snippet);
  if (!heading) return '';
  return Array.isArray(headings) && headings.includes(heading) ? heading : '';
}

/**
 * A semantic hit is a path, or a path plus a heading already verified for that
 * same path. A heading recorded for a different path is not a passage claim.
 * @param {unknown} candidate
 * @returns {{ path: string, heading: string|null }|null}
 */
export function normalizeMeaningHit(candidate) {
  if (typeof candidate === 'string') return { path: candidate, heading: null };
  if (!candidate || typeof candidate !== 'object') return null;
  const rawPath = typeof candidate.path === 'string' ? candidate.path : '';
  if (!rawPath.trim()) return null;
  const target = rawPath.replace(/\\/g, '/');
  const section = candidate.section && typeof candidate.section === 'object' ? candidate.section : null;
  const sectionPath = section && typeof section.path === 'string' ? section.path.replace(/\\/g, '/') : '';
  if (sectionPath && sectionPath !== target) return { path: target, heading: null };
  let heading = '';
  if (section && typeof section.heading_text === 'string') heading = section.heading_text;
  else if (!section && typeof candidate.heading === 'string') heading = candidate.heading;
  heading = heading.replace(/\s+/g, ' ').trim();
  if (!heading || heading.length > 180) heading = '';
  return { path: target, heading: heading || null };
}

/**
 * @param {number} count
 * @param {number} direct
 * @returns {string}
 */
export function relianceSentence(count, direct) {
  const lead = count <= 0
    ? 'No notes lead back here.'
    : count === 1
      ? '1 note leads back here.'
      : `${count} notes lead back here.`;
  const inbound = direct <= 0
    ? ' None link here directly.'
    : direct === 1
      ? ' 1 note links here directly.'
      : ` ${direct} notes link here directly.`;
  return lead + inbound;
}

/**
 * Sentence for one existing edge. The open note is named, and "this note"
 * is used when that reads as the connection under the picture.
 * @param {{ from: string, to: string, type: string, heading?: string|null }} edge
 * @param {string|null} focus
 * @param {(path: string) => string} title
 * @returns {string}
 */
export function connectionSentence(edge, focus, title) {
  const fromTitle = title(edge.from);
  const toTitle = title(edge.to);
  let sentence;
  if (edge.type === 'meaning') {
    sentence = `${fromTitle} is close in meaning to ${toTitle}. This is not a link that was written.`;
    if (edge.heading) sentence += ` The known passage is "${edge.heading}".`;
  } else if (edge.type === 'tag') {
    sentence = `${fromTitle} has the tag ${toTitle}.`;
  } else if (edge.type === 'file') {
    sentence = `${fromTitle} has the file ${toTitle}.`;
  } else if (edge.type === 'memory') {
    sentence = `${toTitle} cites ${fromTitle}.`;
  } else if (edge.type === 'summarizes' && edge.to === focus) {
    sentence = `${fromTitle} summarizes this note`;
  } else if (edge.type === 'follows' && edge.from === focus) {
    sentence = `${fromTitle} follows ${toTitle}`;
  } else if (edge.type === 'follows' && edge.to === focus) {
    sentence = `${fromTitle} follows this note`;
  } else if (edge.type === 'summarizes') {
    sentence = `${fromTitle} summarizes ${toTitle}`;
  } else if (edge.type === 'follows') {
    sentence = `${fromTitle} follows ${toTitle}`;
  } else if (edge.type === 'wikilink') {
    const toName = edge.to === focus ? 'this note' : toTitle;
    const fromName = edge.from === focus ? fromTitle : fromTitle;
    sentence = `${fromName} links to ${toName} with a wiki link`;
  } else if (edge.type === 'markdown') {
    const toName = edge.to === focus ? 'this note' : toTitle;
    sentence = `${fromTitle} links to ${toName} with a markdown link`;
  } else if (edge.type === 'causal_chain') {
    sentence = `${fromTitle} comes before ${toTitle} in this causal chain`;
  } else {
    sentence = `${fromTitle} connects to ${toTitle}`;
  }
  if (edge.heading && edge.type !== 'meaning') sentence += `. The link names the heading "${edge.heading}"`;
  if (!/[.]$/.test(sentence)) sentence += '.';
  return sentence;
}

/**
 * Heading fragment already stored on a Markdown link URL by `noteLinkReferences`.
 * Wiki headings are not recorded on the reference, so they are not invented here.
 * @param {{ type: string, target: string }} ref
 * @returns {string|null}
 */
export function headingRecordedOnReference(ref) {
  if (!ref || ref.type !== 'markdown') return null;
  const raw = String(ref.target || '');
  const hash = raw.indexOf('#');
  if (hash < 0) return null;
  let fragment = raw.slice(hash + 1);
  if (!fragment) return null;
  try {
    fragment = decodeURIComponent(fragment);
  } catch {
    return null;
  }
  const text = fragment.replace(/[-_]+/g, ' ').trim();
  return text || null;
}

/**
 * @param {Array<{ path: string, body?: string }>} notes
 * @param {Array<{ from: string, to: string, type: string }>} edges
 * @returns {Map<string, string>}
 */
export function headingsForEdges(notes, edges) {
  const byPath = new Map((notes || []).map((note) => [String(note.path).replace(/\\/g, '/'), note]));
  const resolve = createNoteLinkResolver([...byPath.keys()]);
  const found = new Map();
  for (const edge of edges) {
    if (edge.type !== 'markdown') continue;
    const note = byPath.get(edge.from);
    if (!note?.body) continue;
    for (const ref of noteLinkReferences(note.body)) {
      if (ref.type !== 'markdown') continue;
      const to = resolve(edge.from, ref);
      if (to !== edge.to) continue;
      const heading = headingRecordedOnReference(ref);
      if (heading) found.set(`${edge.from}\0${edge.to}\0${edge.type}`, heading);
    }
  }
  return found;
}

/**
 * Unresolved wiki or Markdown targets named in these notes and not resolved
 * inside this same path list. Targets that could escape the vault are dropped.
 * @param {Array<{ path: string, body?: string }>} notes
 * @param {string[]} [knownPaths] Vault paths the link may resolve to. Bodies are not required for those paths.
 * @returns {Array<{ from: string, type: string, target: string }>}
 */
export function unresolvedTargets(notes, knownPaths) {
  const paths = (knownPaths && knownPaths.length ? knownPaths : (notes || []).map((note) => note.path))
    .map((file) => String(file).replace(/\\/g, '/'));
  const resolve = createNoteLinkResolver(paths);
  const seen = new Set();
  const out = [];
  for (const note of notes || []) {
    const from = String(note.path).replace(/\\/g, '/');
    for (const ref of noteLinkReferences(note.body || '')) {
      if (ref.type !== 'wikilink' && ref.type !== 'markdown') continue;
      if (resolve(from, ref)) continue;
      const label = String(ref.target || '').trim();
      if (!label || label.includes('..') || label.startsWith('/') || label.includes('\\') || label.includes('\0')) continue;
      const key = `${from}\0${ref.type}\0${label}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ from, type: ref.type, target: label });
    }
  }
  return out;
}

/** Center gap that keeps a short missing-link label from crossing the next mark. */
const UNRESOLVED_SEPARATION = 180;

/**
 * Short name drawn on a missing link. The raw target stays on the mark for proposals.
 * A web address keeps its site. A path keeps its file name.
 * @param {string} target
 * @returns {string}
 */
export function unresolvedMarkLabel(target) {
  const raw = String(target || '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim();
  if (!raw) return 'Missing note';
  let text = raw;
  if (/^https?:\/\//i.test(raw)) {
    try {
      const url = new URL(raw);
      const host = url.hostname.replace(/^www\./i, '') || raw;
      const tail = url.pathname.replace(/\/+$/, '').split('/').filter(Boolean).pop() || '';
      text = tail ? `${host}/${tail}` : host;
    } catch {
      text = raw;
    }
  } else {
    text = raw.split('/').filter(Boolean).pop() || raw;
  }
  return text.length > 22 ? `${text.slice(0, 21)}…` : text;
}

/**
 * Duplicate short names gain a count so two links do not share one label.
 * @param {string[]} labels
 * @returns {string[]}
 */
export function disambiguateMarkLabels(labels) {
  const counts = new Map();
  for (const label of labels) counts.set(label, (counts.get(label) || 0) + 1);
  const seen = new Map();
  return labels.map((label) => {
    if ((counts.get(label) || 0) < 2) return label;
    const next = (seen.get(label) || 0) + 1;
    seen.set(label, next);
    return `${label} (${next})`;
  });
}

/**
 * Place missing-link marks on rings outside the saved notes.
 * One ring holds only as many marks as fit with {@link UNRESOLVED_SEPARATION} between centers.
 * @param {{ x?: number, y?: number }} anchor
 * @param {number} count
 * @param {Array<{ x?: number, y?: number }>} [occupied]
 * @returns {Array<{ x: number, y: number }>}
 */
export function placeUnresolvedMarks(anchor, count, occupied = []) {
  const points = [];
  const total = Number.isFinite(count) ? Math.max(0, Math.trunc(count)) : 0;
  if (!total) return points;
  const ax = Number(anchor?.x) || 0;
  const ay = Number(anchor?.y) || 0;
  let outer = 0;
  for (const point of occupied) {
    const distance = Math.hypot((Number(point?.x) || 0) - ax, (Number(point?.y) || 0) - ay);
    if (distance > outer) outer = distance;
  }
  let radius = Math.max(outer + UNRESOLVED_SEPARATION, UNRESOLVED_SEPARATION);
  let remaining = total;
  while (remaining > 0) {
    const capacity = Math.max(1, Math.floor((2 * Math.PI * radius) / UNRESOLVED_SEPARATION));
    const batch = Math.min(capacity, remaining);
    for (let index = 0; index < batch; index += 1) {
      const angle = -Math.PI / 2 + (index * 2 * Math.PI) / batch;
      points.push({
        x: ax + Math.cos(angle) * radius,
        y: ay + Math.sin(angle) * radius,
      });
    }
    remaining -= batch;
    radius += UNRESOLVED_SEPARATION;
  }
  return points;
}

/**
 * Lines from the open note to each missing-link mark. Saved-note edges stay unchanged.
 * @param {object[]} nodes
 * @param {string|null} focus
 * @param {Map<string, object>} byPath
 * @returns {object[]}
 */
function unresolvedLinkEdges(nodes, focus, byPath) {
  if (!focus) return [];
  const fromTitle = titleFor(focus, byPath);
  return nodes.filter((node) => node.unresolved && node.from === focus).map((node) => {
    const type = node.linkType === 'wikilink' ? 'wikilink' : 'markdown';
    const style = EDGE_STYLES[type];
    const kind = type === 'wikilink' ? 'wiki link' : 'markdown link';
    return {
      from: focus,
      to: node.key,
      type,
      heading: null,
      sentence: `${fromTitle} links to ${node.label} with a ${kind}. That note is not saved.`,
      dash: style.dash,
      arrow: style.arrow,
      meaning: false,
    };
  });
}

/**
 * @param {{ nodes: { path: string }[], edges: { from: string, to: string, type: string }[] }} graph
 */
function selectionOf(graph) {
  const idByPath = new Map(graph.nodes.map((node) => [node.path, node.path]));
  return { edges: graph.edges, idByPath };
}

/**
 * @param {string} path
 * @param {Map<string, { title?: string|null }>} byPath
 */
function titleFor(path, byPath) {
  const node = byPath.get(path);
  const titled = node?.title != null ? String(node.title).trim() : '';
  if (titled) return titled;
  const base = String(path).split('/').pop() || String(path);
  return base.replace(/\.md$/i, '');
}

/**
 * Empty previous/next pairs. A missing direction is an empty list, which the
 * controls render as disabled.
 * @returns {{ causal: { previous: [], next: [] }, follows: { previous: [], next: [] } }}
 */
function emptyWalk() {
  return {
    causal: { previous: [], next: [] },
    follows: { previous: [], next: [] },
  };
}

/**
 * One step along explicit edges of the open note.
 * Causal “A comes before B” is an edge from A to B: Next from A opens B, and
 * Previous from B opens A. “B follows A” is an edge from B to A: Previous from
 * B opens A, and Next from A opens B. Dates, titles, tags, and projects are
 * not edges. A fork is every saved endpoint, sorted by path. An end, a
 * singleton, or an endpoint outside the readable graph leaves that direction
 * empty.
 * @param {string|null} focus
 * @param {Array<{ from: string, to: string, type: string }>} edges
 * @param {Set<string>} allowed
 * @param {(path: string) => string} titleOf
 * @returns {{ causal: { previous: { path: string, label: string }[], next: { path: string, label: string }[] }, follows: { previous: { path: string, label: string }[], next: { path: string, label: string }[] } }}
 */
export function walkChoices(focus, edges, allowed, titleOf) {
  if (!focus || !allowed.has(focus)) return emptyWalk();
  const buckets = {
    causal_chain: { previous: new Set(), next: new Set() },
    follows: { previous: new Set(), next: new Set() },
  };
  for (const edge of edges || []) {
    if (!edge || edge.from === edge.to) continue;
    if (edge.type !== 'causal_chain' && edge.type !== 'follows') continue;
    if (!allowed.has(edge.from) || !allowed.has(edge.to)) continue;
    if (!isSafeRelative(edge.from) || !isSafeRelative(edge.to)) continue;
    if (edge.type === 'causal_chain') {
      if (edge.from === focus) buckets.causal_chain.next.add(edge.to);
      if (edge.to === focus) buckets.causal_chain.previous.add(edge.from);
    } else if (edge.from === focus) buckets.follows.previous.add(edge.to);
    else if (edge.to === focus) buckets.follows.next.add(edge.from);
  }
  const pack = (paths) => {
    const ordered = [...paths].sort((a, b) => a.localeCompare(b));
    const titles = ordered.map((file) => titleOf(file));
    const counts = new Map();
    for (const title of titles) counts.set(title, (counts.get(title) || 0) + 1);
    return ordered.map((file, index) => ({
      path: file,
      label: counts.get(titles[index]) > 1 ? `${titles[index]} (${file})` : titles[index],
    }));
  };
  return {
    causal: {
      previous: pack(buckets.causal_chain.previous),
      next: pack(buckets.causal_chain.next),
    },
    follows: {
      previous: pack(buckets.follows.previous),
      next: pack(buckets.follows.next),
    },
  };
}

/**
 * Repeated `expand` query values, in order. One value is one saved path.
 * Object keys are not selections.
 * @param {unknown} value
 * @returns {string[]}
 */
export function expandQuerySelections(value) {
  if (typeof value === 'string' && value) return [value];
  if (!Array.isArray(value)) return [];
  return value.filter((item) => typeof item === 'string' && item);
}

/**
 * The graph builder's node cap. A picture that already carries `node_limit`
 * uses that number.
 * @param {{ node_limit?: number }} graph
 * @returns {number}
 */
function graphNodeLimit(graph) {
  const raw = graph?.node_limit;
  if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return Math.trunc(raw);
  return MCP_RESOURCE_PAGE_SIZE;
}

/**
 * Add one hop of explicit neighbors for each saved path, in selection order.
 * Each path is resolved against the notes already in the picture. A duplicate
 * adds nothing. A path that is not a saved note in that picture is refused.
 * Unique acceptances stop at the graph node limit. Neighbors come from the
 * edges already in hand. Nothing here builds another graph.
 * @param {{ selectedKeys: string[], selectedEdges: object[], depthMap: Map<string, number> }} state
 * @param {Array<{ from: string, to: string, type: string }>} graphEdges
 * @param {Set<string>} allowed
 * @param {string[]} selections
 * @param {number} nodeLimit
 * @param {Set<string>|undefined} visibleKeys paths still in the picture after the active filter
 * @param {(path: string, edge: object) => boolean} [admitNeighbor]
 * @returns {string[]} accepted paths, in selection order
 */
function applyExpansion(state, graphEdges, allowed, selections, nodeLimit, visibleKeys, admitNeighbor) {
  const accepted = [];
  const seen = new Set();
  const present = visibleKeys instanceof Set ? new Set(visibleKeys) : new Set(state.selectedKeys);
  const have = new Set(state.selectedEdges.map((edge) => `${edge.from}\0${edge.to}\0${edge.type}`));
  for (const raw of selections || []) {
    if (typeof raw !== 'string') continue;
    const path = raw.replace(/\\/g, '/');
    if (!isSafeRelative(path) || seen.has(path)) continue;
    if (seen.size >= nodeLimit) continue;
    if (!present.has(path) || !allowed.has(path)) continue;
    seen.add(path);
    accepted.push(path);
    for (const edge of graphEdges) {
      if (!edge || edge.from === edge.to) continue;
      if (edge.from !== path && edge.to !== path) continue;
      if (!EXPLICIT_TYPES.includes(edge.type)) continue;
      if (!allowed.has(edge.from) || !allowed.has(edge.to)) continue;
      const other = edge.from === path ? edge.to : edge.from;
      if (!allowed.has(other) || !isSafeRelative(other)) continue;
      if (typeof admitNeighbor === 'function' && !admitNeighbor(other, edge)) continue;
      if (!present.has(other)) {
        present.add(other);
        state.selectedKeys.push(other);
        if (!state.depthMap.has(other)) state.depthMap.set(other, (state.depthMap.get(path) ?? 0) + 1);
      }
      const key = `${edge.from}\0${edge.to}\0${edge.type}`;
      if (have.has(key)) continue;
      have.add(key);
      state.selectedEdges.push({ from: edge.from, to: edge.to, type: edge.type });
    }
  }
  return accepted;
}

/**
 * @param {string} focus
 * @param {Array<{ from: string, to: string, type: string }>} edges
 * @param {Set<string>} allowed
 * @param {number} maxHops
 */
function hopDepths(focus, edges, allowed, maxHops) {
  const adjacent = new Map();
  for (const edge of edges) {
    if (!EXPLICIT_TYPES.includes(edge.type)) continue;
    if (!allowed.has(edge.from) || !allowed.has(edge.to)) continue;
    if (!adjacent.has(edge.from)) adjacent.set(edge.from, new Set());
    if (!adjacent.has(edge.to)) adjacent.set(edge.to, new Set());
    adjacent.get(edge.from).add(edge.to);
    adjacent.get(edge.to).add(edge.from);
  }
  const depth = new Map([[focus, 0]]);
  const queue = [focus];
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    const here = depth.get(current);
    if (here >= maxHops) continue;
    for (const next of adjacent.get(current) || []) {
      if (depth.has(next)) continue;
      depth.set(next, here + 1);
      queue.push(next);
    }
  }
  return depth;
}

/**
 * Shortest walk on existing explicit edges. Meaning lines are not steps.
 * @param {Array<{ from: string, to: string, type: string }>} edges
 * @param {string} start
 * @param {string} goal
 * @param {Set<string>} allowed
 * @returns {{ nodes: string[], edges: Array<{ from: string, to: string, type: string }> }|null}
 */
export function pathBetween(edges, start, goal, allowed) {
  if (!allowed.has(start) || !allowed.has(goal)) return null;
  if (start === goal) return { nodes: [start], edges: [] };
  const adjacent = new Map();
  for (const edge of edges) {
    if (!EXPLICIT_TYPES.includes(edge.type)) continue;
    if (!allowed.has(edge.from) || !allowed.has(edge.to)) continue;
    if (!adjacent.has(edge.from)) adjacent.set(edge.from, []);
    if (!adjacent.has(edge.to)) adjacent.set(edge.to, []);
    adjacent.get(edge.from).push({ next: edge.to, edge });
    adjacent.get(edge.to).push({ next: edge.from, edge });
  }
  const previous = new Map([[start, null]]);
  const queue = [start];
  for (let i = 0; i < queue.length; i++) {
    const current = queue[i];
    const steps = (adjacent.get(current) || []).slice().sort((a, b) => {
      if (a.next !== b.next) return a.next < b.next ? -1 : 1;
      const aForward = a.edge.from === current ? 0 : 1;
      const bForward = b.edge.from === current ? 0 : 1;
      if (aForward !== bForward) return aForward - bForward;
      return a.edge.type < b.edge.type ? -1 : a.edge.type > b.edge.type ? 1 : 0;
    });
    for (const step of steps) {
      if (previous.has(step.next)) continue;
      previous.set(step.next, { at: current, edge: step.edge });
      if (step.next === goal) {
        const walked = [];
        const order = [];
        let cursor = goal;
        while (cursor !== start) {
          const prev = previous.get(cursor);
          walked.push(prev.edge);
          order.push(cursor);
          cursor = prev.at;
        }
        order.push(start);
        order.reverse();
        walked.reverse();
        return { nodes: order, edges: walked };
      }
      queue.push(step.next);
    }
  }
  return null;
}

/**
 * @param {Array<{ path: string, x: number, y: number, r: number }>} nodes
 * @param {Array<{ from: string, to: string }>} edges
 */
function placeEdgeGeometry(nodes, edges) {
  const byKey = new Map(nodes.map((node) => [node.key || node.path, node]));
  const groups = new Map();
  for (const edge of edges) {
    const pair = [edge.from, edge.to].sort().join('\0');
    if (!groups.has(pair)) groups.set(pair, []);
    groups.get(pair).push(edge);
  }
  for (const group of groups.values()) {
    group.forEach((edge, index) => {
      const from = byKey.get(edge.from);
      const to = byKey.get(edge.to);
      if (!from || !to) return;
      const dx = to.x - from.x;
      const dy = to.y - from.y;
      const len = Math.hypot(dx, dy) || 1;
      const offset = (index - (group.length - 1) / 2) * 8;
      const ox = (-dy / len) * offset;
      const oy = (dx / len) * offset;
      const trimStart = (from.r || 12) + 3;
      const trimEnd = (to.r || 12) + 3;
      edge.x1 = from.x + (dx / len) * trimStart + ox;
      edge.y1 = from.y + (dy / len) * trimStart + oy;
      edge.x2 = to.x - (dx / len) * trimEnd + ox;
      edge.y2 = to.y - (dy / len) * trimEnd + oy;
    });
  }
}

/**
 * @param {string[]} keys
 * @param {number} radius
 * @param {Map<string, { x: number, y: number }>} placed
 */
function placeRing(keys, radius, placed) {
  const count = keys.length;
  keys.forEach((key, index) => {
    const angle = -Math.PI / 2 + (index * 2 * Math.PI) / Math.max(count, 1);
    placed.set(key, { x: Math.cos(angle) * radius, y: Math.sin(angle) * radius });
  });
}

/**
 * @param {Array<{ key: string, depth: number, distance: number|null }>} items
 */
function layoutRings(items) {
  const placed = new Map();
  const focus = items.find((item) => item.depth === 0);
  if (focus) placed.set(focus.key, { x: 0, y: 0 });
  const rings = new Map();
  for (const item of items) {
    if (item.depth === 0) continue;
    const ring = item.distance != null && item.distance > 0 ? item.distance : item.depth;
    if (!rings.has(ring)) rings.set(ring, []);
    rings.get(ring).push(item.key);
  }
  for (const [ring, keys] of rings) {
    keys.sort();
    placeRing(keys, 150 * ring, placed);
  }
  return placed;
}

/**
 * @param {string[]} keys
 * @param {Map<string, { dependent_count: number }>} gravity
 */
function layoutAtlas(keys, gravity) {
  const ordered = [...keys].sort((a, b) => {
    const diff = (gravity.get(b)?.dependent_count || 0) - (gravity.get(a)?.dependent_count || 0);
    if (diff !== 0) return diff;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  const placed = new Map();
  if (!ordered.length) return placed;
  placed.set(ordered[0], { x: 0, y: 0 });
  let cursor = 1;
  let ring = 1;
  while (cursor < ordered.length) {
    const count = Math.min(8 + ring * 4, ordered.length - cursor);
    placeRing(ordered.slice(cursor, cursor + count), 170 * ring, placed);
    cursor += count;
    ring += 1;
  }
  return placed;
}

/**
 * Place notes in one horizontal line.
 * `step` is the distance between centers. A path uses a wider step so two
 * large circles and their names do not cover each other.
 * @param {string[]} ordered
 * @param {number} [step]
 */
function layoutThread(ordered, step = 160) {
  const placed = new Map();
  const gap = Number.isFinite(step) && step > 0 ? step : 160;
  ordered.forEach((key, index) => {
    placed.set(key, { x: index * gap, y: 0 });
  });
  return placed;
}

/**
 * Stable 0..1 mix for a path. Same path always lands in the same place.
 * @param {string} path
 * @param {number} salt
 * @returns {number}
 */
function hashUnit(path, salt) {
  let hash = 2166136261 ^ salt;
  const text = String(path);
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0) / 4294967295;
}

/**
 * Spread one vault into a space you can turn and zoom through.
 * Linked notes pull together. The same graph always lays out the same way.
 * `z` is depth, so the picture can be orbited. `x` and `y` stay the flat plan.
 * @param {string[]} keys
 * @param {Array<{ from: string, to: string }>} edges
 * @returns {Map<string, { x: number, y: number, z: number }>}
 */
export function layoutExplore(keys, edges) {
  const ordered = [...keys].sort();
  const count = ordered.length;
  const placed = new Map();
  if (count === 0) return placed;
  if (count === 1) {
    placed.set(ordered[0], { x: 0, y: 0, z: 0 });
    return placed;
  }
  const index = new Map(ordered.map((key, i) => [key, i]));
  const span = 70 * Math.sqrt(count);
  const pos = ordered.map((key) => {
    const angle = hashUnit(key, 1) * Math.PI * 2;
    const radius = (0.2 + hashUnit(key, 2) * 0.8) * span;
    return {
      x: Math.cos(angle) * radius,
      y: Math.sin(angle) * radius,
      z: (hashUnit(key, 3) - 0.5) * span * 0.9,
    };
  });
  const seen = new Set();
  const links = [];
  for (const edge of edges || []) {
    const a = index.get(edge.from);
    const b = index.get(edge.to);
    if (a == null || b == null || a === b) continue;
    const id = a < b ? `${a}:${b}` : `${b}:${a}`;
    if (seen.has(id)) continue;
    seen.add(id);
    links.push({ a, b });
  }
  const iterations = count > 280 ? 14 : 30;
  const cell = 80;
  for (let step = 0; step < iterations; step++) {
    const disp = Array.from({ length: count }, () => ({ x: 0, y: 0 }));
    const grid = new Map();
    for (let i = 0; i < count; i++) {
      const bucket = `${Math.floor(pos[i].x / cell)},${Math.floor(pos[i].y / cell)}`;
      if (!grid.has(bucket)) grid.set(bucket, []);
      grid.get(bucket).push(i);
    }
    for (let i = 0; i < count; i++) {
      const gx = Math.floor(pos[i].x / cell);
      const gy = Math.floor(pos[i].y / cell);
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const bucket = grid.get(`${gx + dx},${gy + dy}`);
          if (!bucket) continue;
          for (const j of bucket) {
            if (j <= i) continue;
            let vx = pos[i].x - pos[j].x;
            let vy = pos[i].y - pos[j].y;
            const dist = Math.hypot(vx, vy) || 0.01;
            const push = 1600 / (dist * dist);
            vx = (vx / dist) * push;
            vy = (vy / dist) * push;
            disp[i].x += vx;
            disp[i].y += vy;
            disp[j].x -= vx;
            disp[j].y -= vy;
          }
        }
      }
    }
    for (const link of links) {
      let vx = pos[link.b].x - pos[link.a].x;
      let vy = pos[link.b].y - pos[link.a].y;
      const dist = Math.hypot(vx, vy) || 0.01;
      const pull = (dist - 150) * 0.06;
      vx = (vx / dist) * pull;
      vy = (vy / dist) * pull;
      disp[link.a].x += vx;
      disp[link.a].y += vy;
      disp[link.b].x -= vx;
      disp[link.b].y -= vy;
    }
    const temperature = (1 - step / iterations) * span * 0.18;
    for (let i = 0; i < count; i++) {
      const mag = Math.hypot(disp[i].x, disp[i].y) || 1;
      const stepLen = Math.min(mag, temperature);
      pos[i].x += (disp[i].x / mag) * stepLen;
      pos[i].y += (disp[i].y / mag) * stepLen;
    }
    for (const link of links) {
      const pull = (pos[link.b].z - pos[link.a].z) * 0.05;
      pos[link.a].z += pull;
      pos[link.b].z -= pull;
    }
  }
  let midX = 0;
  let midY = 0;
  let midZ = 0;
  for (const point of pos) {
    midX += point.x;
    midY += point.y;
    midZ += point.z;
  }
  midX /= count;
  midY /= count;
  midZ /= count;
  ordered.forEach((key, i) => {
    placed.set(key, { x: pos[i].x - midX, y: pos[i].y - midY, z: pos[i].z - midZ });
  });
  return placed;
}

/**
 * @param {{ nodes: object[], edges: object[], focus: string|null, filters: object, gravity: Map<string, { inbound_count: number, dependent_count: number }> }} picture
 */
function savedNodes(nodes) {
  return (nodes || []).filter((node) => node && node.kind === 'saved' && node.path);
}

function matchedCount(nodes, edges, filters) {
  const line = filters?.linkType || null;
  if (line) {
    const ends = new Set();
    for (const edge of edges || []) {
      if (edge.type !== line || OVERLAY_TYPES.includes(edge.type)) continue;
      if (edge.from) ends.add(edge.from);
      if (edge.to) ends.add(edge.to);
    }
    return ends.size;
  }
  return savedNodes(nodes).length;
}

/**
 * One place (a tag or a project) may combine with one saved line type.
 * A tag together with a project, or a hub/unlinked switch together with
 * anything else, is refused instead of drawing the wider picture.
 * @param {{ nodes: object[], edges: object[], focus: string|null, filters: object, gravity: Map<string, { inbound_count: number, dependent_count: number }> }} picture
 */
/**
 * Saved paths that the active filter would still show before expansion.
 * Expansion may only accept a path from this set.
 * @param {string[]} selectedKeys
 * @param {object[]} selectedEdges
 * @param {Map<string, object>} byPath
 * @param {Map<string, object>} gravityByPath
 * @param {{ linkType?: string|null, tag?: string|null, project?: string|null, hubsOnly?: boolean, unlinkedOnly?: boolean }} filters
 * @returns {Set<string>}
 */
function pictureKeysBeforeExpand(selectedKeys, selectedEdges, byPath, gravityByPath, filters) {
  const tag = filters?.tag ? String(filters.tag) : '';
  const project = filters?.project ? String(filters.project) : '';
  const places = [tag ? 'tag' : null, project ? 'project' : null].filter(Boolean);
  const line = filters?.linkType || null;
  const hub = filters?.hubsOnly === true;
  const unlinked = filters?.unlinkedOnly === true;
  const ambiguous = places.length > 1 || ((hub || unlinked) && (places.length > 0 || Boolean(line) || (hub && unlinked)));
  if (ambiguous) return new Set();
  let keys = selectedKeys.slice();
  if (places[0] === 'tag') {
    keys = keys.filter((key) => (byPath.get(key)?.tags || []).includes(tag));
  } else if (places[0] === 'project') {
    keys = keys.filter((key) => byPath.get(key)?.project === project);
  }
  const keep = new Set(keys);
  if (line) {
    const ends = new Set();
    for (const edge of selectedEdges) {
      if (edge.type !== line) continue;
      if (places.length && (!keep.has(edge.from) || !keep.has(edge.to))) continue;
      ends.add(edge.from);
      ends.add(edge.to);
    }
    keys = keys.filter((key) => ends.has(key));
  } else if (hub) {
    keys = keys.filter((key) => (gravityByPath.get(key)?.dependent_count || 0) > 0);
  } else if (unlinked) {
    keys = keys.filter((key) => (gravityByPath.get(key)?.inbound_count || 0) === 0);
  }
  return new Set(keys);
}

/**
 * A discovered neighbor stays selectable only when the active filter would still show it.
 * @param {string} path
 * @param {{ type?: string }} edge
 * @param {Map<string, object>} byPath
 * @param {Map<string, object>} gravityByPath
 * @param {{ linkType?: string|null, tag?: string|null, project?: string|null, hubsOnly?: boolean, unlinkedOnly?: boolean }} filters
 * @returns {boolean}
 */
function neighborStaysVisible(path, edge, byPath, gravityByPath, filters) {
  const tag = filters?.tag ? String(filters.tag) : '';
  const project = filters?.project ? String(filters.project) : '';
  const line = filters?.linkType || null;
  const hub = filters?.hubsOnly === true;
  const unlinked = filters?.unlinkedOnly === true;
  const places = [tag ? 'tag' : null, project ? 'project' : null].filter(Boolean);
  if (places.length > 1 || ((hub || unlinked) && (places.length > 0 || Boolean(line) || (hub && unlinked)))) {
    return false;
  }
  if (tag && !(byPath.get(path)?.tags || []).includes(tag)) return false;
  if (project && byPath.get(path)?.project !== project) return false;
  if (line && edge?.type !== line) return false;
  if (!line && hub && (gravityByPath.get(path)?.dependent_count || 0) <= 0) return false;
  if (!line && unlinked && (gravityByPath.get(path)?.inbound_count || 0) !== 0) return false;
  return true;
}

function applyFilters(picture) {
  const filters = picture.filters || {};
  const places = [filters.tag ? 'tag' : null, filters.project ? 'project' : null].filter(Boolean);
  const line = filters.linkType || null;
  const hub = filters.hubsOnly === true;
  const unlinked = filters.unlinkedOnly === true;
  const ambiguous = places.length > 1 || ((hub || unlinked) && (places.length > 0 || Boolean(line) || (hub && unlinked)));
  if (ambiguous) {
    return {
      ...picture,
      nodes: [],
      edges: [],
      notice: 'Choose one place and one line type.',
      matched_note_count: 0,
    };
  }
  if (!line && places.length === 0 && !hub && !unlinked) {
    return { ...picture, matched_note_count: matchedCount(picture.nodes, picture.edges, filters) };
  }
  let nodes = picture.nodes.slice();
  let edges = picture.edges.slice();
  let notice = picture.notice || '';
  const focus = picture.focus;

  if (places[0] === 'tag' || places[0] === 'project') {
    const tag = places[0] === 'tag' ? String(filters.tag) : '';
    const project = places[0] === 'project' ? String(filters.project) : '';
    nodes = nodes.filter((node) => {
      if (node.kind !== 'saved') return false;
      if (tag) return (node.tags || []).includes(tag);
      return node.project === project;
    });
    const keep = new Set(nodes.map((node) => node.key));
    edges = edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to) && !OVERLAY_TYPES.includes(edge.type));
    if (focus && !keep.has(focus)) {
      notice = tag ? 'This note does not have that tag.' : 'This note is not in that project.';
    }
  }
  if (line) {
    edges = edges.filter((edge) => edge.type === line);
    const ends = new Set();
    for (const edge of edges) {
      ends.add(edge.from);
      ends.add(edge.to);
    }
    nodes = nodes.filter((node) => {
      if (node.unresolved) return !places.length && node.linkType === line && (!focus || node.from === focus);
      if (node.kind !== 'saved') return false;
      return ends.has(node.key);
    });
    if (focus && !ends.has(focus)) {
      notice = 'This note has no connection of that kind in this picture.';
    }
  } else if (hub) {
    nodes = nodes.filter((node) => node.kind === 'saved' && (picture.gravity.get(node.key)?.dependent_count || 0) > 0);
    const keep = new Set(nodes.map((node) => node.key));
    edges = edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to) && edge.type !== 'meaning' && !OVERLAY_TYPES.includes(edge.type));
    if (focus && !keep.has(focus)) notice = 'Nothing leads back to this note, so the hubs filter hides it.';
  } else if (unlinked) {
    nodes = nodes.filter((node) => node.kind === 'saved' && (picture.gravity.get(node.key)?.inbound_count || 0) === 0);
    const keep = new Set(nodes.map((node) => node.key));
    edges = edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to) && !OVERLAY_TYPES.includes(edge.type));
    if (focus && !keep.has(focus)) notice = 'Something links to this note, so the unlinked filter hides it.';
  }
  return { ...picture, nodes, edges, notice, matched_note_count: matchedCount(nodes, edges, { linkType: line }) };
}

/**
 * @param {object[]} nodes
 * @param {object[]} edges
 * @param {string|null} focus
 * @param {Map<string, object>} byPath
 * @param {Map<string, string>} headings
 */
function describeEdges(nodes, edges, focus, byPath, headings) {
  const title = (path) => titleFor(path, byPath);
  return edges.slice().sort(compareNoteLinks).map((edge) => {
    const style = EDGE_STYLES[edge.type] || OVERLAY_STYLES[edge.type] || EDGE_STYLES.wikilink;
    const recorded = headings.get(`${edge.from}\0${edge.to}\0${edge.type}`) || null;
    const heading = edge.type === 'meaning' ? (edge.heading || null) : recorded;
    const described = { ...edge, heading };
    const sentence = OVERLAY_TYPES.includes(edge.type) && edge.sentence
      ? edge.sentence
      : connectionSentence(described, focus, title);
    return {
      ...edge,
      heading,
      sentence,
      dash: style.dash,
      arrow: style.arrow,
      meaning: edge.type === 'meaning',
    };
  });
}

/**
 * @param {string} value
 * @param {string} fallback
 * @returns {string}
 */
function safeMarkLabel(value, fallback) {
  const text = String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  return (text || fallback).slice(0, 120);
}

/**
 * @param {object|null|undefined} data
 * @returns {string[]}
 */
function citedPaths(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return [];
  const out = [];
  if (typeof data.path === 'string') out.push(data.path.replace(/\\/g, '/'));
  if (Array.isArray(data.paths)) {
    for (const item of data.paths) {
      if (typeof item === 'string') out.push(item.replace(/\\/g, '/'));
    }
  }
  if (Array.isArray(data.exported)) {
    for (const item of data.exported) {
      if (item && typeof item.path === 'string') out.push(item.path.replace(/\\/g, '/'));
    }
  }
  return out;
}

/**
 * @param {{ x?: number, y?: number, z?: number }|undefined} anchor
 * @param {number} index
 * @param {number} radius
 */
function beside(anchor, index, radius) {
  const angle = -Math.PI / 2 + index * 0.55;
  return {
    x: (Number(anchor?.x) || 0) + Math.cos(angle) * radius,
    y: (Number(anchor?.y) || 0) + Math.sin(angle) * radius,
    z: Number(anchor?.z) || 0,
  };
}

/**
 * @param {object} node
 * @returns {string}
 */
function displayName(node) {
  return node?.name || node?.title || node?.path || 'Note';
}

/**
 * @param {string} key
 * @param {string} label
 * @param {string} kind
 * @param {string} vaultId
 * @param {{ x: number, y: number, z: number }} point
 * @param {number} radius
 */
function decorationNode(key, label, kind, vaultId, point, radius) {
  return {
    key,
    path: null,
    title: null,
    label,
    name: label,
    tags: [],
    project: null,
    vaultId,
    depth: 1,
    distance: null,
    quiet: true,
    hub: false,
    pointed: false,
    kind,
    decoration: true,
    unresolved: false,
    preview: false,
    r: radius,
    dependent_count: 0,
    inbound_count: 0,
    x: point.x,
    y: point.y,
    z: point.z,
    labelVisible: true,
  };
}

/**
 * @param {object} edge
 */
function styleOverlay(edge) {
  const style = OVERLAY_STYLES[edge.type] || OVERLAY_STYLES.tag;
  return {
    ...edge,
    dash: style.dash,
    arrow: style.arrow,
    meaning: false,
    heading: null,
  };
}

/**
 * Tag, file, and memory marks sit on the picture after saved notes are placed.
 * They do not change saved-note coordinates, degree, or the matched count.
 * @param {object[]} pictureNodes
 * @param {object} input
 * @param {string|null} focus
 * @param {string} mode
 */
function attachOverlays(pictureNodes, input, focus, mode) {
  const saved = pictureNodes.filter((node) => node.kind === 'saved' && node.path);
  const savedByPath = new Map(saved.map((node) => [node.path, node]));
  const overlayNodes = [];
  const overlayEdges = [];
  let notice = '';

  if (input.showTags === true) {
    const tagMembers = new Map();
    for (const node of saved) {
      const tags = [...new Set((node.tags || []).map((tag) => String(tag || '').trim()).filter(Boolean))];
      for (const tag of tags) {
        if (!tagMembers.has(tag)) tagMembers.set(tag, []);
        tagMembers.get(tag).push(node.path);
      }
    }
    const tags = [...tagMembers.keys()].sort((a, b) => a.localeCompare(b));
    const omittedTags = tags.length > TAG_MARK_CAP;
    let omittedLinks = false;
    tags.slice(0, TAG_MARK_CAP).forEach((tag, index) => {
      const members = [...new Set(tagMembers.get(tag))].sort((a, b) => a.localeCompare(b));
      if (members.length > TAG_LINK_CAP) omittedLinks = true;
      const shown = members.slice(0, TAG_LINK_CAP);
      const key = `tag:${encodeURIComponent(tag)}`;
      overlayNodes.push(decorationNode(key, safeMarkLabel(tag, 'Tag'), 'tag', input.vaultId, beside(savedByPath.get(shown[0]), index, 78), 8));
      for (const path of shown) {
        overlayEdges.push({
          from: path,
          to: key,
          type: 'tag',
          sentence: `${displayName(savedByPath.get(path))} has the tag ${safeMarkLabel(tag, 'Tag')}.`,
        });
      }
    });
    if (omittedTags || omittedLinks) notice = 'Some tags or tag connections are not shown.';
  }

  if (input.showFiles === true) {
    const files = [];
    const seen = new Set();
    for (const row of input.attachments || []) {
      if (!row || typeof row.attachment_id !== 'string') continue;
      if (!/^[A-Za-z0-9_:-]{1,128}$/.test(row.attachment_id) || seen.has(row.attachment_id)) continue;
      const refs = Array.isArray(row.linked_note_refs) ? row.linked_note_refs : [];
      const visibleRefs = new Set([...savedByPath.keys()].map((file) => noteRefFromPath(file)).filter(Boolean));
      const owners = [];
      for (const ref of refs) {
        if (typeof ref !== 'string' || !visibleRefs.has(ref)) continue;
        const path = ref.startsWith('note:') ? ref.slice('note:'.length) : '';
        if (savedByPath.has(path)) owners.push(path);
      }
      if (!owners.length) continue;
      seen.add(row.attachment_id);
      files.push({
        id: row.attachment_id,
        label: safeMarkLabel(row.display_label, 'File'),
        owners: [...new Set(owners)].sort((a, b) => a.localeCompare(b)),
      });
    }
    files.sort((a, b) => a.id.localeCompare(b.id));
    files.forEach((file, index) => {
      const key = `file:${file.id}`;
      overlayNodes.push(decorationNode(key, file.label, 'file', input.vaultId, beside(savedByPath.get(file.owners[0]), index + 4, 96), 10));
      for (const path of file.owners) {
        overlayEdges.push({
          from: path,
          to: key,
          type: 'file',
          sentence: `${displayName(savedByPath.get(path))} has the file ${file.label}.`,
        });
      }
    });
  }

  if (mode === 'neighborhood' && focus && savedByPath.has(focus)) {
    const seen = new Set();
    const memories = [];
    for (const event of input.memories || []) {
      if (!event || typeof event !== 'object' || Array.isArray(event)) continue;
      if (event.scope === 'global') continue;
      if (event.vault_id && event.vault_id !== input.vaultId) continue;
      if (typeof event.id !== 'string' || !/^[A-Za-z0-9_:-]{1,128}$/.test(event.id)) continue;
      if (event.status === 'failed' || typeof event.type !== 'string' || !event.type.trim()) continue;
      if (seen.has(event.id)) continue;
      if (!citedPaths(event.data).includes(focus)) continue;
      seen.add(event.id);
      memories.push(event);
    }
    memories.sort((a, b) => a.id.localeCompare(b.id));
    const focusNode = savedByPath.get(focus);
    memories.forEach((event, index) => {
      const date = typeof event.ts === 'string' && /^\d{4}-\d{2}-\d{2}/.test(event.ts) ? event.ts.slice(0, 10) : '';
      const label = safeMarkLabel(`${event.type}${date ? ` · ${date}` : ''}`, event.type);
      const key = `memory:${event.id}`;
      overlayNodes.push(decorationNode(key, label, 'memory', input.vaultId, beside(focusNode, index + 1, 64), 9));
      overlayEdges.push({
        from: focus,
        to: key,
        type: 'memory',
        sentence: `${label} cites ${displayName(focusNode)}.`,
      });
    });
  }

  overlayEdges.sort((a, b) => a.type.localeCompare(b.type) || a.from.localeCompare(b.from) || a.to.localeCompare(b.to));
  return { nodes: overlayNodes, edges: overlayEdges.map(styleOverlay), notice };
}

/**
 * Build the view model for one vault picture.
 * @param {{
 *   vaultId: string,
 *   graph: { nodes: object[], edges: object[], truncated?: boolean, node_limit?: number, note?: string },
 *   focus?: string|null,
 *   hops?: number,
 *   mode?: string,
 *   project?: string|null,
 *   folder?: string|null,
 *   chainNotes?: Array<{ path: string, title?: string|null, date?: string|null }>,
 *   meaningPaths?: string[],
 *   notes?: Array<{ path: string, body?: string }>,
 *   pathTo?: string|null,
 *   filters?: { linkType?: string|null, tag?: string|null, project?: string|null, hubsOnly?: boolean, unlinkedOnly?: boolean },
 *   motion?: string|null,
 *   expand?: string[],
 * }} input
 */
export function shapeVaultPicture(input) {
  assertOneVault(input);
  const graph = input.graph;
  if (!graph || !Array.isArray(graph.nodes) || !Array.isArray(graph.edges)) {
    throw new TypeError('graph required');
  }
  const vaultId = input.vaultId;
  const nodes = graph.nodes
    .filter((node) => node && typeof node.path === 'string')
    .map((node) => ({ ...node, path: node.path.replace(/\\/g, '/'), vaultId: node.vaultId || vaultId }));
  for (const node of nodes) {
    if (node.vaultId !== vaultId) throw new VaultBoundaryError();
  }
  const allowed = new Set(nodes.map((node) => node.path));
  const edges = graph.edges.filter((edge) => (
    edge && allowed.has(edge.from) && allowed.has(edge.to) && edge.from !== edge.to && EXPLICIT_TYPES.includes(edge.type)
  ));
  const boundedGraph = { nodes, edges };
  const byPath = new Map(nodes.map((node) => [node.path, node]));
  const gravity = queryNoteGraph('gravity', null, selectionOf(boundedGraph));
  const gravityByPath = new Map(gravity.notes.map((note) => [note.path, note]));
  const mode = MODES.has(input.mode) ? input.mode : 'neighborhood';
  const hops = input.hops === 2 ? 2 : 1;
  const focus = isSafeRelative(input.focus || '') && allowed.has(input.focus) ? input.focus : null;
  const filters = {
    linkType: EXPLICIT_TYPES.includes(input.filters?.linkType) ? input.filters.linkType : null,
    tag: input.filters?.tag ? String(input.filters.tag) : null,
    project: input.filters?.project ? String(input.filters.project) : null,
    hubsOnly: input.filters?.hubsOnly === true,
    unlinkedOnly: input.filters?.unlinkedOnly === true,
    showTags: input.showTags === true,
    showFiles: input.showFiles === true,
  };

  if (!focus && mode === 'neighborhood') {
    return emptyChoice(input, nodes, 'Choose a note to see what it touches.');
  }
  if (input.focus && !focus) {
    return emptyChoice(input, nodes, 'That note is not in this vault picture.');
  }

  let expanded = [];
  let impact = [];
  if (focus) {
    try {
      impact = queryNoteGraph('impact', focus, selectionOf(boundedGraph)).affected;
    } catch (error) {
      if (!(error instanceof GraphSelectionError)) throw error;
    }
  }
  const distanceOf = new Map(impact.map((item) => [item.path, item.distance]));

  let selectedKeys = [];
  let selectedEdges = [];
  let depthMap = new Map();
  let wide = false;
  let thread = false;
  let pathGoal = null;
  let notice = graph.truncated ? (graph.note || 'This picture is limited to part of the vault.') : '';

  if (mode === 'atlas') {
    wide = true;
    const project = input.project ? String(input.project) : '';
    const folder = input.folder ? String(input.folder).replace(/\\/g, '/').replace(/\/$/, '') : '';
    if (!project && !folder) {
      return emptyChoice(input, [], 'Choose one project or one folder. The atlas does not draw the whole vault.');
    }
    selectedKeys = nodes.filter((node) => {
      if (project && node.project !== project) return false;
      if (folder && !(node.path === folder || node.path.startsWith(`${folder}/`))) return false;
      return true;
    }).map((node) => node.path);
    const keep = new Set(selectedKeys);
    selectedEdges = edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to));
  } else if (mode === 'thread') {
    thread = true;
    const ordered = (input.chainNotes || []).map((note) => String(note.path).replace(/\\/g, '/')).filter((path) => allowed.has(path));
    selectedKeys = ordered;
    selectedEdges = [];
    for (let i = 1; i < ordered.length; i++) {
      selectedEdges.push({ from: ordered[i - 1], to: ordered[i], type: 'causal_chain' });
    }
    if (ordered.length === 0) notice = notice || 'No causal chain is selected in this vault.';
    else if (ordered.length === 1) notice = notice || 'This chain has one note in this vault.';
  } else if (mode === 'explore') {
    wide = true;
    selectedKeys = nodes.map((node) => node.path);
    selectedEdges = edges.slice();
  } else if (mode === 'path') {
    const goal = isSafeRelative(input.pathTo || '') && allowed.has(input.pathTo) ? input.pathTo : null;
    if (!focus || !goal) {
      return emptyChoice(input, nodes, 'Choose two notes in this vault.');
    }
    pathGoal = goal;
    const walked = pathBetween(edges, focus, goal, allowed);
    if (!walked || walked.edges.length === 0) {
      selectedKeys = focus === goal ? [focus] : [focus, goal];
      selectedEdges = [];
      notice = notice || (focus === goal
        ? 'Choose a second note.'
        : `No path connects ${titleFor(focus, byPath)} and ${titleFor(goal, byPath)} in this vault.`);
    } else {
      selectedKeys = walked.nodes;
      selectedEdges = walked.edges;
    }
  } else {
    depthMap = hopDepths(focus, edges, allowed, hops);
    selectedKeys = [...depthMap.keys()];
    const keep = new Set(selectedKeys);
    selectedEdges = edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to));
    const meaning = [];
    const seenMeaning = new Set();
    for (const candidate of input.meaningPaths || []) {
      const hit = normalizeMeaningHit(candidate);
      if (!hit) continue;
      const path = hit.path;
      if (!allowed.has(path) || path === focus || !isSafeRelative(path)) continue;
      if (edges.some((edge) => (
        (edge.from === focus && edge.to === path) || (edge.to === focus && edge.from === path)
      ))) continue;
      if (seenMeaning.has(path)) continue;
      seenMeaning.add(path);
      meaning.push(hit);
      if (meaning.length >= 8) break;
    }
    for (const hit of meaning) {
      if (!depthMap.has(hit.path)) depthMap.set(hit.path, 1);
      if (!keep.has(hit.path)) {
        keep.add(hit.path);
        selectedKeys.push(hit.path);
      }
      selectedEdges.push({ from: focus, to: hit.path, type: 'meaning', heading: hit.heading });
    }
    const visibleBeforeExpand = pictureKeysBeforeExpand(
      selectedKeys,
      selectedEdges,
      byPath,
      gravityByPath,
      filters,
    );
    expanded = applyExpansion(
      { selectedKeys, selectedEdges, depthMap },
      edges,
      allowed,
      input.expand,
      graphNodeLimit(graph),
      visibleBeforeExpand,
      (other, edge) => neighborStaysVisible(other, edge, byPath, gravityByPath, filters),
    );
  }

  const headings = headingsForEdges(input.notes || [], selectedEdges);
  let pictureNodes = selectedKeys.map((key) => {
    const source = byPath.get(key);
    const stats = gravityByPath.get(key);
    const depth = mode === 'neighborhood' ? (depthMap.get(key) ?? 1) : 0;
    const distance = distanceOf.has(key) ? distanceOf.get(key) : null;
    return {
      key,
      path: key,
      title: source?.title ?? null,
      label: titleFor(key, byPath),
      name: titleFor(key, byPath),
      tags: source?.tags || [],
      project: source?.project ?? null,
      vaultId,
      depth: mode === 'neighborhood' ? depth : 0,
      distance: mode === 'path' || mode === 'thread' || mode === 'explore' ? null : distance,
      quiet: (stats?.inbound_count || 0) === 0,
      hub: (stats?.dependent_count || 0) > 0,
      pointed: (stats?.inbound_count || 0) > 0,
      kind: 'saved',
      unresolved: false,
      r: gravityRadius(stats?.inbound_count || 0),
      dependent_count: stats?.dependent_count || 0,
      inbound_count: stats?.inbound_count || 0,
    };
  });

  if (mode === 'neighborhood' && focus) {
    const focusNote = (input.notes || []).find((note) => String(note.path).replace(/\\/g, '/') === focus);
    const showUnresolved = !filters.linkType || filters.linkType === 'wikilink' || filters.linkType === 'markdown';
    if (focusNote && showUnresolved && !filters.tag && !filters.project && !filters.hubsOnly && !filters.unlinkedOnly) {
      const catalog = Array.isArray(input.catalogPaths) && input.catalogPaths.length
        ? input.catalogPaths.map((item) => String(item).replace(/\\/g, '/')).filter(Boolean)
        : nodes.map((node) => node.path);
      const basenameHits = new Map();
      for (const file of catalog) {
        const base = unresolvedBasenameKey(file);
        if (!base) continue;
        basenameHits.set(base, (basenameHits.get(base) || 0) + 1);
      }
      const missing = unresolvedTargets([focusNote], catalog).filter((item) => (
        item.from === focus && (!filters.linkType || item.type === filters.linkType)
      ));
      const shortLabels = disambiguateMarkLabels(missing.map((item) => unresolvedMarkLabel(item.target)));
      const catalogComplete = input.catalogComplete === true;
      missing.forEach((item, index) => {
        const proposePath = (!graph.truncated || catalogComplete)
          ? suggestedPathForUnresolved(item.from, item.type, item.target, {
            basenameMatches: basenameHits.get(unresolvedBasenameKey(item.target)) || 0,
          })
          : null;
        pictureNodes.push({
          key: `unresolved:${item.type}:${item.target}`,
          path: null,
          from: focus,
          title: null,
          label: shortLabels[index],
          target: item.target,
          proposePath,
          tags: [],
          project: null,
          vaultId,
          depth: 1,
          distance: null,
          quiet: false,
          hub: false,
          pointed: false,
          kind: 'unresolved',
          unresolved: true,
          linkType: item.type,
          r: 11,
          dependent_count: 0,
          inbound_count: 0,
        });
      });
    }
  }

  let described = describeEdges(pictureNodes, selectedEdges, focus, byPath, headings);
  let filtered = applyFilters({
    nodes: pictureNodes,
    edges: described,
    focus,
    filters,
    gravity: gravityByPath,
    notice,
  });
  pictureNodes = filtered.nodes;
  described = describeEdges(pictureNodes.filter((node) => !node.unresolved), filtered.edges, focus, byPath, headings);
  notice = filtered.notice || '';

  const layoutNodes = pictureNodes.filter((node) => !node.unresolved);
  let placed;
  if (mode === 'atlas') placed = layoutAtlas(layoutNodes.map((node) => node.key), gravityByPath);
  else if (mode === 'explore') placed = layoutExplore(layoutNodes.map((node) => node.key), described);
  else if (mode === 'thread' || mode === 'path') {
    const line = pictureNodes.filter((node) => !node.unresolved);
    const widest = line.reduce((span, node) => Math.max(span, (Number(node.r) || 11) * 2), 0);
    const step = mode === 'path' ? Math.max(220, widest + 96) : 160;
    placed = layoutThread(line.map((node) => node.key), step);
  }
  else placed = layoutRings(pictureNodes.filter((node) => !node.unresolved));

  const unresolvedNodes = pictureNodes.filter((node) => node.unresolved);
  const anchor = placed.get(focus) || { x: 0, y: 0 };
  const occupied = layoutNodes.map((node) => placed.get(node.key)).filter(Boolean);
  placeUnresolvedMarks(anchor, unresolvedNodes.length, occupied).forEach((point, index) => {
    placed.set(unresolvedNodes[index].key, point);
  });

  for (const node of pictureNodes) {
    const point = placed.get(node.key) || { x: 0, y: 0 };
    node.x = point.x;
    node.y = point.y;
    node.z = point.z || 0;
    node.labelVisible = mode === 'path' || (
      mode === 'explore'
        ? pictureNodes.length <= 12 || node.key === focus
        : mode !== 'neighborhood'
          ? (pictureNodes.length <= 12 || node.hub || node.key === focus)
          : node.depth <= 1 || node.unresolved
    );
    if (mode !== 'explore' && node.distance != null && node.labelVisible) node.label = `${node.label} · ${node.distance}`;
  }
  if (mode === 'explore' && pictureNodes.length > 12) {
    const ranked = pictureNodes
      .filter((node) => node.kind === 'saved' && node.inbound_count > 0)
      .sort((a, b) => b.inbound_count - a.inbound_count || (a.path < b.path ? -1 : 1));
    const named = new Set(ranked.slice(0, 6).map((node) => node.key));
    if (focus) named.add(focus);
    for (const node of pictureNodes) node.labelVisible = named.has(node.key);
  }
  const direct = described.filter((edge) => edge.from === focus || edge.to === focus);
  described = described.concat(unresolvedLinkEdges(pictureNodes, focus, byPath));
  const overlay = attachOverlays(pictureNodes, input, focus, mode);
  if (overlay.notice) notice = notice ? `${notice} ${overlay.notice}` : overlay.notice;
  pictureNodes = pictureNodes.concat(overlay.nodes);
  described = described.concat(overlay.edges);
  placeEdgeGeometry(pictureNodes, described);
  const stats = focus ? gravityByPath.get(focus) : null;
  const reliance = focus ? relianceSentence(stats?.dependent_count || 0, stats?.inbound_count || 0) : '';
  const kept = new Set(pictureNodes.map((node) => node.key));
  const impactList = impact
    .filter((item) => kept.has(item.path) || item.distance > hops)
    .filter((item) => {
      if (filters.tag || filters.project || filters.hubsOnly || filters.unlinkedOnly || filters.linkType) {
        return kept.has(item.path);
      }
      return true;
    })
    .map((item) => ({
      path: item.path,
      distance: item.distance,
      sentence: `${titleFor(item.path, byPath)} is ${item.distance} ${item.distance === 1 ? 'step' : 'steps'} away. It depends on this note.`,
    }));

  const legend = EXPLICIT_TYPES.map((type) => ({ type, ...EDGE_STYLES[type] }));
  if (described.some((edge) => edge.type === 'meaning')) legend.push({ type: 'meaning', ...EDGE_STYLES.meaning });
  for (const type of OVERLAY_TYPES) {
    if (described.some((edge) => edge.type === type)) legend.push({ type, ...OVERLAY_STYLES[type] });
  }
  if (pictureNodes.some((node) => node.unresolved)) {
    legend.push({ type: 'unresolved', dash: '3 3', arrow: false, label: 'Unresolved target', sample: 'dashed square, not a note' });
  }

  const list = described.map((edge) => edge.sentence);
  const walk = focus
    ? walkChoices(focus, edges, allowed, (file) => titleFor(file, byPath))
    : emptyWalk();
  return {
    vaultId,
    mode,
    focus,
    hops,
    walk,
    expanded,
    wide,
    thread,
    truncated: graph.truncated === true,
    absenceConfirmed: input.catalogComplete === true,
    node_limit: graph.node_limit ?? null,
    notice,
    reliance,
    matched_note_count: filtered.matched_note_count ?? 0,
    matched: matchedNoteLabel(filtered.matched_note_count ?? 0),
    sizeLegend: SIZE_LEGEND,
    direct: direct.map((edge) => edge.sentence),
    list,
    impact: impactList,
    hubSentences: mode === 'atlas'
      ? pictureNodes
        .filter((node) => !node.unresolved && node.dependent_count > 0)
        .sort((a, b) => b.dependent_count - a.dependent_count || (a.path < b.path ? -1 : 1))
        .slice(0, 12)
        .map((node) => `${node.dependent_count} ${node.dependent_count === 1 ? 'note leads' : 'notes lead'} back to ${titleFor(node.path, byPath)}.`)
      : [],
    nodes: pictureNodes,
    edges: described,
    legend,
    choices: nodes.map((node) => ({ path: node.path, title: titleFor(node.path, byPath) })).sort((a, b) => a.title.localeCompare(b.title)),
    motion: input.motion === 'recenter' ? 'recenter' : 'still',
    filters,
    project: input.project || '',
    folder: input.folder || '',
    pathTo: pathGoal,
  };
}

/**
 * @param {object} input
 * @param {object[]} nodes
 * @param {string} notice
 */
function emptyChoice(input, nodes, notice) {
  const byPath = new Map(nodes.map((node) => [node.path, node]));
  return {
    vaultId: input.vaultId,
    mode: MODES.has(input.mode) ? input.mode : 'neighborhood',
    focus: null,
    hops: input.hops === 2 ? 2 : 1,
    walk: emptyWalk(),
    expanded: [],
    wide: false,
    thread: false,
    truncated: input.graph?.truncated === true,
    node_limit: input.graph?.node_limit ?? null,
    notice,
    reliance: '',
    matched_note_count: 0,
    matched: matchedNoteLabel(0),
    sizeLegend: SIZE_LEGEND,
    direct: [],
    list: [],
    impact: [],
    hubSentences: [],
    nodes: [],
    edges: [],
    legend: EXPLICIT_TYPES.map((type) => ({ type, ...EDGE_STYLES[type] })),
    choices: nodes.map((node) => ({ path: node.path, title: titleFor(node.path, byPath) })).sort((a, b) => (a.title < b.title ? -1 : 1)),
    motion: 'still',
    filters: {},
    project: input.project || '',
    folder: input.folder || '',
    pathTo: null,
  };
}

/**
 * Links added, links removed, and notes renamed, using `compareNoteGraphs`.
 * Both snapshots must be the same vault. Node `id` is the stable id when a
 * rename should be visible; otherwise the path is the id.
 * @param {{ vaultId: string, graph: { nodes: object[], edges: object[] } }} before
 * @param {{ vaultId: string, graph: { nodes: object[], edges: object[] } }} after
 */
export function shapeVaultChange(before, after) {
  if (!before || !after || before.vaultId !== after.vaultId) throw new VaultBoundaryError();
  assertOneVault(before);
  assertOneVault(after);
  const earlier = snapshotOf(before);
  const later = snapshotOf(after);
  const diff = compareNoteGraphs(earlier, later);
  const pathBefore = (id) => earlier.pathById.get(id) || id;
  const pathAfter = (id) => later.pathById.get(id) || id;
  const added = diff.added.map((edge) => ({
    ...edge,
    fromPath: pathAfter(edge.from),
    toPath: pathAfter(edge.to),
    sentence: `Link added: ${pathAfter(edge.from)} ${verb(edge.type)} ${pathAfter(edge.to)}.`,
  }));
  const removed = diff.removed.map((edge) => ({
    ...edge,
    fromPath: pathBefore(edge.from),
    toPath: pathBefore(edge.to),
    sentence: `Link removed: ${pathBefore(edge.from)} ${verb(edge.type)} ${pathBefore(edge.to)}.`,
  }));
  const renamed = diff.renamed.map((item) => ({
    ...item,
    sentence: `Note renamed from ${item.before} to ${item.after}.`,
  }));
  return {
    vaultId: before.vaultId,
    added,
    removed,
    renamed,
    list: [...added.map((item) => item.sentence), ...removed.map((item) => item.sentence), ...renamed.map((item) => item.sentence)],
  };
}

/**
 * @param {string} type
 */
function verb(type) {
  if (type === 'follows') return 'follows';
  if (type === 'summarizes') return 'summarizes';
  if (type === 'causal_chain') return 'comes before';
  if (type === 'markdown') return 'links to, with a markdown link,';
  if (type === 'wikilink') return 'links to, with a wiki link,';
  return 'connects to';
}

/**
 * @param {{ graph: { nodes: object[], edges: object[] } }} source
 */
function snapshotOf(source) {
  const idByPath = new Map();
  const pathById = new Map();
  for (const node of source.graph.nodes || []) {
    const file = String(node.path).replace(/\\/g, '/');
    const id = node.id ? String(node.id) : file;
    idByPath.set(file, id);
    if (!pathById.has(id)) pathById.set(id, file);
  }
  return {
    edges: (source.graph.edges || []).filter((edge) => idByPath.has(edge.from) && idByPath.has(edge.to)),
    idByPath,
    pathById,
  };
}

/**
 * Read one vault and shape its picture. Client-supplied vault paths are refused.
 * @param {{ vaultId: string, vaultPath: string, ignore?: string[] }} env
 * @param {Record<string, unknown>} query
 * @param {{ findMeaning?: (text: string, vaultId: string, vaultPath: string) => Promise<string[]> }} [hooks]
 */
export async function loadVaultPicture(env, query = {}, hooks = {}) {
  rejectClientVaultOverride(query);
  if (query.vault_id && env.vaultId && String(query.vault_id) !== String(env.vaultId)) {
    throw new VaultBoundaryError();
  }
  const vaultId = String(env.vaultId || '').trim();
  if (!vaultId || !env.vaultPath) throw new VaultBoundaryError();
  const config = { vault_path: env.vaultPath, ignore: env.ignore || [] };
  const built = buildKnowledgeGraph(config);
  const catalogPaths = listMarkdownFiles(env.vaultPath, { ignore: env.ignore || [] });
  let graphNodes = (built.nodes || []).map((node) => ({ ...node, vaultId }));
  let graphEdges = built.edges || [];
  if (env.scope && (env.scope.projects?.length || env.scope.folders?.length)) {
    const visible = new Set(applyScopeFilterToNotes(graphNodes, env.scope).map((node) => node.path));
    graphNodes = graphNodes.filter((node) => visible.has(node.path));
    graphEdges = graphEdges.filter((edge) => visible.has(edge.from) && visible.has(edge.to));
  }
  const graph = { ...built, nodes: graphNodes, edges: graphEdges };
  const visiblePaths = new Set(graphNodes.map((node) => node.path));
  const focus = isSafeRelative(query.focus) ? String(query.focus) : null;
  const mode = MODES.has(query.mode) ? String(query.mode) : 'neighborhood';
  const showTags = query.show_tags === '1' || query.show_tags === 1 || query.show_tags === true;
  const showFiles = query.show_files === '1' || query.show_files === 1 || query.show_files === true;
  let notes = [];
  if (focus && visiblePaths.has(focus)) {
    try {
      notes.push(readNote(env.vaultPath, focus));
    } catch {
      notes = [];
    }
  }
  const incident = new Set();
  if (focus) {
    for (const edge of graph.edges || []) {
      if (edge.from === focus || edge.to === focus) incident.add(edge.from);
    }
  }
  for (const file of incident) {
    if (notes.length >= 80) break;
    if (notes.some((note) => note.path === file)) continue;
    try {
      notes.push(readNote(env.vaultPath, file));
    } catch {
      /* A missing file stays out of the picture. */
    }
  }
  let chainNotes = [];
  if (mode === 'thread') {
    const chainFromQuery = typeof query.chain === 'string' ? query.chain : '';
    const chainFromNote = notes[0]?.causal_chain_id || notes[0]?.frontmatter?.causal_chain_id || '';
    const chainId = chainFromQuery || chainFromNote;
    if (chainId) {
      chainNotes = listNotesForCausalChainId(config, String(chainId)).map((note) => ({
        path: note.path,
        title: note.frontmatter?.title ?? null,
        date: note.date || note.frontmatter?.date || null,
      }));
    }
  }
  let meaningPaths = [];
  if (mode === 'neighborhood' && focus && visiblePaths.has(focus) && typeof hooks.findMeaning === 'function') {
    const title = graph.nodes.find((node) => node.path === focus)?.title || focus;
    try {
      const found = await hooks.findMeaning(String(title), vaultId, env.vaultPath);
      meaningPaths = Array.isArray(found) ? found : [];
    } catch {
      meaningPaths = [];
    }
  }
  const filters = {
    linkType: typeof query.link_type === 'string' ? query.link_type : null,
    tag: typeof query.tag === 'string' ? query.tag : null,
    project: mode === 'atlas' ? null : (typeof query.project === 'string' ? query.project : null),
    hubsOnly: query.hubs === '1' || query.hubs === 'true',
    unlinkedOnly: query.unlinked === '1' || query.unlinked === 'true',
  };
  let attachments = [];
  if (showFiles) {
    try {
      const rows = typeof hooks.listFiles === 'function'
        ? await hooks.listFiles()
        : deriveAllAttachments(env.vaultPath, env.dataDir || '', vaultId, { vaultConfig: config });
      attachments = (Array.isArray(rows) ? rows : []).filter((row) => !env.agent || row?.agent_visible === true);
    } catch {
      attachments = [];
    }
  }
  let memories = [];
  if (mode === 'neighborhood' && focus && visiblePaths.has(focus)) {
    try {
      if (typeof hooks.listMemories === 'function') {
        memories = await hooks.listMemories();
      } else if (env.dataDir) {
        const { createMemoryManager } = await import('./memory.mjs');
        const mm = createMemoryManager({ data_dir: env.dataDir, vault_path: env.vaultPath }, vaultId);
        memories = mm.list({ limit: 200 });
      }
      if (!Array.isArray(memories)) memories = [];
    } catch {
      memories = [];
    }
  }
  return shapeVaultPicture({
    vaultId,
    graph,
    focus,
    hops: query.hops === '2' || query.hops === 2 ? 2 : 1,
    mode,
    project: typeof query.project === 'string' ? query.project : null,
    folder: typeof query.folder === 'string' ? query.folder : null,
    chainNotes,
    meaningPaths,
    notes,
    pathTo: typeof query.path_to === 'string' ? query.path_to : null,
    filters,
    expand: expandQuerySelections(query.expand),
    showTags,
    showFiles,
    catalogPaths,
    catalogComplete: true,
    attachments,
    memories,
    motion: query.motion === 'recenter' ? 'recenter' : 'still',
  });
}

/**
 * Draw the planned Muse domain around a picture that is already one vault.
 * The added people, places, and events are a preview. They are not read from
 * Muse or MuseHub, and they are not notes in the vault.
 * @param {object} picture
 * @returns {object}
 */
export function withDomainPreview(picture) {
  if (!picture || !Array.isArray(picture.nodes)) return picture;
  const notes = picture.nodes.filter((node) => node.path && !node.unresolved && !node.preview);
  if (!notes.length) return { ...picture, domainPreview: false };
  const find = (path) => notes.find((node) => node.path === path) || null;
  const home = find('sources-hub.md') || find('library-hub.md') || find('lamps-hub.md') || notes[0];
  const journal = find('history-hub.md') || find('timeline-hub.md') || find('night-hub.md') || notes[Math.min(1, notes.length - 1)];
  const work = find('charts-hub.md') || home;
  const rooms = find('rooms-hub.md') || notes[Math.min(2, notes.length - 1)];
  const roads = find('roads-hub.md') || notes[Math.min(3, notes.length - 1)];
  const beside = (anchor, dx, dy, dz) => ({
    x: (Number(anchor?.x) || 0) + dx,
    y: (Number(anchor?.y) || 0) + dy,
    z: (Number(anchor?.z) || 0) + dz,
  });
  const kinds = [
    ['domain:community:night-circle', 'Night circle', 'Community', '#f5e663', beside(journal, 72, -48, 36)],
    ['domain:event:dawn-gathering', 'Dawn gathering', 'Event', '#ff7ad9', beside(home, 78, 36, -24)],
    ['domain:place:harbor', 'Harbor', 'Place', '#818cf8', beside(home, 28, 88, 18)],
    ['domain:persona:ada', 'Ada', 'Persona', '#f43f5e', beside(home, -36, 64, 42)],
    ['domain:topic:light', 'Light', 'Topic', '#d7e3f4', beside(work, 70, -28, 20)],
    ['domain:community:book-circle', 'Book circle', 'Community', '#f5e663', beside(rooms, -70, 44, 28)],
    ['domain:event:morning-review', 'Morning review', 'Event', '#ff7ad9', beside(rooms, 66, -40, -22)],
    ['domain:place:studio', 'Studio', 'Place', '#818cf8', beside(rooms, 24, 82, 16)],
    ['domain:persona:sam', 'Sam', 'Persona', '#f43f5e', beside(roads, -52, 58, 32)],
    ['domain:topic:directions', 'Directions', 'Topic', '#d7e3f4', beside(roads, 78, -26, 18)],
  ];
  const added = kinds.map(([key, label, kind, color, point]) => ({
    key,
    path: null,
    title: label,
    label,
    tags: [],
    project: kind,
    color,
    preview: true,
    vaultId: picture.vaultId,
    depth: 0,
    distance: null,
    quiet: false,
    hub: false,
    pointed: false,
    kind: 'domain',
    unresolved: false,
    r: 18,
    dependent_count: 0,
    inbound_count: 0,
    x: point.x,
    y: point.y,
    z: point.z,
    labelVisible: true,
  }));
  const byKey = new Map(notes.map((node) => [node.key, node]));
  for (const node of added) byKey.set(node.key, node);
  const links = [
    ['domain:community:night-circle', 'domain:event:dawn-gathering', 'The community Night circle hosts the event Dawn gathering.'],
    ['domain:event:dawn-gathering', 'domain:place:harbor', 'The event Dawn gathering happens at the place Harbor.'],
    ['domain:persona:ada', 'domain:event:dawn-gathering', 'The person Ada facilitates the event Dawn gathering.'],
    [home.key, 'domain:event:dawn-gathering', `${home.label} documents the event Dawn gathering.`],
    [work.key, 'domain:topic:light', `${work.label} is about the topic Light.`],
    [journal.key, 'domain:community:night-circle', `${journal.label} records the community Night circle.`],
    ['domain:persona:ada', 'domain:community:night-circle', 'The person Ada belongs to the community Night circle.'],
    ['domain:event:dawn-gathering', 'domain:topic:light', 'The event Dawn gathering is about the topic Light.'],
    ['domain:community:book-circle', 'domain:event:morning-review', 'The community Book circle hosts the event Morning review.'],
    ['domain:event:morning-review', 'domain:place:studio', 'The event Morning review happens at the place Studio.'],
    ['domain:persona:sam', 'domain:event:morning-review', 'The person Sam facilitates the event Morning review.'],
    ['domain:persona:sam', 'domain:community:book-circle', 'The person Sam belongs to the community Book circle.'],
    [rooms.key, 'domain:event:morning-review', `${rooms.label} documents the event Morning review.`],
    [roads.key, 'domain:topic:directions', `${roads.label} is about the topic Directions.`],
  ];
  const domainEdges = links.map(([from, to, sentence]) => {
    const start = byKey.get(from);
    const end = byKey.get(to);
    return {
      from,
      to,
      type: 'domain',
      preview: true,
      dash: '8 3 2 3',
      arrow: true,
      sentence: `${sentence} This is a domain preview, not a saved note link.`,
      x1: start?.x || 0,
      y1: start?.y || 0,
      x2: end?.x || 0,
      y2: end?.y || 0,
    };
  });
  const notice = 'Muse preview. These extra connections are drawn from the domain plan. They are not read from Muse or MuseHub yet.';
  return {
    ...picture,
    domainPreview: true,
    notice: picture.notice ? `${picture.notice} ${notice}` : notice,
    nodes: picture.nodes.concat(added),
    edges: picture.edges.concat(domainEdges),
    list: (picture.list || []).concat(domainEdges.map((edge) => edge.sentence)),
    legend: (picture.legend || []).concat([{
      type: 'domain',
      dash: '8 3 2 3',
      arrow: true,
      label: 'Domain preview',
      sample: 'not connected to Muse yet',
    }]),
  };
}
