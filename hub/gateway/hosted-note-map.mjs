/**
 * Build a hosted vault picture from the canister note-list rows for one
 * authorized caller and vault. Pure transformation: no filesystem, network,
 * or environment reads.
 *
 * Contract: docs/HOSTED-MAP-FREEZE.md (HOSTED-MAP-a, frozen: true).
 */

import {
  expandQuerySelections,
  rejectClientVaultOverride,
  shapeVaultPicture,
  VaultBoundaryError,
} from '../../lib/note-neighborhood.mjs';
import { buildFrontmatterLinks, buildNoteLinks } from '../../lib/note-links.mjs';
import { effectiveProjectSlug, normalizeSlug, normalizeTags } from '../../lib/vault.mjs';
import { MCP_RESOURCE_PAGE_SIZE } from '../../mcp/resources/pagination.mjs';
import { applyScopeFilterToNotes } from '../lib/scope-filter.mjs';
import { materializeListFrontmatter } from './note-facets.mjs';

export const UNAVAILABLE_NOTICE = 'The note map is unavailable.';
export const UNREADABLE_FOCUS_NOTICE = 'That note is not in this vault picture.';

export const ONE_VAULT_ERROR_BODY = Object.freeze({
  error: 'A picture is one vault.',
  code: 'one_vault',
  nodes: Object.freeze([]),
  edges: Object.freeze([]),
  list: Object.freeze([]),
});

const MODES = new Set(['neighborhood', 'explore', 'atlas', 'thread', 'path']);
const LINK_TYPES = new Set(['wikilink', 'markdown', 'follows', 'summarizes', 'causal_chain']);

const REFUSED_PRESENT_KEYS = Object.freeze([
  'user_id',
  'uid',
  'x-user-id',
  'x_user_id',
]);

/**
 * Exact pathname check for the hosted picture route, ignoring query string and
 * one trailing slash.
 *
 * @param {unknown} pathname
 * @returns {boolean}
 */
export function isHostedNoteMapPath(pathname) {
  if (typeof pathname !== 'string') return false;
  const noQuery = pathname.split('?')[0];
  return noQuery === '/api/v1/notes/map' || noQuery === '/api/v1/notes/map/';
}

/**
 * Local relative-path guard matching `lib/note-neighborhood.mjs`.
 *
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
 * Inspect one query or body object for refused override or identity keys.
 *
 * @param {unknown} source
 */
function inspectRefusedObject(source) {
  if (!source || typeof source !== 'object') return;
  rejectClientVaultOverride(/** @type {Record<string, unknown>} */ (source));
  for (const key of REFUSED_PRESENT_KEYS) {
    if (Object.prototype.hasOwnProperty.call(source, key) && source[key] !== undefined) {
      throw new VaultBoundaryError();
    }
  }
}

/**
 * Reject client-supplied graph/override/identity inputs or a mismatched
 * `vault_id` query parameter before any canister read or note inspection.
 *
 * @param {unknown} query
 * @param {unknown} body
 * @param {string} headerVaultId
 */
export function assertNoRefusedPictureInputs(query, body, headerVaultId) {
  const vaultId = String(headerVaultId || 'default').trim() || 'default';
  inspectRefusedObject(query);
  inspectRefusedObject(body);
  if (query && typeof query === 'object' && Object.prototype.hasOwnProperty.call(query, 'vault_id')) {
    const raw = query.vault_id;
    if (raw !== undefined) {
      if (raw === null || String(raw).trim() !== vaultId) {
        throw new VaultBoundaryError();
      }
    }
  }
}

/**
 * Build the deterministic HTTP 200 unavailable picture returned when the
 * canister cannot be read or yields an invalid payload.
 *
 * @param {string} vaultId
 * @param {Record<string, unknown>} [query]
 * @returns {Record<string, unknown>}
 */
export function unavailableVaultPicture(vaultId, query = {}) {
  const vid = String(vaultId || 'default').trim() || 'default';
  const q = query && typeof query === 'object' ? query : {};
  const mode = MODES.has(q.mode) ? String(q.mode) : 'neighborhood';
  const hops = q.hops === '2' || q.hops === 2 ? 2 : 1;
  const base = shapeVaultPicture({
    vaultId: vid,
    graph: { nodes: [], edges: [], truncated: false },
    focus: null,
    hops,
    mode: 'neighborhood',
    project: typeof q.project === 'string' ? q.project : null,
    folder: typeof q.folder === 'string' ? q.folder : null,
    pathTo: null,
    chainNotes: [],
    meaningPaths: [],
    notes: [],
    filters: {},
    expand: [],
    showTags: false,
    showFiles: false,
    catalogPaths: [],
    catalogComplete: false,
    attachments: [],
    memories: [],
    motion: 'still',
  });
  return {
    ...base,
    mode,
    wide: mode === 'explore' || mode === 'atlas',
    nodes: [],
    edges: [],
    list: [],
    choices: [],
    direct: [],
    impact: [],
    matched_note_count: 0,
    matched: '0 notes matched',
    notice: UNAVAILABLE_NOTICE,
  };
}

