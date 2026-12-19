/**
 * Draw a note-map view model. The model already names every line; this file
 * only paints those facts and keeps the list in the same words.
 */

export {
  suggestedPathForUnresolved,
  proposeUnresolvedAvailability,
  sourceStillNamesTarget,
  freshProposePath,
} from './note-map-propose.mjs';

/**
 * @param {number} length
 * @param {number} index
 * @param {string} key
 * @returns {number}
 */
export function nextSelectionIndex(length, index, key) {
  if (length <= 0) return 0;
  const current = Number.isFinite(index) ? index : 0;
  if (key === 'Home') return 0;
  if (key === 'End') return length - 1;
  if (key === 'ArrowRight' || key === 'ArrowDown') return (current + 1) % length;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (current - 1 + length) % length;
  return current;
}

/** Closest and farthest the picture may be drawn. */
export const CAMERA_MIN_SCALE = 0.5;
export const CAMERA_MAX_SCALE = 4;

/**
 * Keep a zoom level inside the allowed range.
 * @param {number} scale
 * @returns {number}
 */
export function clampCameraScale(scale) {
  if (!Number.isFinite(scale) || scale <= 0) return 1;
  return Math.min(CAMERA_MAX_SCALE, Math.max(CAMERA_MIN_SCALE, scale));
}

/**
 * Zoom around one point so that point stays under the pointer.
 * @param {{ scale?: number, x?: number, y?: number }} camera
 * @param {number} factor
 * @param {number} anchorX
 * @param {number} anchorY
 * @returns {{ scale: number, x: number, y: number }}
 */
export function zoomCamera(camera, factor, anchorX, anchorY) {
  const current = Number.isFinite(camera?.scale) && camera.scale > 0 ? camera.scale : 1;
  const safeFactor = Number.isFinite(factor) && factor > 0 ? factor : 1;
  const scale = clampCameraScale(current * safeFactor);
  const applied = scale / current;
  const x = Number.isFinite(camera?.x) ? camera.x : 0;
  const y = Number.isFinite(camera?.y) ? camera.y : 0;
  const ax = Number.isFinite(anchorX) ? anchorX : 0;
  const ay = Number.isFinite(anchorY) ? anchorY : 0;
  return {
    scale,
    x: ax - applied * (ax - x),
    y: ay - applied * (ay - y),
  };
}

/**
 * Slide the picture without changing its size.
 * @param {{ scale?: number, x?: number, y?: number }} camera
 * @param {number} dx
 * @param {number} dy
 * @returns {{ scale: number, x: number, y: number }}
 */
export function panCamera(camera, dx, dy) {
  return {
    scale: clampCameraScale(camera?.scale ?? 1),
    x: (Number.isFinite(camera?.x) ? camera.x : 0) + (Number.isFinite(dx) ? dx : 0),
    y: (Number.isFinite(camera?.y) ? camera.y : 0) + (Number.isFinite(dy) ? dy : 0),
  };
}

/**
 * SVG transform for the camera group. Translate is applied after scale.
 * @param {{ scale?: number, x?: number, y?: number }} camera
 * @returns {string}
 */
export function cameraTransform(camera) {
  const scale = clampCameraScale(camera?.scale ?? 1);
  const x = Number.isFinite(camera?.x) ? camera.x : 0;
  const y = Number.isFinite(camera?.y) ? camera.y : 0;
  return `translate(${x} ${y}) scale(${scale})`;
}

/**
 * A pointer move this long is a drag, so the note under it is not opened.
 * @param {number} distance
 * @param {number} [threshold]
 * @returns {boolean}
 */
export function dragExceeded(distance, threshold = 5) {
  return Number.isFinite(distance) && distance >= threshold;
}

/**
 * How much a two-finger pinch should multiply the current zoom.
 * @param {number} previousDistance
 * @param {number} nextDistance
 * @returns {number}
 */
export function pinchFactor(previousDistance, nextDistance) {
  if (!(previousDistance > 0) || !(nextDistance > 0)) return 1;
  return Math.min(2, Math.max(0.5, nextDistance / previousDistance));
}

/**
 * Node colors, in an order that stays easy to tell apart on the dark map.
 * A picture assigns these in project-name order, so the projects on screen
 * do not share a color until there are more projects than colors.
 */
export const PROJECT_COLORS = Object.freeze([
  '#5eb0ff', '#ffb020', '#3ddc97', '#c084fc', '#ff6b4a', '#ff7ad9', '#f5e663', '#2ec4b6',
]);

/** Notes with no project. This is not one of the project colors. */
export const UNASSIGNED_COLOR = '#8b9bb4';

/**
 * Line colors. The dash pattern still tells the type if color is hard to see.
 * Markdown, follows, summarizes, and causal are a step brighter than the
 * first palette so they stay readable on the dark map without turning white.
 */
export const EDGE_COLORS = Object.freeze({
  wikilink: '#d7e3f4',
  markdown: '#ffe08a',
  follows: '#c5ebff',
  summarizes: '#f0d0ff',
  causal_chain: '#c6f7d4',
  meaning: '#a1a1a1',
  domain: '#f5e663',
});

/**
 * Color for a project name. The name itself is never copied into the color.
 * @param {string} project
 * @returns {string}
 */
export function colorForProject(project) {
  return PROJECT_COLORS[nameHash(String(project || 'none')) % PROJECT_COLORS.length];
}

