/**
 * Shape one vault's existing knowledge graph into a note map.
 *
 * The graph is built only by `buildKnowledgeGraph`. Reliance and distance come
 * only from `queryNoteGraph`. This module does not parse a second kind of link.
 * A picture that names two vaults is refused before any node is placed.
 */

import { buildKnowledgeGraph, listNotesForCausalChainId } from '../mcp/resources/graph.mjs';
import { compareNoteLinks, createNoteLinkResolver, noteLinkReferences } from './note-links.mjs';
import { GraphSelectionError, compareNoteGraphs, queryNoteGraph } from './selected-note-graph.mjs';
import { readNote } from './vault.mjs';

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

/**
 * Circle radius in map units. Zero means nothing leads back to the note.
 * @param {number} dependentCount
 * @returns {number}
 */
export function gravityRadius(dependentCount) {
  const count = Number.isFinite(dependentCount) ? dependentCount : 0;
  if (count <= 0) return 11;
  return Math.min(36, 15 + Math.round(Math.sqrt(count) * 6));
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
function rejectClientVaultOverride(query) {
  if (!query || typeof query !== 'object') return;
  for (const key of ['vault_path', 'vaultPath', 'second_vault', 'secondVault', 'other_vault', 'otherVault']) {
    if (query[key]) throw new VaultBoundaryError();
  }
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
  if (edge.heading) sentence += `. The link names the heading "${edge.heading}"`;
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
 * @param {string[]} ordered
 */
function layoutThread(ordered) {
  const placed = new Map();
  ordered.forEach((key, index) => {
    placed.set(key, { x: index * 160, y: 0 });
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
function applyFilters(picture) {
  const filters = picture.filters || {};
  const active = ['linkType', 'tag', 'project', 'hubsOnly', 'unlinkedOnly'].filter((key) => {
    if (key === 'hubsOnly' || key === 'unlinkedOnly') return filters[key] === true;
    return Boolean(filters[key]);
  });
  if (active.length > 1) {
    return { ...picture, notice: picture.notice || 'Choose one filter.' };
  }
  if (active.length === 0) return picture;
  let nodes = picture.nodes.slice();
  let edges = picture.edges.slice();
  let notice = picture.notice || '';
  const focus = picture.focus;

  if (filters.linkType) {
    edges = edges.filter((edge) => edge.type === filters.linkType);
    nodes = nodes.filter((node) => {
      if (node.unresolved) return node.linkType === filters.linkType && (!focus || node.from === focus);
      if (node.key === focus) return edges.some((edge) => edge.from === focus || edge.to === focus);
      return edges.some((edge) => edge.from === node.key || edge.to === node.key);
    });
    if (focus && !edges.some((edge) => edge.from === focus || edge.to === focus)) {
      notice = 'This note has no connection of that kind in this picture.';
    }
  } else if (filters.tag) {
    const tag = String(filters.tag);
    nodes = nodes.filter((node) => !node.unresolved && (node.tags || []).includes(tag));
    const keep = new Set(nodes.map((node) => node.key));
    edges = edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to));
    if (focus && !keep.has(focus)) notice = 'This note does not have that tag.';
  } else if (filters.project) {
    const project = String(filters.project);
    nodes = nodes.filter((node) => !node.unresolved && node.project === project);
    const keep = new Set(nodes.map((node) => node.key));
    edges = edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to));
    if (focus && !keep.has(focus)) notice = 'This note is not in that project.';
  } else if (filters.hubsOnly) {
    nodes = nodes.filter((node) => !node.unresolved && (picture.gravity.get(node.key)?.dependent_count || 0) > 0);
    const keep = new Set(nodes.map((node) => node.key));
    edges = edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to) && edge.type !== 'meaning');
    if (focus && !keep.has(focus)) notice = 'Nothing leads back to this note, so the hubs filter hides it.';
  } else if (filters.unlinkedOnly) {
    nodes = nodes.filter((node) => {
      if (node.unresolved) return false;
      return (picture.gravity.get(node.key)?.inbound_count || 0) === 0;
    });
    const keep = new Set(nodes.map((node) => node.key));
    edges = edges.filter((edge) => keep.has(edge.from) && keep.has(edge.to));
    if (focus && !keep.has(focus)) notice = 'Something links to this note, so the unlinked filter hides it.';
  }
  return { ...picture, nodes, edges, notice };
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
    const style = EDGE_STYLES[edge.type] || EDGE_STYLES.wikilink;
    const heading = headings.get(`${edge.from}\0${edge.to}\0${edge.type}`) || null;
    const described = { ...edge, heading };
    return {
      ...edge,
      heading,
      sentence: connectionSentence(described, focus, title),
      dash: style.dash,
      arrow: style.arrow,
      meaning: edge.type === 'meaning',
    };
  });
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
  };

  if (!focus && mode === 'neighborhood') {
    return emptyChoice(input, nodes, 'Choose a note to see what it touches.');
  }
  if (input.focus && !focus) {
    return emptyChoice(input, nodes, 'That note is not in this vault picture.');
  }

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
    const walked = pathBetween(edges, focus, goal, allowed);
    if (!walked || walked.edges.length === 0) {
      selectedKeys = focus === goal ? [focus] : [focus, goal];
      selectedEdges = [];
      notice = notice || (focus === goal ? 'Choose a second note.' : 'No path connects these notes in this vault.');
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
    for (const candidate of input.meaningPaths || []) {
      const path = String(candidate || '').replace(/\\/g, '/');
      if (!allowed.has(path) || path === focus || !isSafeRelative(path)) continue;
      if (edges.some((edge) => (
        (edge.from === focus && edge.to === path) || (edge.to === focus && edge.from === path)
      ))) continue;
      if (meaning.includes(path)) continue;
      meaning.push(path);
      if (meaning.length >= 8) break;
    }
    for (const path of meaning) {
      if (!depthMap.has(path)) depthMap.set(path, 1);
      if (!keep.has(path)) {
        keep.add(path);
        selectedKeys.push(path);
      }
      selectedEdges.push({ from: focus, to: path, type: 'meaning' });
    }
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
      tags: source?.tags || [],
      project: source?.project ?? null,
      vaultId,
      depth: mode === 'neighborhood' ? depth : 0,
      distance: mode === 'path' || mode === 'thread' || mode === 'explore' ? null : distance,
      quiet: (stats?.dependent_count || 0) === 0,
      hub: (stats?.dependent_count || 0) > 0,
      unresolved: false,
      r: gravityRadius(stats?.dependent_count || 0),
      dependent_count: stats?.dependent_count || 0,
      inbound_count: stats?.inbound_count || 0,
    };
  });

  if (mode === 'neighborhood' && focus) {
    const focusNote = (input.notes || []).find((note) => String(note.path).replace(/\\/g, '/') === focus);
    const showUnresolved = !filters.linkType || filters.linkType === 'wikilink' || filters.linkType === 'markdown';
    if (focusNote && showUnresolved && !filters.tag && !filters.project && !filters.hubsOnly && !filters.unlinkedOnly) {
      for (const item of unresolvedTargets([focusNote], nodes.map((node) => node.path))) {
        if (item.from !== focus) continue;
        if (filters.linkType && item.type !== filters.linkType) continue;
        pictureNodes.push({
          key: `unresolved:${item.type}:${item.target}`,
          path: null,
          from: focus,
          title: null,
          label: item.target,
          tags: [],
          project: null,
          vaultId,
          depth: 1,
          distance: null,
          quiet: true,
          hub: false,
          unresolved: true,
          linkType: item.type,
          r: 11,
          dependent_count: 0,
          inbound_count: 0,
        });
      }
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
  else if (mode === 'thread' || mode === 'path') placed = layoutThread(pictureNodes.filter((node) => !node.unresolved).map((node) => node.key));
  else placed = layoutRings(pictureNodes.filter((node) => !node.unresolved));

  const unresolvedNodes = pictureNodes.filter((node) => node.unresolved);
  const anchor = placed.get(focus) || { x: 0, y: 0 };
  unresolvedNodes.forEach((node, index) => {
    const angle = Math.PI / 2 + index * 0.4;
    placed.set(node.key, { x: anchor.x + Math.cos(angle) * 150, y: anchor.y + Math.sin(angle) * 150 });
  });

  for (const node of pictureNodes) {
    const point = placed.get(node.key) || { x: 0, y: 0 };
    node.x = point.x;
    node.y = point.y;
    node.z = point.z || 0;
    node.labelVisible = mode === 'explore'
      ? pictureNodes.length <= 12 || node.key === focus
      : mode !== 'neighborhood'
        ? (pictureNodes.length <= 12 || node.hub || node.key === focus)
        : node.depth <= 1 || node.unresolved;
    if (mode !== 'explore' && node.distance != null && node.labelVisible) node.label = `${node.label} · ${node.distance}`;
  }
  if (mode === 'explore' && pictureNodes.length > 12) {
    const ranked = pictureNodes
      .filter((node) => !node.unresolved && node.dependent_count > 0)
      .sort((a, b) => b.dependent_count - a.dependent_count || (a.path < b.path ? -1 : 1));
    const named = new Set(ranked.slice(0, 6).map((node) => node.key));
    if (focus) named.add(focus);
    for (const node of pictureNodes) node.labelVisible = named.has(node.key);
  }
  placeEdgeGeometry(pictureNodes, described);

  const direct = described.filter((edge) => edge.from === focus || edge.to === focus);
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
  if (pictureNodes.some((node) => node.unresolved)) {
    legend.push({ type: 'unresolved', dash: '3 3', arrow: false, label: 'Unresolved target', sample: 'dashed square, not a note' });
  }

  const list = described.map((edge) => edge.sentence);
  return {
    vaultId,
    mode,
    focus,
    hops,
    wide,
    thread,
    truncated: graph.truncated === true,
    node_limit: graph.node_limit ?? null,
    notice,
    reliance,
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
    wide: false,
    thread: false,
    truncated: input.graph?.truncated === true,
    node_limit: input.graph?.node_limit ?? null,
    notice,
    reliance: '',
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
  const graph = {
    ...built,
    nodes: (built.nodes || []).map((node) => ({ ...node, vaultId })),
  };
  const focus = isSafeRelative(query.focus) ? String(query.focus) : null;
  const mode = MODES.has(query.mode) ? String(query.mode) : 'neighborhood';
  let notes = [];
  if (focus) {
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
  if (mode === 'neighborhood' && focus && typeof hooks.findMeaning === 'function') {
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
  const beside = (anchor, dx, dy, dz) => ({
    x: (Number(anchor?.x) || 0) + dx,
    y: (Number(anchor?.y) || 0) + dy,
    z: (Number(anchor?.z) || 0) + dz,
  });
  const kinds = [
    ['domain:community:night-circle', 'Night circle', 'Community', '#f5e663', beside(journal, 72, -48, 36)],
    ['domain:event:dawn-gathering', 'Dawn gathering', 'Event', '#ff7ad9', beside(home, 78, 36, -24)],
    ['domain:place:harbor', 'Harbor', 'Place', '#2ec4b6', beside(home, 28, 88, 18)],
    ['domain:persona:ada', 'Ada', 'Persona', '#ff8c42', beside(home, -36, 64, 42)],
    ['domain:topic:light', 'Light', 'Topic', '#d7e3f4', beside(work, 70, -28, 20)],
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
    ['domain:community:night-circle', 'domain:event:dawn-gathering', 'Night circle hosts Dawn gathering.'],
    ['domain:event:dawn-gathering', 'domain:place:harbor', 'Dawn gathering occurs at Harbor.'],
    ['domain:persona:ada', 'domain:event:dawn-gathering', 'Ada facilitates Dawn gathering.'],
    [home.key, 'domain:event:dawn-gathering', `${home.label} documents Dawn gathering.`],
    [work.key, 'domain:topic:light', `${work.label} is about Light.`],
    [journal.key, 'domain:community:night-circle', `${journal.label} records Night circle.`],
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