/**
 * Validate that a raw canister frontmatter value can be decoded into a plain
 * object (matching `parseFrontmatterJsonText` up to 8 JSON-string layers).
 * Malformed JSON, arrays, and non-object primitives are rejected as unreadable.
 *
 * @param {unknown} raw
 * @returns {boolean}
 */
function isReadableFrontmatter(raw) {
  if (raw == null) return true;
  if (typeof raw === 'object') return !Array.isArray(raw);
  if (typeof raw !== 'string') return false;
  let cur = raw.replace(/^\uFEFF/, '').trim();
  if (!cur) return true;
  for (let i = 0; i < 8; i += 1) {
    try {
      const parsed = JSON.parse(cur);
      if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return true;
      }
      if (typeof parsed === 'string') {
        const next = parsed.trim();
        if (next === cur) return false;
        cur = next;
        continue;
      }
      return false;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Build the vault picture JSON object from canister note-list rows.
 *
 * @param {string} vaultId - Authorized vault id (from `X-Vault-Id`, defaulting to `default`).
 * @param {Array<{ path?: unknown, frontmatter?: unknown, body?: unknown }>} rows - Canister list rows.
 * @param {Record<string, unknown>} [query] - Request query parameters.
 * @param {{ projects?: string[], folders?: string[] } | null} [scope] - Optional caller scope filter.
 * @returns {Record<string, unknown>}
 */
export function pictureFromCanisterNotes(vaultId, rows, query = {}, scope = null) {
  const vid = String(vaultId || 'default').trim() || 'default';
  const q = query && typeof query === 'object' ? query : {};
  assertNoRefusedPictureInputs(q, null, vid);

  const rawRows = Array.isArray(rows) ? rows : [];
  const safeRows = [];
  for (let i = 0; i < rawRows.length; i += 1) {
    const row = rawRows[i];
    if (!row || typeof row !== 'object') continue;
    if (!isSafeRelative(row.path)) continue;
    safeRows.push({ path: row.path.trim(), row, _idx: i });
  }

  // Stable-sort by path; when two rows share a path, keep the earlier canister
  // row before readability filtering so a later row cannot replace an
  // unreadable earlier one.
  safeRows.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a._idx - b._idx));
  const firstByPath = [];
  let lastPath = null;
  for (const entry of safeRows) {
    if (entry.path === lastPath) continue;
    lastPath = entry.path;
    firstByPath.push(entry);
  }

  // Pre-readability, pre-scope, pre-cap catalog matching the local loader so
  // scoped-out or unreadable existing notes are never surfaced as unsaved marks.
  const catalogPaths = firstByPath.map((entry) => entry.path);

  const keptRows = [];
  for (const { path: notePath, row } of firstByPath) {
    if (!isReadableFrontmatter(row.frontmatter)) continue;
    if (typeof row.body !== 'string') continue;
    let frontmatter;
    try {
      frontmatter = materializeListFrontmatter(row.frontmatter);
    } catch {
      continue;
    }
    keptRows.push({
      path: notePath,
      frontmatter,
      body: row.body,
      title: frontmatter?.title ?? null,
      tags: normalizeTags(frontmatter?.tags),
      project: effectiveProjectSlug(notePath, frontmatter) || null,
    });
  }

  let scopedRows = keptRows;
  if (scope && typeof scope === 'object' && (scope.projects?.length || scope.folders?.length)) {
    scopedRows = applyScopeFilterToNotes(keptRows, scope);
  }

  let graphNodes = scopedRows.map((r) => ({
    path: r.path,
    title: r.title,
    tags: r.tags,
    project: r.project,
    vaultId: vid,
  }));

  let graphEdges = buildNoteLinks(scopedRows).concat(buildFrontmatterLinks(scopedRows));

  const byChain = new Map();
  for (const r of scopedRows) {
    const c = r.frontmatter?.causal_chain_id;
    if (c == null) continue;
    const k = normalizeSlug(String(c));
    if (!k) continue;
    if (!byChain.has(k)) byChain.set(k, []);
    byChain.get(k).push(r.path);
  }
  for (const group of byChain.values()) {
    if (group.length < 2) continue;
    group.sort();
    for (let i = 1; i < group.length; i += 1) {
      graphEdges.push({ from: group[i - 1], to: group[i], type: 'causal_chain' });
    }
  }

  let graph;
  if (graphNodes.length > MCP_RESOURCE_PAGE_SIZE) {
    graphNodes = graphNodes.slice(0, MCP_RESOURCE_PAGE_SIZE);
    const keep = new Set(graphNodes.map((n) => n.path));
    graphEdges = graphEdges.filter((e) => keep.has(e.from) && keep.has(e.to));
    graph = {
      truncated: true,
      node_limit: MCP_RESOURCE_PAGE_SIZE,
      nodes: graphNodes,
      edges: graphEdges,
      note: `Graph truncated to ${MCP_RESOURCE_PAGE_SIZE} nodes; refine with list/search tools.`,
    };
  } else {
    graph = {
      nodes: graphNodes,
      edges: graphEdges,
      truncated: false,
    };
  }

  const graphPaths = new Set(graphNodes.map((n) => n.path));
  const mode = MODES.has(q.mode) ? String(q.mode) : 'neighborhood';
  const hops = q.hops === '2' || q.hops === 2 ? 2 : 1;
  const rawFocus = typeof q.focus === 'string' ? q.focus.trim() : '';
  const safeFocus = rawFocus && isSafeRelative(rawFocus) ? rawFocus : null;
  const showTags = q.show_tags === '1' || q.show_tags === 1 || q.show_tags === true || q.show_tags === 'true';
  const showFiles = q.show_files === '1' || q.show_files === 1 || q.show_files === true || q.show_files === 'true';
  const motion = q.motion === 'recenter' ? 'recenter' : 'still';

  let chainNotes = [];
  if (mode === 'thread') {
    const focusRecord = safeFocus ? scopedRows.find((r) => r.path === safeFocus) : null;
    const chainFromQuery = typeof q.chain === 'string' ? q.chain : '';
    const chainFromNote =
      focusRecord?.frontmatter?.causal_chain_id != null
        ? String(focusRecord.frontmatter.causal_chain_id)
        : '';
    const chainId = chainFromQuery || chainFromNote;
    const chainKey = chainId ? normalizeSlug(String(chainId)) : '';
    if (chainKey) {
      chainNotes = scopedRows
        .filter((r) => {
          const cid = r.frontmatter?.causal_chain_id;
          return cid != null && normalizeSlug(String(cid)) === chainKey;
        })
        .map((r) => ({
          path: r.path,
          title: r.title,
          date: r.frontmatter?.date ?? null,
        }))
        .sort((a, b) => {
          const da = String(a.date ?? '');
          const db = String(b.date ?? '');
          const c = da.localeCompare(db);
          if (c !== 0) return c;
          return a.path.localeCompare(b.path);
        });
    }
  }

  const filters = {
    linkType: typeof q.link_type === 'string' && LINK_TYPES.has(q.link_type) ? q.link_type : null,
    tag: typeof q.tag === 'string' ? q.tag : null,
    project: mode === 'atlas' ? null : (typeof q.project === 'string' ? q.project : null),
    hubsOnly: q.hubs === '1' || q.hubs === 'true',
    unlinkedOnly: q.unlinked === '1' || q.unlinked === 'true',
  };

  const picture = shapeVaultPicture({
    vaultId: vid,
    graph,
    focus: rawFocus || null,
    hops,
    mode,
    project: typeof q.project === 'string' ? q.project : null,
    folder: typeof q.folder === 'string' ? q.folder : null,
    chainNotes,
    meaningPaths: [],
    notes: scopedRows,
    pathTo: typeof q.path_to === 'string' ? q.path_to : null,
    filters,
    expand: expandQuerySelections(q.expand),
    showTags,
    showFiles,
    catalogPaths,
    catalogComplete: true,
    attachments: [],
    memories: [],
    motion,
  });

  if (rawFocus && (!safeFocus || !graphPaths.has(safeFocus))) {
    return {
      ...picture,
      notice: UNREADABLE_FOCUS_NOTICE,
    };
  }

  return picture;
}

export { VaultBoundaryError };