function nameHash(text) {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * One color per project in this picture. Names are sorted, then colors are
 * handed out in palette order, so five projects get five different colors.
 * The project name is never copied into the color.
 * @param {string[]} names
 * @returns {Map<string, string>}
 */
export function colorsForProjects(names) {
  const unique = [...new Set((names || []).map((name) => String(name || '').trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
  const map = new Map();
  unique.forEach((name, index) => {
    map.set(name, PROJECT_COLORS[index % PROJECT_COLORS.length]);
  });
  return map;
}

/**
 * First nonempty tag in lexical order. An empty list means the note is untagged.
 * @param {string[]|undefined} tags
 * @returns {string}
 */
export function firstTag(tags) {
  const names = [...new Set((tags || []).map((tag) => String(tag || '').trim()).filter(Boolean))];
  names.sort((a, b) => a.localeCompare(b));
  return names[0] || '';
}

/**
 * The same tag keeps the same color in every picture. An empty tag uses the unassigned color.
 * @param {string} tag
 * @returns {string}
 */
export function colorForTag(tag) {
  return tag ? colorForProject(tag) : UNASSIGNED_COLOR;
}

function markKind(node) {
  return node.kind || (node.unresolved ? 'unresolved' : node.preview ? 'domain' : node.path ? 'saved' : '');
}

function markColor(node, projects, mode) {
  if (mode === 'tag' && markKind(node) === 'saved') return colorForTag(firstTag(node.tags));
  if (/^#[0-9a-f]{6}$/i.test(String(node.color || ''))) return node.color;
  return projects.get(String(node.project || '').trim()) || UNASSIGNED_COLOR;
}

function colorKeyItems(nodes, projects, mode) {
  const items = new Map();
  for (const node of nodes) {
    const kind = markKind(node);
    let label;
    if (kind === 'saved') {
      label = mode === 'tag' ? firstTag(node.tags) : String(node.project || '').trim();
      if (mode === 'tag' && label) label = `#${label}`;
      if (!label) label = mode === 'tag' ? 'No tag' : 'No project';
    } else if (kind === 'domain' && node.project) {
      label = String(node.project);
    } else {
      continue;
    }
    const color = markColor(node, projects, mode);
    items.set(JSON.stringify([label, color]), { label, color });
  }
  return [...items.values()].sort((a, b) => a.label.localeCompare(b.label)).map(({ label, color }) => (
    `<li class="note-map-legend-item"><span class="note-map-swatch" style="--node-color:${color}"></span><span>${escapeHtml(label)}</span></li>`
  )).join('');
}

// Use each Okabe–Ito hue before its lighter variant. Black is omitted on
// the dark canvas. A vault keeps its assignments while filters change.
const GROUP_PALETTE = [
  '#0072b2', '#e69f00', '#009e73', '#cc79a7', '#f0e442', '#56b4e9', '#d55e00',
  '#66aacf', '#f0c566', '#66c5ab', '#e0afca', '#f6ef8e', '#9ad2f2', '#e69e66',
];

// Store only numeric name fingerprints in allocation order. Swatches are
// always supplied by GROUP_PALETTE, even if a browser preference is malformed.
function groupAssignments(storageKey) {
  const slots = new Map();
  if (storageKey) {
    try {
      const ids = JSON.parse(localStorage.getItem(storageKey));
      if (Array.isArray(ids)) {
        for (const id of ids) {
          if (Number.isInteger(id) && id >= 0 && id <= 0xffffffff && !slots.has(id)) slots.set(id, slots.size);
        }
      }
    } catch { /* Private browsing can disable storage. */ }
  }
  return { slots, storageKey };
}

function exploreGroups(nodes, mode, assignments = groupAssignments()) {
  const groups = new Map();
  const byNode = new Map();
  for (const node of nodes) {
    if (markKind(node) !== 'saved') continue;
    const value = mode === 'tag' ? firstTag(node.tags) : String(node.project || '').trim();
    let group = groups.get(value);
    if (!group) {
      const label = mode === 'tag' ? (value ? '#' + value : 'No tag') : (value || 'No project');
      group = { value, label, color: UNASSIGNED_COLOR, count: 0 };
      groups.set(value, group);
    }
    group.count++;
    byNode.set(node.key, group);
  }
  const { slots, storageKey } = assignments;
  const initialSize = slots.size;
  for (const name of [...groups.keys()].sort()) {
    if (!name) continue;
    const id = nameHash(name);
    if (!slots.has(id)) slots.set(id, slots.size);
    groups.get(name).color = GROUP_PALETTE[slots.get(id) % GROUP_PALETTE.length];
  }
  if (storageKey && slots.size !== initialSize) {
    try { localStorage.setItem(storageKey, JSON.stringify([...slots.keys()])); } catch { /* Keep the in-memory colors. */ }
  }
  return { groups, byNode };
}

function groupButtons(groups) {
  return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label)).map(group =>
    `<li><button type="button" data-note-group="${escapeHtml(group.value)}" aria-pressed="false">
      <span class="note-map-swatch" style="--node-color:${group.color}" aria-hidden="true"></span>
      ${escapeHtml(group.label)} <span class="note-map-group-count">${group.count}</span>
    </button></li>`
  ).join('');
}

/**
 * Recolor saved notes in place. This does not ask the server for another picture.
 * @param {ParentNode} container
 * @param {object} model
 * @param {'project'|'tag'} mode
 */
export function recolorNotes(container, model, mode) {
  if (!container) return;
  const nodes = model?.nodes || [];
  const byKey = new Map(nodes.map((node) => [node.key, node]));
  const projectColors = colorsForProjects(nodes.filter((node) => markKind(node) === 'saved').map((node) => node.project));
  container.querySelectorAll('.note-map-node').forEach((el) => {
    const node = byKey.get(el.dataset.key || '');
    if (node && markKind(node) === 'saved') el.style.setProperty('--node-color', markColor(node, projectColors, mode));
  });
  const key = container.querySelector('[data-color-key]');
  if (key) key.innerHTML = colorKeyItems(nodes, projectColors, mode);
}

/**
 * Saved-note actions for each relationship row, plus a row for a note that has no line.
 * Equal titles include the relative path. A non-note endpoint is not an action.
 * @param {object} model
 * @returns {{ rows: object[], isolated: object[], savedNotes: object[] }}
 */
export function readingRows(model) {
  const nodes = model?.nodes || [];
  const byKey = new Map(nodes.map((node) => [node.key, node]));
  const saved = nodes.filter((node) => node.kind === 'saved' && node.path);
  const counts = new Map();
  for (const node of saved) {
    const title = node.name || node.title || node.path;
    counts.set(title, (counts.get(title) || 0) + 1);
  }
  const labelFor = (node) => {
    const title = node.name || node.title || node.path;
    return counts.get(title) > 1 ? `${title} (${node.path})` : title;
  };
  const savedNode = (key) => {
    const node = byKey.get(key);
    return node && node.kind === 'saved' && node.path ? node : null;
  };
  const focus = model?.focus || null;
  const rows = (model?.edges || []).map((edge) => {
    const ends = [edge.from, edge.to].map(savedNode).filter(Boolean);
    let open = ends;
    if (ends.length === 2 && (edge.from === focus || edge.to === focus)) {
      open = ends.filter((node) => node.path !== focus);
    }
    return {
      from: edge.from,
      to: edge.to,
      type: edge.type,
      sentence: edge.sentence,
      arrow: edge.arrow !== false,
      open: open.map((node) => ({ path: node.path, label: labelFor(node) })),
    };
  });
  const incident = new Set();
  for (const edge of model?.edges || []) {
    incident.add(edge.from);
    incident.add(edge.to);
  }
  const isolated = saved
    .filter((node) => !incident.has(node.key) && !incident.has(node.path))
    .map((node) => ({ path: node.path, label: labelFor(node) }));
  return { rows, isolated, savedNotes: saved.map((node) => ({ key: node.key, label: labelFor(node) })) };
}

/** Empty Neighborhood export copy. Matches the closed reading fold. */
export const EMPTY_NEIGHBORHOOD_MERMAID = 'No lines in this picture.';

/** Bound on map proposals so approve stays create-only (lib/note-state-id.mjs). */
export const ABSENT_NOTE_STATE_ID = 'kn1_af63bd4c8601b7df';

/**
 * Strip Mermaid directives and clickable URL shapes from a label.
 * @param {string} text
 * @returns {string}
 */
function mermaidLiteral(text) {
  let out = String(text ?? '');
  out = out.replace(/%%[\s\S]*?%%/g, '');
  out = out.replace(/https?:\/\/\S+/gi, '');
  out = out.replace(/#/g, '#35;');
  out = out.replace(/&/g, '#amp;').replace(/"/g, '#quot;').replace(/</g, '#lt;').replace(/>/g, '#gt;');
  out = out.replace(/\r?\n/g, ' ').replace(/\s+/g, ' ').trim();
  return out || 'note';
}

/**
 * Stable Mermaid node id from a map key.
 * @param {string} key
 * @param {Map<string, string>} seen
 * @returns {string}
 */
function mermaidIdFor(key, seen) {
  if (seen.has(key)) return seen.get(key);
  let base = `n_${String(key).replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'node'}`;
  if (!/^[A-Za-z]/.test(base)) base = `n_${base}`;
  let id = base;
  let n = 2;
  const used = new Set(seen.values());
  while (used.has(id)) {
    id = `${base}_${n}`;
    n += 1;
  }
  seen.set(key, id);
  return id;
}

/**
 * Mermaid shape for one map mark. Labels stay literal text.
 * @param {object} node
 * @param {string} id
 * @param {string} label
 * @returns {string}
 */
function mermaidShape(node, id, label) {
  const kind = node?.kind || (node?.unresolved ? 'unresolved' : node?.preview ? 'domain' : node?.path ? 'saved' : '');
  const text = mermaidLiteral(label);
  if (kind === 'tag') return `${id}(("${text}"))`;
  if (kind === 'file' || kind === 'unresolved') return `${id}["${text}"]`;
  if (kind === 'memory') return `${id}{"${text}"}`;
  if (kind === 'domain') return `${id}{{"${text}"}}`;
  return `${id}("${text}")`;
}

/**
 * Local Mermaid flowchart from the ordered rows under the Neighborhood map.
 * No fetch, write, external renderer, or second layout.
 * @param {object} model
 * @returns {string}
 */
export function exportNeighborhoodMermaid(model) {
  const picture = model || {};
  if (picture.mode && picture.mode !== 'neighborhood') return EMPTY_NEIGHBORHOOD_MERMAID;
  const nodes = Array.isArray(picture.nodes) ? picture.nodes : [];
  if (!nodes.length) return EMPTY_NEIGHBORHOOD_MERMAID;
  const byKey = new Map(nodes.map((node) => [node.key, node]));
  const rows = readingRows(picture);
  const ids = new Map();
  const declared = new Set();
  const lines = ['flowchart TD'];

  function declare(key) {
    if (!key || declared.has(key)) return ids.get(key);
    const node = byKey.get(key);
    if (!node) return null;
    const id = mermaidIdFor(key, ids);
    const label = node.name || node.title || node.label || node.path || key;
    lines.push(`  ${mermaidShape(node, id, label)}`);
    declared.add(key);
    return id;
  }

  for (const row of rows.rows) {
    const fromId = declare(row.from);
    const toId = declare(row.to);
    if (!fromId || !toId) continue;
    const directed = row.arrow !== false;
    const sentence = mermaidLiteral(row.sentence || '');
    lines.push(directed
      ? `  ${fromId} -->|"${sentence}"| ${toId}`
      : `  ${fromId} ---|"${sentence}"| ${toId}`);
  }

  for (const action of rows.isolated) {
    declare(action.path);
  }
  for (const node of nodes) {
    if (node.kind === 'unresolved' || node.unresolved) declare(node.key);
  }

  if (lines.length === 1) return EMPTY_NEIGHBORHOOD_MERMAID;
  return `${lines.join('\n')}\n`;
}

/**
 * Drop a picture that finished after a newer request, or after the vault changed.
 * @returns {{ start: Function, accept: Function }}
 */
/**
 * Keep selected expansions when the picture leaves Neighborhood.
 * Neighborhood uses the server's accepted list. Another mode does not apply
 * expansion, and it does not discard the selection. A changed root or vault
 * clears that selection before this runs.
 * @param {object} model
 * @param {{ mode?: string, expand?: string[] }} request
 * @returns {object}
 */
export function replayExpansion(model, request) {
  if (!model || !request) return model;
  const mode = String(request.mode || model.mode || '');
  if (!mode || mode === 'neighborhood') return model;
  const items = Array.isArray(request.expand)
    ? request.expand.filter((item) => typeof item === 'string' && item)
    : [];
  if (!items.length) return model;
  if (Array.isArray(model.expanded) && model.expanded.length) return model;
  return { ...model, expanded: items.slice() };
}

export function createMapRequestGate() {
  let serial = 0;
  let vault = '';
  return {
    start(nextVault, request, patch) {
      const switched = Boolean(vault) && vault !== String(nextVault || '');
      vault = String(nextVault || '');
      serial += 1;
      const previous = request || {};
      const base = switched ? { hops: '1', mode: 'explore', motion: 'still' } : { ...previous };
      const merged = { ...base, ...(patch || {}) };
      const patchNames = patch && typeof patch === 'object' ? patch : {};
      const rootChanged = !switched
        && Object.prototype.hasOwnProperty.call(patchNames, 'focus')
        && String(patchNames.focus || '') !== String(previous.focus || '');
      if (switched || rootChanged) delete merged.expand;
      return { serial, vault, switched, request: merged };
    },
    accept(ticket) {
      return Boolean(ticket) && ticket.serial === serial && ticket.vault === vault;
    },
  };
}

/**
 * Starting view for the orbit: turned a little, so depth is visible.
 * @returns {{ yaw: number, pitch: number, distance: number, panX: number, panY: number, targetX: number, targetY: number, targetZ: number }}
 */
export function defaultOrbit() {
  return { yaw: 0.7, pitch: 0.42, distance: 1100, panX: 0, panY: 0, targetX: 0, targetY: 0, targetZ: 0 };
}

/**
 * Opening move for Explore: already close, turn, then pull back to the resting view.
 * Progress 0 is the close turn. Progress 1 is {@link defaultOrbit}. It does not loop.
 * @param {number} progress 0 through 1
 */
export function openingOrbit(progress) {
  const rest = defaultOrbit();
  const t = Math.max(0, Math.min(1, Number(progress) || 0));
  const turn = Math.min(1, t / 0.62);
  const pull = t <= 0.62 ? 0 : (t - 0.62) / 0.38;
  const turnEase = turn < 0.5 ? 2 * turn * turn : 1 - ((-2 * turn + 2) ** 2) / 2;
  const pullEase = pull * pull * (3 - 2 * pull);
  return orbitStep(rest, {
    yaw: (1 - turnEase) * -1.2,
    distanceFactor: 0.42 + pullEase * 0.58,
  });
}

/**
 * Turn, dolly, or slide an orbit camera. Pitch and distance stay in a safe range.
 * @param {object} camera
 * @param {{ yaw?: number, pitch?: number, distanceFactor?: number, panX?: number, panY?: number, targetX?: number, targetY?: number, targetZ?: number }} change
 */
export function orbitStep(camera, change = {}) {
  const base = camera || defaultOrbit();
  let pitch = (Number(base.pitch) || 0) + (Number(change.pitch) || 0);
  pitch = Math.max(-1.15, Math.min(1.15, pitch));
  let distance = Number(base.distance) || 1100;
  if (Number.isFinite(change.distanceFactor) && change.distanceFactor > 0) distance *= change.distanceFactor;
  distance = Math.max(220, Math.min(3200, distance));
  return {
    yaw: (Number(base.yaw) || 0) + (Number(change.yaw) || 0),
    pitch,
    distance,
    panX: (Number(base.panX) || 0) + (Number(change.panX) || 0),
    panY: (Number(base.panY) || 0) + (Number(change.panY) || 0),
    targetX: Number.isFinite(change.targetX) ? change.targetX : (Number(base.targetX) || 0),
    targetY: Number.isFinite(change.targetY) ? change.targetY : (Number(base.targetY) || 0),
    targetZ: Number.isFinite(change.targetZ) ? change.targetZ : (Number(base.targetZ) || 0),
  };
}

/**
 * Project one point with perspective. Nearer points come out larger.
 * @param {{ x?: number, y?: number, z?: number }} point
 * @param {object} camera
 * @param {{ cx: number, cy: number, focal: number }} frame
 */
export function projectOrbit(point, camera, frame) {
  const look = camera || defaultOrbit();
  const x0 = (Number(point?.x) || 0) - (Number(look.targetX) || 0);
  const y0 = (Number(point?.y) || 0) - (Number(look.targetY) || 0);
  const z0 = (Number(point?.z) || 0) - (Number(look.targetZ) || 0);
  const cosY = Math.cos(Number(look.yaw) || 0);
  const sinY = Math.sin(Number(look.yaw) || 0);
  const x1 = x0 * cosY + z0 * sinY;
  const z1 = -x0 * sinY + z0 * cosY;
  const cosP = Math.cos(Number(look.pitch) || 0);
  const sinP = Math.sin(Number(look.pitch) || 0);
  const y2 = y0 * cosP - z1 * sinP;
  const z2 = y0 * sinP + z1 * cosP;
  const depth = (Number(look.distance) || 1100) + z2;
  const scale = frame.focal / Math.max(depth, 80);
  return {
    x: frame.cx + x1 * scale + (Number(look.panX) || 0),
    y: frame.cy + y2 * scale + (Number(look.panY) || 0),
    scale,
    depth,
  };
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char]));
}

/**
 * Previous or Next for one chain. An empty choice is disabled. A fork lists
 * the saved notes in the order already chosen by the picture.
 * @param {'previous'|'next'} direction
 * @param {Array<{ path: string, label: string }>|undefined} choices
 * @returns {string}
 */
function walkDirectionMarkup(direction, choices) {
  const name = direction === 'previous' ? 'Previous' : 'Next';
  const steps = Array.isArray(choices) ? choices : [];
  if (!steps.length) return `<button type="button" disabled>${name}</button>`;
  if (steps.length === 1) {
    const choice = steps[0];
    return `<button type="button" data-open-path="${escapeHtml(choice.path)}" data-walk-step="1" aria-label="${escapeHtml(`${name} ${choice.label}`)}">${name}</button>`;
  }
  const buttons = steps.map((choice) => (
    `<button type="button" data-open-path="${escapeHtml(choice.path)}" data-walk-step="1" aria-label="${escapeHtml(`${name} ${choice.label}`)}">${escapeHtml(choice.label)}</button>`
  )).join('');
  return `<span class="note-map-walk-direction">${name}</span><span class="note-map-walk-choices" role="group" aria-label="${escapeHtml(name)}">${buttons}</span>`;
}

/**
 * Two labeled pairs on the open note: causal chain, then follows.
 * @param {object} picture
 * @param {boolean} openNotes
 * @returns {string}
 */
function walkMarkup(picture, openNotes) {
  if (!openNotes || !picture?.focus || !picture.walk) return '';
  const pair = (kind, legend) => {
    const side = picture.walk[kind] || {};
    return `<fieldset data-walk="${kind}"><legend>${legend}</legend><div data-direction="previous">${walkDirectionMarkup('previous', side.previous)}</div><div data-direction="next">${walkDirectionMarkup('next', side.next)}</div></fieldset>`;
  };
  return `<nav class="note-map-walk" aria-label="Walk from the open note">${pair('causal', 'Causal chain')}${pair('follows', 'Follows')}</nav>`;
}

/**
 * One keyboard-accessible expand action for each visible saved note.
 * @param {object} picture
 * @param {boolean} openNotes
 * @returns {string}
 */
function expandMarkup(picture, openNotes) {
  if (!openNotes || (picture?.mode && picture.mode !== 'neighborhood')) return '';
  const saved = (picture?.nodes || []).filter((node) => node.kind === 'saved' && node.path);
  if (!saved.length) return '';
  const counts = new Map();
  for (const node of saved) {
    const title = node.name || node.title || node.path;
    counts.set(title, (counts.get(title) || 0) + 1);
  }
  const buttons = saved.map((node) => {
    const title = node.name || node.title || node.path;
    const label = counts.get(title) > 1 ? `${title} (${node.path})` : title;
    return `<button type="button" data-expand-path="${escapeHtml(node.path)}" aria-label="${escapeHtml(`Expand this circle: ${label}`)}">Expand this circle</button>`;
  }).join('');
  return `<nav class="note-map-expand" aria-label="Expand a circle">${buttons}</nav>`;
}

/**
 * Distinct “Propose a note” actions for unresolved marks. Selection alone never opens this.
 * @param {object} picture
 * @param {boolean} proposeNotes
 * @returns {string}
 */
function proposeMarkup(picture, proposeNotes) {
  if (!proposeNotes || (picture?.mode && picture.mode !== 'neighborhood')) return '';
  const marks = (picture?.nodes || []).filter((node) => (
    (node.kind === 'unresolved' || node.unresolved)
    && typeof node.proposePath === 'string'
    && node.proposePath
  ));
  if (!marks.length) return '';
  const buttons = marks.map((node) => {
    const target = node.target || node.label || String(node.key || '').split(':').pop() || 'note';
    const shown = node.label || target;
    const from = node.from || picture.focus || '';
    const type = node.linkType || 'wikilink';
    return `<button type="button" data-propose-key="${escapeHtml(node.key)}" data-propose-from="${escapeHtml(from)}" data-propose-type="${escapeHtml(type)}" data-propose-target="${escapeHtml(target)}" data-propose-path="${escapeHtml(node.proposePath)}" aria-label="${escapeHtml(`Propose a note: ${shown}`)}">Propose a note</button>`;
  }).join('');
  return `<nav class="note-map-propose" aria-label="Propose a note">${buttons}</nav>`;
}

/**
 * Local Mermaid export control for the active Neighborhood.
 * @param {object} picture
 * @param {boolean} openNotes
 * @returns {string}
 */
function mermaidExportMarkup(picture, openNotes) {
  if (!openNotes || (picture?.mode && picture.mode !== 'neighborhood')) return '';
  return `<nav class="note-map-mermaid" aria-label="Export Mermaid"><button type="button" data-export-mermaid="1">Export Mermaid</button><pre class="note-map-mermaid-out" hidden></pre></nav>`;
}

/**
 * @param {object[]} nodes
 * @returns {string}
 */
function viewBox(nodes) {
  if (!nodes.length) return '-40 -40 80 80';
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const node of nodes) {
    const halfLabel = Math.ceil((String(node.label || '').length * 6.6) / 2) + 8;
    const padX = Math.max((node.r || 12) + 28, halfLabel);
    const padY = (node.r || 12) + 28;
    minX = Math.min(minX, node.x - padX);
    maxX = Math.max(maxX, node.x + padX);
    minY = Math.min(minY, node.y - padY);
    maxY = Math.max(maxY, node.y + padY);
  }
  const span = Math.max(maxX - minX, maxY - minY, 80);
  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  return `${cx - span / 2} ${cy - span / 2} ${span} ${span}`;
}

/**
 * A sentence list that stays closed when it is long enough to push the map away.
 * Eight sentences or fewer start open, so a single note still reads immediately.
 * @param {string} title
 * @param {string} items already escaped `<li>` markup
 * @param {string} listClass
 * @param {string} empty
 * @param {string} [controls] markup displayed above the list
 * @returns {string}
 */
function readingFold(title, items, listClass, empty, controls = '') {
  const count = items ? items.split('</li>').length - 1 : 0;
  const open = count > 0 && count <= 8 ? ' open' : '';
  const list = count ? `<ol class="${listClass}">${items}</ol>` : '';
  const message = !count || controls ? `<p${count ? ' hidden' : ''}>${escapeHtml(empty)}</p>` : '';
  return `<details class="note-map-fold"${open}><summary>${escapeHtml(title)}${controls ? '<span data-connection-for></span>' : ''} <span class="note-map-fold-count">${count}</span></summary>${controls}${list}${message}</details>`;
}

/**
 * Whether two unordered endpoint pairs name the same two keys.
 * @param {string} a1
 * @param {string} b1
 * @param {string} a2
 * @param {string} b2
 * @returns {boolean}
 */
function samePair(a1, b1, a2, b2) {
  return Boolean(a1 && b1 && a2 && b2) && ((a1 === a2 && b1 === b2) || (a1 === b2 && b1 === a2));
}

/**
 * Group drawn edges between distinct saved notes into one target per endpoint pair,
 * regardless of direction, preserving first-seen order and each row's own facts.
 * @param {object[]} edges
 * @param {Array<{ key: string, label: string }>} savedNotes
 * @returns {Array<{ key: string, from: string, to: string, label: string, count: number, x1: number, y1: number, x2: number, y2: number }>}
 */
function connectionSegments(edges, savedNotes) {
  const labels = new Map((savedNotes || []).map((note) => [note.key, note.label]));
  const groups = new Map();
  for (const edge of edges || []) {
    const from = String(edge?.from || '');
    const to = String(edge?.to || '');
    if (!from || !to || from === to) continue;
    const fromLabel = labels.get(from);
    const toLabel = labels.get(to);
    if (!fromLabel || !toLabel) continue;
    const pair = from < to ? [from, to] : [to, from];
    const key = `pair:${JSON.stringify(pair)}`;
    const existing = groups.get(key);
    if (existing) {
      existing.count += 1;
    } else {
      groups.set(key, {
        key,
        from,
        to,
        label: `${fromLabel}–${toLabel}`,
        count: 1,
        x1: edge.x1,
        y1: edge.y1,
        x2: edge.x2,
        y2: edge.y2,
      });
    }
  }
  return [...groups.values()];
}

/**
 * @param {object} model
 * @param {{ reducedMotion?: boolean }} [options]
 * @returns {string}
 */
export function noteMapHtml(model, options = {}) {
  const picture = model || {};
  const nodes = picture.nodes || [];
  const edges = picture.edges || [];
  const openNotes = options.openNotes === true;
  const proposeNotes = options.proposeNotes === true;
  const rows = readingRows(picture);
  const moving = picture.motion === 'recenter' && options.reducedMotion !== true;
  const idSuffix = Math.random().toString(36).slice(2, 8);
  const marker = `note-map-arrow-${idSuffix}`;
  const lines = edges.map((edge) => {
    const dash = edge.dash ? ` stroke-dasharray="${escapeHtml(edge.dash)}"` : '';
    const edgeColor = EDGE_COLORS[edge.type] || EDGE_COLORS.wikilink;
    const markerEnd = edge.arrow ? ` marker-end="url(#${marker})"` : '';
    const meaning = edge.meaning
      ? `<text class="note-map-meaning" x="${(edge.x1 + edge.x2) / 2}" y="${(edge.y1 + edge.y2) / 2 - 6}">meaning</text>`
      : '';
    return `<line class="note-map-line" data-from="${escapeHtml(edge.from)}" data-to="${escapeHtml(edge.to)}" data-type="${escapeHtml(edge.type)}" data-sentence="${escapeHtml(edge.sentence)}" style="--edge-color:${edgeColor}" x1="${edge.x1}" y1="${edge.y1}" x2="${edge.x2}" y2="${edge.y2}"${dash}${markerEnd}></line>${meaning}`;
  }).join('');
  const rings = [...new Set(nodes.filter((node) => node.distance).map((node) => node.distance))].sort((a, b) => a - b);
  const ringMarkup = rings.map((distance) => (
    `<circle class="note-map-ring" cx="0" cy="0" r="${150 * distance}"></circle>`
    + `<text class="note-map-ring-label" x="8" y="${-150 * distance + 14}">${distance} ${distance === 1 ? 'step' : 'steps'}</text>`
  )).join('');
  const projectColors = colorsForProjects(nodes.filter((node) => markKind(node) === 'saved').map((node) => node.project));
  const grouped = openNotes && picture.mode === 'explore'
    ? options.groups || exploreGroups(nodes, 'project') : null;
  const shapes = nodes.map((node, index) => {
    const kind = markKind(node);
    const openable = kind === 'saved' && node.path;
    const selected = openable && node.path === picture.focus;
    const classes = [
      'note-map-node',
      selected ? 'note-map-focus' : '',
      node.quiet ? 'note-map-quiet' : '',
      node.pointed ? 'note-map-pointed' : '',
      node.unresolved ? 'note-map-unresolved' : '',
      kind === 'tag' ? 'note-map-tag' : '',
      kind === 'file' ? 'note-map-file' : '',
      kind === 'memory' ? 'note-map-memory' : '',
    ].filter(Boolean).join(' ');
    const name = escapeHtml(node.label);
    const nodeColor = grouped?.byNode.get(node.key)?.color || markColor(node, projectColors, 'project');
    const world = ` data-x="${Number(node.x) || 0}" data-y="${Number(node.y) || 0}" data-z="${Number(node.z) || 0}" data-r="${Number(node.r) || 12}" data-kind="${escapeHtml(kind)}" style="--node-color:${nodeColor}"`;
    const pathAttr = openable ? ` data-path="${escapeHtml(node.path)}"` : '';
    const role = openable ? 'button' : 'img';
    let shape;
    if (kind === 'file' || kind === 'unresolved') {
      shape = `<rect class="${classes}" role="${role}" aria-label="${name}" data-key="${escapeHtml(node.key)}" data-index="${index}"${pathAttr}${world} x="${node.x - node.r}" y="${node.y - node.r}" width="${node.r * 2}" height="${node.r * 2}"></rect>`;
    } else if (kind === 'memory') {
      const x = Number(node.x) || 0;
      const y = Number(node.y) || 0;
      const radius = Number(node.r) || 9;
      const points = `${x},${y - radius} ${x + radius},${y} ${x},${y + radius} ${x - radius},${y}`;
      shape = `<polygon class="${classes}" role="${role}" aria-label="${name}" data-key="${escapeHtml(node.key)}" data-index="${index}"${world} points="${points}"></polygon>`;
    } else {
      shape = `<circle class="${classes}${node.preview ? ' note-map-preview' : ''}" role="${role}" aria-label="${name}" data-key="${escapeHtml(node.key)}"${pathAttr} data-index="${index}"${world} cx="${node.x}" cy="${node.y}" r="${node.r}"></circle>`;
    }
    const label = node.labelVisible || selected
      ? `<text class="note-map-label${node.depth > 1 ? ' note-map-label-far' : ''}" data-label-for="${escapeHtml(node.key)}" data-keep="1" x="${node.x}" y="${node.y + node.r + 14}">${escapeHtml(node.label)}</text>`
      : `<text class="note-map-label note-map-label-far" data-label-for="${escapeHtml(node.key)}" hidden x="${node.x}" y="${node.y + node.r + 14}">${escapeHtml(node.label)}</text>`;
    return shape + label;
  }).join('');
  const legend = (picture.legend || []).map((item) => {
    const dash = item.dash ? ` stroke-dasharray="${escapeHtml(item.dash)}"` : '';
    const edgeColor = EDGE_COLORS[item.type] || '#d7e3f4';
    const sample = item.type === 'unresolved'
      ? `<rect class="note-map-legend-unresolved" x="1" y="2" width="10" height="10"></rect>`
      : `<line style="--edge-color:${edgeColor}" x1="0" y1="7" x2="36" y2="7"${dash}${item.arrow ? ` marker-end="url(#${marker})"` : ''}></line>`;
    return `<li class="note-map-legend-item"><svg class="note-map-legend-sample" viewBox="0 0 36 14" aria-hidden="true">${sample}</svg><span>${escapeHtml(item.label)}</span><span class="note-map-legend-sample-name">${escapeHtml(item.sample || '')}</span></li>`;
  }).join('');
  const openButton = (action, describedBy = '') => (
    openNotes
      ? `<button type="button" class="btn-secondary" data-open-path="${escapeHtml(action.path)}"${describedBy ? ` aria-describedby="${escapeHtml(describedBy)}"` : ''}>Open ${escapeHtml(action.label)}</button>`
      : ''
  );
  const connectionItems = rows.rows.length
    ? rows.rows.map((row, rowIndex) => {
      const sentenceId = `note-map-sentence-${idSuffix}-${rowIndex}`;
      return `<li${openNotes && row.open.length ? '' : ' tabindex="0"'} data-from="${escapeHtml(row.from)}" data-to="${escapeHtml(row.to)}" data-type="${escapeHtml(row.type)}"><span id="${sentenceId}">${escapeHtml(row.sentence || '')}</span>${row.open.map((action) => openButton(action, sentenceId)).join('')}</li>`;
    }).join('')
    : (picture.list || []).map((sentence) => `<li><span>${escapeHtml(sentence)}</span></li>`).join('');
  const isolatedActions = openNotes && rows.isolated.length
    ? `<nav class="note-map-open" aria-label="Open a note">${rows.isolated.map((action) => openButton(action)).join('')}</nav>`
    : '';
  const expandedInputs = (picture.expanded || []).map((file) => (
    `<input type="hidden" data-expanded-path="${escapeHtml(file)}" value="${escapeHtml(file)}">`
  )).join('');
  const impactItems = (picture.impact || []).map((item) => `<li data-distance="${item.distance}">${escapeHtml(item.sentence)}</li>`).join('');
  const hubItems = (picture.hubSentences || []).map((sentence) => `<li>${escapeHtml(sentence)}</li>`).join('');
  const direct = (picture.direct || []).map((sentence) => `<p>${escapeHtml(sentence)}</p>`).join('');
  const filterValue = picture.filters?.linkType
    ? `link:${picture.filters.linkType}`
    : picture.filters?.hubsOnly
      ? 'hubs'
      : picture.filters?.unlinkedOnly
        ? 'unlinked'
        : '';
  const filterOption = (value, label) => `<option value="${value}"${filterValue === value ? ' selected' : ''}>${label}</option>`;
  const choices = picture.choices || [];
  const focusOptions = ['<option value="">Choose a note</option>'].concat(choices.map((choice) => (
    `<option value="${escapeHtml(choice.path)}"${choice.path === picture.focus ? ' selected' : ''}>${escapeHtml(choice.title)}</option>`
  ))).join('');
  const chosenPath = picture.pathTo || '';
  const pathOptions = ['<option value="">Second note</option>'].concat(choices.filter((choice) => choice.path !== picture.focus).map((choice) => (
    `<option value="${escapeHtml(choice.path)}"${choice.path === chosenPath ? ' selected' : ''}>${escapeHtml(choice.title)}</option>`
  ))).join('');
  const focusTitle = (choices.find((choice) => choice.path === picture.focus) || {}).title || picture.focus || 'this note';
  const primaryOpen = openNotes && picture.focus
    ? `<p class="note-map-open-primary"><button type="button" class="btn-primary" data-open-path="${escapeHtml(picture.focus)}">Open ${escapeHtml(focusTitle)}</button></p>`
    : '';
  const changes = picture.changes?.list?.length
    ? `<section class="note-map-changes"><h3>What changed between the two snapshots</h3><ul>${picture.changes.list.map((sentence) => `<li>${escapeHtml(sentence)}</li>`).join('')}</ul></section>`
    : '';
  const orbiting = picture.mode === 'explore';
  const connectionsFirst = orbiting && openNotes;
  const segments = connectionsFirst ? connectionSegments(edges, rows.savedNotes) : [];
  const segmentMarkup = segments.map((seg, idx) => {
    const ariaLabel = `${seg.label}, ${seg.count} ${seg.count === 1 ? 'relationship' : 'relationships'}`;
    return `<line class="note-map-segment" role="button" tabindex="${idx === 0 ? '0' : '-1'}" aria-label="${escapeHtml(ariaLabel)}" data-from="${escapeHtml(seg.from)}" data-to="${escapeHtml(seg.to)}" data-segment-label="${escapeHtml(seg.label)}" data-count="${seg.count}" x1="${seg.x1}" y1="${seg.y1}" x2="${seg.x2}" y2="${seg.y2}"></line>`;
  }).join('');
  const connectionScope = connectionsFirst && rows.savedNotes.length
    ? `<label class="note-map-connection-scope">Show connections for
        <select data-connection-note><option value="">All connections</option>${rows.savedNotes
          .sort((a, b) => a.label.localeCompare(b.label))
          .map((note) => `<option value="${escapeHtml(note.key)}">${escapeHtml(note.label)}</option>`).join('')}</select>
      </label>`
    : '';
  const connections = readingFold('Connections', connectionItems, 'note-map-list', 'No lines in this picture.', connectionScope);
  const colorKey = orbiting
    ? `<ul class="note-map-legend" data-color-key aria-label="Circle colors">${grouped ? groupButtons(grouped.groups) : colorKeyItems(nodes, projectColors, 'project')}</ul>`
    : '';
  const ground = orbiting
    ? [-2, -1, 0, 1, 2].flatMap((step) => {
      const at = step * 120;
      return [
        `<line class="note-map-ground" data-ax="-280" data-ay="180" data-az="${at}" data-bx="280" data-by="180" data-bz="${at}"></line>`,
        `<line class="note-map-ground" data-ax="${at}" data-ay="180" data-az="-280" data-bx="${at}" data-by="180" data-bz="280"></line>`,
      ];
    }).join('')
    : '';
  const symbolLegend = `<ul class="note-map-legend"><li class="note-map-legend-item note-map-size-legend"><svg class="note-map-legend-sample note-map-size-sample" viewBox="0 0 36 14" aria-hidden="true"><circle cx="8" cy="7" r="2.5"></circle><circle cx="26" cy="7" r="5.5"></circle></svg><span>${escapeHtml(picture.sizeLegend || 'Bigger means more notes point here.')}</span></li>${legend}</ul>`;
  const colorControl = `<label>${grouped ? 'Group notes by' : 'Color by'} <select data-control="color">
        <option value="project" selected>Project</option>
        <option value="tag">Tag</option>
      </select></label>`;
  const hint = orbiting ? 'Drag to turn. Scroll to zoom. Shift-drag to slide.' : 'Drag to move. Scroll to zoom.';
  const box = orbiting ? '0 0 1000 640' : viewBox(nodes);
  return `<div class="note-map${picture.wide ? ' note-map-wide' : ''}${moving ? ' is-recentering' : ''}" data-mode="${escapeHtml(picture.mode || 'neighborhood')}" data-vault="${escapeHtml(picture.vaultId || '')}">
    ${expandedInputs}
    <div class="note-map-controls">
      <label>View <select data-control="mode">
        <option value="neighborhood"${picture.mode === 'neighborhood' ? ' selected' : ''}>Neighborhood</option>
        <option value="explore"${picture.mode === 'explore' ? ' selected' : ''}>Explore</option>
        <option value="atlas"${picture.mode === 'atlas' ? ' selected' : ''}>Project atlas</option>
        <option value="thread"${picture.mode === 'thread' ? ' selected' : ''}>Causal thread</option>
        <option value="path"${picture.mode === 'path' ? ' selected' : ''}>Path</option>
      </select></label>
      <label>Note <select data-control="focus">${focusOptions}</select></label>
      <label class="note-map-path-field">To <select data-control="pathTo">${pathOptions}</select></label>
      <div class="note-map-hops" role="group" aria-label="How many hops">
        <button type="button" data-hops="1"${picture.hops === 2 ? '' : ' aria-pressed="true"'}>One hop</button>
        <button type="button" data-hops="2"${picture.hops === 2 ? ' aria-pressed="true"' : ''}>Two hops</button>
      </div>
      ${openNotes ? '<details class="note-map-filters"><summary>Filters</summary><div class="note-map-filter-fields">' : ''}
      <label class="note-map-atlas-field">Project <input data-control="project" type="text" value="${escapeHtml(picture.project || '')}"></label>
      <label class="note-map-atlas-field">Folder <input data-control="folder" type="text" value="${escapeHtml(picture.folder || '')}"></label>
      <label>Filter <select data-control="filter">
        ${filterOption('', 'All connections')}
        ${filterOption('link:wikilink', 'Wiki links only')}
        ${filterOption('link:markdown', 'Markdown links only')}
        ${filterOption('link:follows', 'Follows only')}
        ${filterOption('link:summarizes', 'Summarizes only')}
        ${filterOption('link:causal_chain', 'Causal chain only')}
        ${filterOption('hubs', 'Hubs only')}
        ${filterOption('unlinked', 'Notes nothing links to')}
      </select></label>
      <label>Tag <input data-control="tag" type="text" value="${escapeHtml(picture.filters?.tag || '')}"></label>
      <label><input data-control="showTags" type="checkbox"${picture.filters?.showTags ? ' checked' : ''}> Show tags</label>
      <label><input data-control="showFiles" type="checkbox"${picture.filters?.showFiles ? ' checked' : ''}> Show files</label>
      ${openNotes ? '</div></details>' : ''}
      ${openNotes && orbiting ? '' : colorControl}
      <div class="note-map-zoom" role="group" aria-label="Zoom and position">
        <button type="button" data-zoom="in">Zoom in</button>
        <button type="button" data-zoom="out">Zoom out</button>
        <button type="button" data-zoom="fit">Fit</button>
      </div>
    </div>
    ${openNotes && orbiting ? `<section class="note-map-key" aria-labelledby="map-groups-${idSuffix}"><div class="note-map-key-heading"><strong id="map-groups-${idSuffix}" data-group-heading>Projects on this map</strong>${colorControl}</div>${colorKey}<button type="button" data-clear-group hidden>Show all</button><span class="sr-only" role="status" data-group-status></span></section>` : ''}
    <div class="note-map-body">
    <div class="note-map-copy">
    ${primaryOpen}
    <section class="note-map-panel" aria-live="polite">
      ${picture.notice ? `<p class="note-map-notice">${escapeHtml(picture.notice)}</p>` : ''}
      ${picture.matched ? `<p class="note-map-matched">${escapeHtml(picture.matched)}</p>` : ''}
      ${connectionsFirst ? connections : ''}
      ${picture.reliance ? `<p class="note-map-reliance">${escapeHtml(picture.reliance)}</p>` : ''}
      <p class="note-map-hover"></p>
      ${direct}
      ${hubItems ? `<ul class="note-map-hubs">${hubItems}</ul>` : ''}
    </section>
    <section class="note-map-read">
      ${walkMarkup(picture, openNotes)}
      ${expandMarkup(picture, openNotes)}
      ${proposeMarkup(picture, proposeNotes)}
      ${mermaidExportMarkup(picture, openNotes)}
      ${isolatedActions}
      ${connectionsFirst ? '' : connections}
      ${impactItems ? readingFold('Notes that depend on this', impactItems, 'note-map-impact', '') : ''}
    </section>
    </div>
    <div class="note-map-stage" tabindex="0" role="application" aria-label="Note map. ${hint}">
      <svg viewBox="${box}" preserveAspectRatio="xMidYMid meet" role="${segments.length ? 'group' : 'img'}" aria-label="${escapeHtml(picture.notice || 'Notes and the connections between them')}">
        <defs>
          <marker id="${marker}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z"></path>
          </marker>
        </defs>
        <g class="note-map-camera">
          ${ground}
          ${ringMarkup}
          ${lines}
          ${segmentMarkup}
          ${shapes}
        </g>
      </svg>
      ${grouped ? '<output class="note-map-group-detail" aria-live="polite"></output>' : ''}
      <p class="note-map-move-hint">${hint}</p>
    </div>
    </div>
    ${openNotes ? '' : colorKey}
    ${openNotes ? `<details class="note-map-guide"><summary>Lines and circle sizes</summary>${symbolLegend}</details>` : symbolLegend}
    ${changes}
  </div>`;
}

/**
 * Take over a map container. The picture that was already there stops drawing
 * before the new one is inserted, so a toggle cannot drag the new notes into
 * the picture that just left the page.
 * @param {object} container
 * @returns {{ alive: () => boolean, track: (id: number) => void }}
 */
export function claimPicture(container) {
  if (container && typeof container._noteMapDispose === 'function') container._noteMapDispose();
  let alive = true;
  let frame = 0;
  const release = () => {
    alive = false;
    if (frame && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame);
    frame = 0;
  };
  if (container) container._noteMapDispose = release;
  return {
    alive: () => alive,
    track: (id) => { frame = Number(id) || 0; },
  };
}

/**
 * @param {HTMLElement} container
 * @param {object} model
 * @param {{ onChange?: Function, reducedMotion?: boolean }} [handlers]
 */
export function renderNoteMap(container, model, handlers = {}) {
  if (!container) return;
  const replacing = typeof container._noteMapDispose === 'function';
  const previous = container.querySelector('.note-map');
  const sameVault = previous && previous.dataset.vault === String(model.vaultId || '');
  const keepFiltersOpen = sameVault && container.querySelector('.note-map-filters')?.open;
  const keepTagColors = sameVault && container.querySelector('[data-control="color"]')?.value === 'tag';
  const priorGroup = sameVault ? container.querySelector('[data-note-group][aria-pressed="true"]')?.dataset.noteGroup : null;
  const interactive = typeof handlers.onOpen === 'function' && model.mode === 'explore';
  const scope = handlers.groupPreferenceScope;
  const cache = container._noteGroupColors;
  if (interactive && (!cache || cache.vault !== model.vaultId || cache.scope !== scope)) {
    const prefix = scope ? 'knowtation.map.colors.v1.' + nameHash(JSON.stringify([scope, model.vaultId])) : '';
    container._noteGroupColors = {
      scope, vault: model.vaultId, project: groupAssignments(prefix && prefix + '.project'), tag: groupAssignments(prefix && prefix + '.tag'),
    };
  }
  const initialGroups = interactive ? exploreGroups(model.nodes || [], 'project', container._noteGroupColors.project) : null;
  const picture = claimPicture(container);
  const reduced = handlers.reducedMotion === true || (
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  );
  container.innerHTML = noteMapHtml(model, {
    groups: initialGroups,
    reducedMotion: reduced,
    openNotes: typeof handlers.onOpen === 'function',
    proposeNotes: typeof handlers.onPropose === 'function',
  });
  const root = container.querySelector('.note-map');
  const stage = container.querySelector('.note-map-stage');
  if (!root || !stage) return;
  if (keepFiltersOpen && root.querySelector('.note-map-filters')) root.querySelector('.note-map-filters').open = true;
  const order = [...container.querySelectorAll('.note-map-node')];
  let index = Math.max(0, order.findIndex((node) => node.dataset.path === model.focus));

  let pinned = model.focus || null;

  const labels = new Map([...container.querySelectorAll('[data-label-for]')].map((label) => [label.dataset.labelFor, label]));

  const groupLegend = root.querySelector('.note-map-key');
  const groupDetail = root.querySelector('.note-map-group-detail');
  const modelByKey = new Map((groupLegend ? model.nodes || [] : []).map(node => [node.key, node]));
  let grouping;
  let groupMode;
  let selectedGroup = null;

  function describeGroup(key) {
    if (!groupDetail) return;
    const group = grouping?.byNode.get(key);
    const label = modelByKey.get(key)?.label;
    const text = group ? `${label} · ${groupMode === 'tag' ? 'Tag' : 'Project'}: ${group.label}` : '';
    if (groupDetail.textContent !== text) groupDetail.textContent = text;
  }

  function selectGroup(value) {
    selectedGroup = grouping.groups.get(value) || null;
    groupLegend.querySelectorAll('[data-note-group]').forEach(button => {
      button.setAttribute('aria-pressed', String(button.dataset.noteGroup === selectedGroup?.value));
    });
    for (const node of order) {
      const matches = Boolean(selectedGroup && grouping.byNode.get(node.dataset.key) === selectedGroup);
      const dimmed = Boolean(selectedGroup && !matches);
      node.classList.toggle('group-match', matches);
      node.classList.toggle('group-muted', dimmed);
      labels.get(node.dataset.key)?.classList.toggle('group-muted', dimmed);
    }
    groupLegend.querySelector('[data-clear-group]').hidden = !selectedGroup;
    groupLegend.querySelector('[data-group-status]').textContent = selectedGroup
      ? `${selectedGroup.label}, ${selectedGroup.count} ${selectedGroup.count === 1 ? 'note' : 'notes'} highlighted`
      : 'Showing all groups';
  }

  function setGrouping(mode, value) {
    groupMode = mode;
    grouping = mode === 'project' ? initialGroups : exploreGroups(model.nodes || [], mode, container._noteGroupColors.tag);
    const heading = mode === 'tag' ? 'Tags on this map' : 'Projects on this map';
    groupLegend.querySelector('[data-group-heading]').textContent = heading;
    const key = groupLegend.querySelector('[data-color-key]');
    key.setAttribute('aria-label', heading);
    key.innerHTML = groupButtons(grouping.groups);
    for (const node of order) {
      const group = grouping.byNode.get(node.dataset.key);
      if (!group) continue;
      node.style.setProperty('--node-color', group.color);
      node.setAttribute('aria-label', `${modelByKey.get(node.dataset.key).label}, ${mode === 'tag' ? 'tag' : 'project'}: ${group.label}`);
    }
    selectGroup(value);
    describeGroup(null);
  }

  if (groupLegend) {
    groupLegend.addEventListener('click', event => {
      const button = event.target.closest('[data-note-group], [data-clear-group]');
      if (!button) return;
      const value = button.dataset.noteGroup;
      if (button.hasAttribute('data-clear-group')) {
        groupLegend.querySelector('[aria-pressed="true"]')?.focus();
      }
      selectGroup(selectedGroup?.value === value ? null : value);
    });
    stage.addEventListener('focus', () => describeGroup(order[index]?.dataset.key));
    stage.addEventListener('blur', () => describeGroup(null));
  }

  function mark() {
    order.forEach((node, i) => {
      const selected = i === index;
      node.classList.toggle('is-selected', selected);
      const label = labels.get(node.dataset.key);
      if (!label) return;
      label.toggleAttribute('hidden', !(label.dataset.keep === '1' || selected || node.dataset.key === pinned));
    });
  }
  mark();

  const lines = [...container.querySelectorAll('.note-map-line')];
  function paintHover(key, row = null, segment = null) {
    describeGroup(key);
    const endpoints = new Set();
    const sentences = [];
    const active = Boolean(row || segment || key);
    for (const line of lines) {
      const { from, to, type, sentence } = line.dataset;
      const on = row
        ? from === row.dataset.from && to === row.dataset.to && type === row.dataset.type
        : segment
          ? samePair(from, to, segment.dataset.from, segment.dataset.to)
          : Boolean(key) && (from === key || to === key);
      line.classList.toggle('is-dim', active && !on);
      line.classList.toggle('is-hot', on);
      if (on) {
        endpoints.add(from);
        endpoints.add(to);
        sentences.push(sentence);
      }
    }
    order.forEach((node) => {
      const selected = node.dataset.key === key;
      const incident = endpoints.has(node.dataset.key);
      const dim = active && !selected && !incident;
      node.classList.toggle('is-dim', dim);
      node.classList.toggle('is-hot', selected || Boolean((row || segment) && incident));
      const label = labels.get(node.dataset.key);
      if (!label) return;
      label.classList.toggle('is-dim', dim);
      const visible = label.dataset.keep === '1' || selected || ((row || segment) && incident) || node.classList.contains('is-selected');
      label.toggleAttribute('hidden', !visible);
    });
    // The row already contains the sentence. Changing the panel above it would move the pointer target.
    const hover = container.querySelector('.note-map-hover');
    if (hover && !row && !segment) hover.textContent = sentences.slice(0, 3).join(' ');
  }

  let hoveredRow = null;
  let focusedRow = null;
  let focusedSegment = null;
  function restoreHighlight() {
    const row = hoveredRow || focusedRow;
    paintHover(row || focusedSegment ? null : pinned, row, row ? null : focusedSegment);
  }
  for (const row of container.querySelectorAll('.note-map-list li[data-from]')) {
    row.addEventListener('pointerenter', () => { hoveredRow = row; restoreHighlight(); });
    row.addEventListener('pointerleave', () => { hoveredRow = null; restoreHighlight(); });
    row.addEventListener('focusin', () => { focusedRow = row; paintHover(null, row); });
    row.addEventListener('focusout', (event) => {
      if (row.contains(event.relatedTarget)) return;
      focusedRow = null;
      restoreHighlight();
    });
  }

  const svg = stage.querySelector('svg');
  const cameraGroup = stage.querySelector('.note-map-camera');
  let camera = { scale: 1, x: 0, y: 0 };
  let orbit = defaultOrbit();
  const orbiting = root.dataset.mode === 'explore';
  const orbitFrame = { cx: 500, cy: 320, focal: 720 };

  function drawOrbit() {
    if (!picture.alive() || !orbiting || !cameraGroup || !container.contains(cameraGroup)) return;
    container.querySelectorAll('.note-map-ground').forEach((line) => {
      const start = projectOrbit({
        x: Number(line.dataset.ax), y: Number(line.dataset.ay), z: Number(line.dataset.az),
      }, orbit, orbitFrame);
      const end = projectOrbit({
        x: Number(line.dataset.bx), y: Number(line.dataset.by), z: Number(line.dataset.bz),
      }, orbit, orbitFrame);
      line.setAttribute('x1', start.x);
      line.setAttribute('y1', start.y);
      line.setAttribute('x2', end.x);
      line.setAttribute('y2', end.y);
    });
    const drawn = [...container.querySelectorAll('.note-map-node')].map((node) => ({
      node,
      projected: projectOrbit({
        x: Number(node.dataset.x), y: Number(node.dataset.y), z: Number(node.dataset.z),
      }, orbit, orbitFrame),
      radius: Number(node.dataset.r) || 12,
    }));
    drawn.sort((a, b) => b.projected.depth - a.projected.depth);
    for (const item of drawn) {
      const radius = Math.max(4, item.radius * item.projected.scale * 1.2);
      const tag = item.node.tagName.toLowerCase();
      item.node.dataset.px = String(item.projected.x);
      item.node.dataset.py = String(item.projected.y);
      if (tag === 'circle') {
        item.node.setAttribute('cx', item.projected.x);
        item.node.setAttribute('cy', item.projected.y);
        item.node.setAttribute('r', radius);
      } else if (tag === 'rect') {
        item.node.setAttribute('x', item.projected.x - radius);
        item.node.setAttribute('y', item.projected.y - radius);
        item.node.setAttribute('width', radius * 2);
        item.node.setAttribute('height', radius * 2);
      } else if (tag === 'polygon') {
        const x = item.projected.x;
        const y = item.projected.y;
        item.node.setAttribute('points', `${x},${y - radius} ${x + radius},${y} ${x},${y + radius} ${x - radius},${y}`);
      }
      const label = labels.get(item.node.dataset.key);
      if (label) {
        label.setAttribute('x', item.projected.x);
        label.setAttribute('y', item.projected.y + radius + 14);
      }
      cameraGroup.appendChild(item.node);
      if (label) cameraGroup.appendChild(label);
    }
    const firstSegment = cameraGroup.querySelector('.note-map-segment');
    const firstNode = cameraGroup.querySelector('.note-map-node');
    const lineAnchor = firstSegment || firstNode;
    const nodeFor = (id) => {
      if (!id) return null;
      const escaped = CSS.escape(id);
      return container.querySelector(`.note-map-node[data-path="${escaped}"]`)
        || container.querySelector(`.note-map-node[data-key="${escaped}"]`);
    };
    const placeEdge = (line) => {
      const from = nodeFor(line.dataset.from);
      const to = nodeFor(line.dataset.to);
      if (!from || !to) return false;
      line.setAttribute('x1', from.dataset.px || from.getAttribute('cx') || '0');
      line.setAttribute('y1', from.dataset.py || from.getAttribute('cy') || '0');
      line.setAttribute('x2', to.dataset.px || to.getAttribute('cx') || '0');
      line.setAttribute('y2', to.dataset.py || to.getAttribute('cy') || '0');
      return true;
    };
    container.querySelectorAll('.note-map-line').forEach((line) => {
      if (placeEdge(line) && lineAnchor) cameraGroup.insertBefore(line, lineAnchor);
    });
    container.querySelectorAll('.note-map-segment').forEach((segment) => {
      placeEdge(segment);
    });
  }
  let moved = false;
  const pointers = new Map();

  function applyCamera() {
    if (cameraGroup) cameraGroup.setAttribute('transform', cameraTransform(camera));
  }

  function svgPoint(clientX, clientY) {
    if (!svg || typeof svg.createSVGPoint !== 'function') return { x: 0, y: 0 };
    const point = svg.createSVGPoint();
    point.x = clientX;
    point.y = clientY;
    const matrix = svg.getScreenCTM();
    if (!matrix) return { x: 0, y: 0 };
    const local = point.matrixTransform(matrix.inverse());
    return { x: local.x, y: local.y };
  }

  function viewCenter() {
    const box = svg?.viewBox?.baseVal;
    if (!box || !box.width || !box.height) return { x: 0, y: 0 };
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }

  stage.addEventListener('keydown', (event) => {
    if (event.key === '+' || event.key === '=' || event.key === '-' || event.key === '_' || event.key === '0') {
      event.preventDefault();
      const center = viewCenter();
      if (event.key === '0') camera = { scale: 1, x: 0, y: 0 };
      else camera = zoomCamera(camera, event.key === '-' || event.key === '_' ? 1 / 1.2 : 1.2, center.x, center.y);
      applyCamera();
      return;
    }
    if (event.target?.closest?.('.note-map-segment')) return;
    if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Enter') {
      activateNode(order[index]);
      return;
    }
    index = nextSelectionIndex(order.length, index, event.key);
    mark();
    describeGroup(order[index]?.dataset.key);
  });

  let introFrame = 0;
  let introOn = false;
  function stopIntro() {
    introOn = false;
    if (!introFrame) return;
    cancelAnimationFrame(introFrame);
    introFrame = 0;
  }

  stage.addEventListener('wheel', (event) => {
    event.preventDefault();
    stopIntro();
    if (orbiting) {
      orbit = orbitStep(orbit, { distanceFactor: event.deltaY < 0 ? 0.9 : 1.12 });
      drawOrbit();
      return;
    }
    const anchor = svgPoint(event.clientX, event.clientY);
    camera = zoomCamera(camera, event.deltaY < 0 ? 1.12 : 1 / 1.12, anchor.x, anchor.y);
    applyCamera();
  }, { passive: false });

  stage.addEventListener('pointerdown', (event) => {
    if (event.button !== 0) return;
    stopIntro();
    const hit = event.target?.closest?.('.note-map-node, .note-map-label, .note-map-segment') || null;
    pointers.set(event.pointerId, {
      x: event.clientX,
      y: event.clientY,
      originX: event.clientX,
      originY: event.clientY,
      node: hit,
    });
    if (pointers.size === 1) {
      moved = false;
      clearSuppressClick();
    }
  });

  function centerOn(path) {
    const node = container.querySelector(`.note-map-node[data-path="${CSS.escape(path)}"]`);
    if (!node) return;
    if (orbiting) {
      orbit = orbitStep(orbit, {
        targetX: Number(node.dataset.x) || 0,
        targetY: Number(node.dataset.y) || 0,
        targetZ: Number(node.dataset.z) || 0,
        distanceFactor: 0.8,
      });
      drawOrbit();
      return;
    }
    if (!svg) return;
    const nx = Number(node.getAttribute('cx'));
    const ny = Number(node.getAttribute('cy'));
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) return;
    const scale = Math.max(camera.scale, 1.8);
    const center = viewCenter();
    camera = { scale, x: center.x - scale * nx, y: center.y - scale * ny };
    applyCamera();
  }

  function pinNote(path) {
    pinned = path || null;
    const select = container.querySelector('[data-control="focus"]');
    if (select && path) {
      select.value = path;
      const pinnedIndex = order.findIndex((node) => node.dataset.path === path);
      if (pinnedIndex >= 0) index = pinnedIndex;
    }
    paintHover(pinned);
    if (path) centerOn(path);
    mark();
  }

  stage.addEventListener('pointermove', (event) => {
    if (pointers.size === 0) {
      const hit = event.target?.closest?.('.note-map-node, .note-map-label, .note-map-segment');
      const target = nodeFromHit(hit);
      if (target) paintHover(target.dataset.key);
      else if (hit?.classList?.contains('note-map-segment')) paintHover(null, null, hit);
      else restoreHighlight();
      return;
    }
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    const next = {
      x: event.clientX,
      y: event.clientY,
      originX: previous.originX,
      originY: previous.originY,
      node: previous.node,
    };
    pointers.set(event.pointerId, next);
    const travel = Math.hypot(next.x - next.originX, next.y - next.originY);
    if (dragExceeded(travel)) {
      moved = true;
      stage.classList.add('is-panning');
      stage.setPointerCapture?.(event.pointerId);
    }
    if (!moved) return;
    if (orbiting) {
      const dx = next.x - previous.x;
      const dy = next.y - previous.y;
      orbit = event.shiftKey
        ? orbitStep(orbit, { panX: dx, panY: dy })
        : orbitStep(orbit, { yaw: dx * 0.008, pitch: dy * 0.006 });
      drawOrbit();
      return;
    }
    if (pointers.size >= 2) {
      const ids = [...pointers.keys()];
      const a = pointers.get(ids[0]);
      const b = pointers.get(ids[1]);
      const beforeA = ids[0] === event.pointerId ? previous : a;
      const beforeB = ids[1] === event.pointerId ? previous : b;
      const before = Math.hypot(beforeA.x - beforeB.x, beforeA.y - beforeB.y);
      const after = Math.hypot(a.x - b.x, a.y - b.y);
      const mid = svgPoint((a.x + b.x) / 2, (a.y + b.y) / 2);
      camera = zoomCamera(camera, pinchFactor(before, after), mid.x, mid.y);
    } else {
      const from = svgPoint(previous.x, previous.y);
      const to = svgPoint(next.x, next.y);
      camera = panCamera(camera, to.x - from.x, to.y - from.y);
    }
    applyCamera();
  });

  let suppressClick = false;
  let suppressClickTimer = 0;
  function clearSuppressClick() {
    if (suppressClickTimer) {
      clearTimeout(suppressClickTimer);
      suppressClickTimer = 0;
    }
    suppressClick = false;
  }
  function armSuppressClick() {
    if (suppressClickTimer) clearTimeout(suppressClickTimer);
    suppressClick = true;
    suppressClickTimer = setTimeout(clearSuppressClick, 0);
  }
  function nodeFromHit(hit) {
    if (!hit) return null;
    if (hit.classList?.contains('note-map-node')) return hit;
    if (!hit.classList?.contains('note-map-label')) return null;
    return container.querySelector(`.note-map-node[data-key="${CSS.escape(hit.dataset.labelFor || '')}"]`);
  }
  function endPointer(event, cancel) {
    const previous = pointers.get(event.pointerId);
    pointers.delete(event.pointerId);
    const wasMoved = moved;
    if (pointers.size === 0) {
      stage.classList.remove('is-panning');
      moved = false;
    }
    if (cancel || !previous) return;
    if (wasMoved) {
      if (pointers.size === 0) armSuppressClick();
      return;
    }
    const node = nodeFromHit(previous.node);
    if (node) {
      armSuppressClick();
      activateNode(node);
      return;
    }
    const segment = previous.node?.classList?.contains('note-map-segment') ? previous.node : null;
    if (!segment) return;
    armSuppressClick();
    activateSegment(segment);
  }
  stage.addEventListener('pointerup', (event) => endPointer(event, false));
  stage.addEventListener('pointercancel', (event) => endPointer(event, true));

  container.querySelectorAll('[data-zoom]').forEach((button) => {
    button.addEventListener('click', () => {
      stopIntro();
      if (orbiting) {
        orbit = button.dataset.zoom === 'fit'
          ? defaultOrbit()
          : orbitStep(orbit, { distanceFactor: button.dataset.zoom === 'in' ? 0.82 : 1.22 });
        drawOrbit();
        return;
      }
      const center = viewCenter();
      if (button.dataset.zoom === 'fit') camera = { scale: 1, x: 0, y: 0 };
      else camera = zoomCamera(camera, button.dataset.zoom === 'in' ? 1.25 : 1 / 1.25, center.x, center.y);
      applyCamera();
    });
  });

  stage.addEventListener('pointerleave', () => {
    if (pointers.size === 0) restoreHighlight();
  });

  function activateNode(node) {
    if (!node) return;
    if (!node.dataset.path) {
      pinned = node.dataset.key;
      index = order.indexOf(node);
      mark();
      paintHover(pinned);
      return;
    }
    if (node.dataset.kind === 'saved' && node.dataset.path && typeof handlers.onOpen === 'function') {
      handlers.onOpen(node.dataset.path);
      return;
    }
    if (root.dataset.mode === 'explore') {
      pinNote(node.dataset.path);
      return;
    }
    if (handlers.onChange) {
      const prior = readControls(container);
      const next = applyPictureControl({ ...prior, focus: node.dataset.path }, 'focus');
      if (String(node.dataset.path || '') !== String(prior.focus || '')) next.expand = [];
      next.motion = 'recenter';
      handlers.onChange(next);
    }
  }
  function openFromClick(node) {
    if (suppressClick) {
      clearSuppressClick();
      return;
    }
    if (!moved) activateNode(node);
  }
  container.querySelectorAll('.note-map-node').forEach((node) => {
    node.addEventListener('click', () => openFromClick(node));
  });
  container.querySelectorAll('.note-map-label[data-label-for]').forEach((label) => {
    label.addEventListener('click', () => {
      const key = label.dataset.labelFor || '';
      const node = container.querySelector(`.note-map-node[data-key="${CSS.escape(key)}"]`);
      openFromClick(node);
    });
  });
  function bindActivation(button, run) {
    button.addEventListener('keydown', (event) => {
      if (event.key !== 'Enter' && event.key !== ' ') return;
      if (button.hasAttribute('disabled')) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      button._keyed = true;
      run();
      queueMicrotask(() => { button._keyed = false; });
    });
    button.addEventListener('click', (event) => {
      event.preventDefault();
      if (button.hasAttribute('disabled') || button._keyed) return;
      run();
    });
  }
  container.querySelectorAll('[data-open-path]').forEach((button) => {
    bindActivation(button, () => {
      if (typeof handlers.onOpen === 'function') handlers.onOpen(button.dataset.openPath);
    });
  });
  container.querySelectorAll('[data-expand-path]').forEach((button) => {
    bindActivation(button, () => {
      if (!handlers.onChange) return;
      const controls = readControls(container);
      const path = button.dataset.expandPath || '';
      const current = Array.isArray(controls.expand) ? controls.expand.slice() : [];
      controls.expand = current.includes(path) ? current : current.concat(path);
      controls.motion = 'still';
      handlers.onChange(controls);
    });
  });
  container.querySelectorAll('[data-propose-key]').forEach((button) => {
    bindActivation(button, () => {
      if (typeof handlers.onPropose !== 'function') return;
      handlers.onPropose({
        key: button.dataset.proposeKey || '',
        from: button.dataset.proposeFrom || '',
        type: button.dataset.proposeType || '',
        target: button.dataset.proposeTarget || '',
        path: button.dataset.proposePath || '',
      });
    });
  });
  const mermaidBtn = container.querySelector('[data-export-mermaid]');
  if (mermaidBtn) {
    bindActivation(mermaidBtn, () => {
      const text = exportNeighborhoodMermaid(model);
      const out = container.querySelector('.note-map-mermaid-out');
      if (out) {
        out.hidden = false;
        out.textContent = text;
      }
      if (typeof handlers.onExportMermaid === 'function') handlers.onExportMermaid(text);
    });
  }
  let selectConnectionPair = null;
  const segments = [...container.querySelectorAll('.note-map-segment')];
  let segmentIndex = 0;
  function markSegment(nextIndex) {
    if (!segments.length) return;
    segmentIndex = Math.max(0, Math.min(segments.length - 1, nextIndex));
    segments.forEach((seg, i) => {
      seg.setAttribute('tabindex', i === segmentIndex ? '0' : '-1');
    });
  }
  function activateSegment(segment) {
    if (!segment || typeof selectConnectionPair !== 'function') return;
    const idx = segments.indexOf(segment);
    if (idx >= 0) markSegment(idx);
    selectConnectionPair(
      segment.dataset.from || '',
      segment.dataset.to || '',
      segment.dataset.segmentLabel || '',
    );
  }
  segments.forEach((segment, idx) => {
    segment.addEventListener('focus', () => {
      markSegment(idx);
      focusedSegment = segment;
      paintHover(null, null, segment);
    });
    segment.addEventListener('blur', () => {
      if (focusedSegment === segment) focusedSegment = null;
      restoreHighlight();
    });
    segment.addEventListener('keydown', (event) => {
      if (['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
        event.preventDefault();
        event.stopPropagation();
        markSegment(nextSelectionIndex(segments.length, idx, event.key));
        segments[segmentIndex]?.focus?.();
        return;
      }
      if (event.key !== 'Enter' && event.key !== ' ') return;
      event.preventDefault();
      event.stopPropagation();
      if (event.repeat) return;
      segment._keyed = true;
      activateSegment(segment);
      queueMicrotask(() => { segment._keyed = false; });
    });
    segment.addEventListener('click', () => {
      if (segment._keyed) return;
      if (suppressClick) {
        clearSuppressClick();
        return;
      }
      if (!moved) activateSegment(segment);
    });
  });

  const connectionNote = container.querySelector('[data-connection-note]');
  if (connectionNote) {
    const fold = connectionNote.closest('details');
    const items = [...fold.querySelectorAll('.note-map-list li')];
    const empty = fold.querySelector('p');
    const allEmptyText = empty.textContent;
    const applyConnectionScope = () => {
      const checked = connectionNote.querySelector('option:checked')
        || (connectionNote.selectedIndex >= 0 ? connectionNote.options[connectionNote.selectedIndex] : null);
      const isPair = Boolean(checked?.hasAttribute('data-connection-pair'));
      const pairA = isPair ? checked.dataset.connectionA || '' : '';
      const pairB = isPair ? checked.dataset.connectionB || '' : '';
      const key = isPair ? '' : connectionNote.value;
      if (!isPair) connectionNote.querySelector('option[data-connection-pair]')?.remove();
      const label = checked?.textContent || '';
      let count = 0;
      for (const item of items) {
        item.hidden = isPair
          ? !samePair(item.dataset.from, item.dataset.to, pairA, pairB)
          : Boolean(key && item.dataset.from !== key && item.dataset.to !== key);
        if (!item.hidden) count++;
      }
      fold.querySelector('[data-connection-for]').textContent = (isPair || key) ? ` for ${label}` : '';
      fold.querySelector('.note-map-fold-count').textContent = String(count);
      empty.textContent = (isPair || key) ? `No visible connections for ${label}.` : allEmptyText;
      empty.hidden = count > 0;
    };
    connectionNote.addEventListener('change', applyConnectionScope);
    selectConnectionPair = (from, to, label) => {
      let option = connectionNote.querySelector('option[data-connection-pair]');
      if (!option) {
        option = container.ownerDocument.createElement('option');
        option.setAttribute('data-connection-pair', '1');
        connectionNote.insertBefore(option, connectionNote.options[1] || null);
      }
      const canonical = from < to ? [from, to] : [to, from];
      option.value = `pair:${JSON.stringify(canonical)}`;
      option.dataset.connectionA = from;
      option.dataset.connectionB = to;
      option.textContent = label;
      option.selected = true;
      fold.open = true;
      fold.setAttribute('open', '');
      applyConnectionScope();
      const firstRow = items.find((item) => !item.hidden) || null;
      const firstOpen = firstRow?.querySelector('[data-open-path]') || firstRow;
      if (firstOpen) {
        firstOpen.focus?.();
        firstOpen.scrollIntoView?.({ block: 'nearest' });
      }
      if (firstRow) {
        focusedSegment = null;
        focusedRow = firstRow;
        paintHover(null, firstRow);
      }
    };
  }
  const colorControl = container.querySelector('[data-control="color"]');
  if (colorControl) {
    if (keepTagColors) colorControl.value = 'tag';
    if (groupLegend) setGrouping(keepTagColors ? 'tag' : 'project', priorGroup);
    else if (keepTagColors) recolorNotes(container, model, 'tag');
    colorControl.addEventListener('change', () => {
      const mode = colorControl.value === 'tag' ? 'tag' : 'project';
      if (groupLegend) setGrouping(mode, null);
      else recolorNotes(container, model, mode);
    });
  }
  container.querySelectorAll('[data-hops]').forEach((button) => {
    button.addEventListener('click', () => {
      if (handlers.onChange) handlers.onChange({ ...readControls(container), hops: button.dataset.hops, motion: 'still' });
    });
  });
  for (const name of ['focus', 'mode', 'filter', 'pathTo']) {
    const control = container.querySelector(`[data-control="${name}"]`);
    if (!control) continue;
    control.addEventListener('change', () => {
      if (name === 'focus' && root.dataset.mode === 'explore') {
        pinNote(control.value);
        return;
      }
      const next = applyPictureControl(readControls(container), name);
      if (name === 'focus') {
        next.motion = 'recenter';
        next.expand = [];
      }
      if (handlers.onChange) handlers.onChange(next);
    });
  }
  for (const name of ['showTags', 'showFiles']) {
    const control = container.querySelector(`[data-control="${name}"]`);
    if (!control) continue;
    control.addEventListener('change', () => {
      if (handlers.onChange) handlers.onChange(readControls(container));
    });
  }
  for (const name of ['project', 'folder', 'tag']) {
    const control = container.querySelector(`[data-control="${name}"]`);
    if (!control) continue;
    control.addEventListener('change', () => {
      if (name === 'tag' && control.value.trim() && root.dataset.mode !== 'atlas') {
        const project = container.querySelector('[data-control="project"]');
        if (project) project.value = '';
      }
      if (name === 'project' && control.value.trim() && root.dataset.mode !== 'atlas') {
        const tag = container.querySelector('[data-control="tag"]');
        if (tag) tag.value = '';
      }
      if (handlers.onChange) handlers.onChange(readControls(container));
    });
  }
  if (orbiting && !reduced && !replacing && typeof requestAnimationFrame === 'function') {
    const started = performance.now();
    const duration = 3600;
    const frame = (now) => {
      if (!picture.alive() || !introOn) return;
      const t = Math.min(1, (now - started) / duration);
      orbit = openingOrbit(t);
      drawOrbit();
      if (!picture.alive() || !introOn || t >= 1) {
        introOn = false;
        introFrame = 0;
        return;
      }
      introFrame = requestAnimationFrame(frame);
      picture.track(introFrame);
    };
    introOn = true;
    introFrame = requestAnimationFrame(frame);
    picture.track(introFrame);
  } else {
    drawOrbit();
  }
}

/**
 * Keep the second-note menu and the picture in agreement.
 * Choosing a saved note switches the picture to the path between the two notes.
 * Clearing that choice, or leaving Path, returns to the neighborhood.
 * Changing the first note off the chosen second note keeps the destination.
 * @param {{ mode?: string, path_to?: string, focus?: string }} controls
 * @param {string} name
 * @returns {{ mode?: string, path_to?: string, focus?: string }}
 */
export function applyPictureControl(controls, name) {
  const next = { ...(controls || {}) };
  if (name === 'pathTo') {
    if (next.path_to) next.mode = 'path';
    else if (next.mode === 'path') next.mode = 'neighborhood';
  } else if (name === 'mode') {
    if (next.mode !== 'path') next.path_to = '';
  } else if (name === 'focus' && next.path_to && next.path_to === next.focus) {
    next.path_to = '';
    if (next.mode === 'path') next.mode = 'neighborhood';
  }
  return next;
}

/**
 * @param {ParentNode} container
 */
export function readControls(container) {
  const value = (name) => container.querySelector(`[data-control="${name}"]`)?.value || '';
  const filter = value('filter');
  const mode = value('mode') || 'neighborhood';
  return {
    focus: value('focus'),
    hops: container.querySelector('[data-hops][aria-pressed="true"]')?.dataset.hops || '1',
    mode,
    project: value('project'),
    folder: value('folder'),
    tag: value('tag'),
    show_tags: container.querySelector('[data-control="showTags"]')?.checked ? '1' : '',
    show_files: container.querySelector('[data-control="showFiles"]')?.checked ? '1' : '',
    link_type: filter.startsWith('link:') ? filter.slice(5) : '',
    hubs: filter === 'hubs' ? '1' : '',
    unlinked: filter === 'unlinked' ? '1' : '',
    path_to: value('pathTo'),
    expand: [...container.querySelectorAll('[data-expanded-path]')].map((el) => el.getAttribute('data-expanded-path') || '').filter(Boolean),
    motion: 'still',
  };
}
