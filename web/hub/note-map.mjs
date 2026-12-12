/**
 * Draw a note-map view model. The model already names every line; this file
 * only paints those facts and keeps the list in the same words.
 */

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

/** Line colors. The dash pattern still tells the type if color is hard to see. */
export const EDGE_COLORS = Object.freeze({
  wikilink: '#d7e3f4',
  markdown: '#f0c36a',
  follows: '#8fd0ff',
  summarizes: '#d4a5e8',
  causal_chain: '#8fd19e',
  meaning: '#a1a1a1',
  domain: '#f5e663',
});

/**
 * Color for a project name. The name itself is never copied into the color.
 * @param {string} project
 * @returns {string}
 */
export function colorForProject(project) {
  const text = String(project || 'none');
  let hash = 2166136261;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return PROJECT_COLORS[(hash >>> 0) % PROJECT_COLORS.length];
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
    const pad = (node.r || 12) + 56;
    minX = Math.min(minX, node.x - pad);
    maxX = Math.max(maxX, node.x + pad);
    minY = Math.min(minY, node.y - pad);
    maxY = Math.max(maxY, node.y + pad);
  }
  return `${minX} ${minY} ${maxX - minX} ${maxY - minY}`;
}

/**
 * A sentence list that stays closed when it is long enough to push the map away.
 * Eight sentences or fewer start open, so a single note still reads immediately.
 * @param {string} title
 * @param {string} items already escaped `<li>` markup
 * @param {string} listClass
 * @param {string} empty
 * @returns {string}
 */
function readingFold(title, items, listClass, empty) {
  const count = items ? items.split('</li>').length - 1 : 0;
  const open = count > 0 && count <= 8 ? ' open' : '';
  const body = count
    ? `<ol class="${listClass}">${items}</ol>`
    : `<p>${escapeHtml(empty)}</p>`;
  return `<details class="note-map-fold"${open}><summary>${escapeHtml(title)} <span class="note-map-fold-count">${count}</span></summary>${body}</details>`;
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
  const moving = picture.motion === 'recenter' && options.reducedMotion !== true;
  const marker = `note-map-arrow-${Math.random().toString(36).slice(2, 8)}`;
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
  const projectColors = colorsForProjects(nodes.filter((node) => !node.preview).map((node) => node.project));
  const shapes = nodes.map((node, index) => {
    const selected = node.path && node.path === picture.focus;
    const classes = [
      'note-map-node',
      selected ? 'note-map-focus' : '',
      node.quiet ? 'note-map-quiet' : '',
      node.unresolved ? 'note-map-unresolved' : '',
    ].filter(Boolean).join(' ');
    const name = escapeHtml(node.label);
    const explicit = /^#[0-9a-f]{6}$/i.test(String(node.color || '')) ? String(node.color) : '';
    const nodeColor = explicit || projectColors.get(String(node.project || '').trim()) || UNASSIGNED_COLOR;
    const world = ` data-x="${Number(node.x) || 0}" data-y="${Number(node.y) || 0}" data-z="${Number(node.z) || 0}" data-r="${Number(node.r) || 12}" style="--node-color:${nodeColor}"`;
    const pathAttr = node.path ? ` data-path="${escapeHtml(node.path)}"` : '';
    const shape = node.unresolved
      ? `<rect class="${classes}" role="img" aria-label="${name}" data-key="${escapeHtml(node.key)}" data-index="${index}"${world} x="${node.x - node.r}" y="${node.y - node.r}" width="${node.r * 2}" height="${node.r * 2}"></rect>`
      : `<circle class="${classes}${node.preview ? ' note-map-preview' : ''}" role="button" aria-label="${name}" data-key="${escapeHtml(node.key)}"${pathAttr} data-index="${index}"${world} cx="${node.x}" cy="${node.y}" r="${node.r}"></circle>`;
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
  const connectionItems = (picture.list || []).map((sentence) => `<li>${escapeHtml(sentence)}</li>`).join('');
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
  const pathOptions = ['<option value="">Second note</option>'].concat(choices.filter((choice) => choice.path !== picture.focus).map((choice) => (
    `<option value="${escapeHtml(choice.path)}">${escapeHtml(choice.title)}</option>`
  ))).join('');
  const changes = picture.changes?.list?.length
    ? `<section class="note-map-changes"><h3>What changed between the two snapshots</h3><ul>${picture.changes.list.map((sentence) => `<li>${escapeHtml(sentence)}</li>`).join('')}</ul></section>`
    : '';
  const orbiting = picture.mode === 'explore';
  const swatches = [...projectColors.keys()].map((name) => ({ name, color: projectColors.get(name) }));
  const seenKinds = new Set(swatches.map((item) => item.name));
  for (const node of nodes) {
    if (!node.preview || !node.project || seenKinds.has(String(node.project))) continue;
    const color = /^#[0-9a-f]{6}$/i.test(String(node.color || '')) ? String(node.color) : '';
    if (!color) continue;
    seenKinds.add(String(node.project));
    swatches.push({ name: String(node.project), color });
  }
  swatches.sort((a, b) => a.name.localeCompare(b.name));
  const projectLegend = orbiting
    ? swatches.map((item) => `<li class="note-map-legend-item"><span class="note-map-swatch" style="--node-color:${item.color}"></span><span>${escapeHtml(item.name)}</span></li>`).join('')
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
  const hint = orbiting ? 'Drag to turn. Scroll to zoom. Shift-drag to slide.' : 'Drag to move. Scroll to zoom.';
  const box = orbiting ? '0 0 1000 640' : viewBox(nodes);
  return `<div class="note-map${picture.wide ? ' note-map-wide' : ''}${moving ? ' is-recentering' : ''}" data-mode="${escapeHtml(picture.mode || 'neighborhood')}" data-vault="${escapeHtml(picture.vaultId || '')}">
    <div class="note-map-controls">
      <label>Note <select data-control="focus">${focusOptions}</select></label>
      <div class="note-map-hops" role="group" aria-label="How many hops">
        <button type="button" data-hops="1"${picture.hops === 2 ? '' : ' aria-pressed="true"'}>One hop</button>
        <button type="button" data-hops="2"${picture.hops === 2 ? ' aria-pressed="true"' : ''}>Two hops</button>
      </div>
      <div class="note-map-zoom" role="group" aria-label="Zoom and position">
        <button type="button" data-zoom="in">Zoom in</button>
        <button type="button" data-zoom="out">Zoom out</button>
        <button type="button" data-zoom="fit">Fit</button>
      </div>
      <label>Picture <select data-control="mode">
        <option value="neighborhood"${picture.mode === 'neighborhood' ? ' selected' : ''}>Neighborhood</option>
        <option value="explore"${picture.mode === 'explore' ? ' selected' : ''}>Explore</option>
        <option value="atlas"${picture.mode === 'atlas' ? ' selected' : ''}>Project atlas</option>
        <option value="thread"${picture.mode === 'thread' ? ' selected' : ''}>Causal thread</option>
        <option value="path"${picture.mode === 'path' ? ' selected' : ''}>Path</option>
      </select></label>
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
      <label class="note-map-path-field">To <select data-control="pathTo">${pathOptions}</select></label>
    </div>
    <div class="note-map-stage" tabindex="0" role="application" aria-label="Note map. ${hint}">
      <svg viewBox="${box}" role="img" aria-label="${escapeHtml(picture.notice || 'Notes and the connections between them')}">
        <defs>
          <marker id="${marker}" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M 0 0 L 10 5 L 0 10 z"></path>
          </marker>
        </defs>
        <g class="note-map-camera">
          ${ground}
          ${ringMarkup}
          ${lines}
          ${shapes}
        </g>
      </svg>
      <p class="note-map-move-hint">${hint}</p>
    </div>
    <section class="note-map-panel" aria-live="polite">
      ${picture.notice ? `<p class="note-map-notice">${escapeHtml(picture.notice)}</p>` : ''}
      ${picture.reliance ? `<p class="note-map-reliance">${escapeHtml(picture.reliance)}</p>` : ''}
      <p class="note-map-hover"></p>
      ${direct}
      ${hubItems ? `<ul class="note-map-hubs">${hubItems}</ul>` : ''}
    </section>
    <section class="note-map-read">
      ${readingFold('Connections', connectionItems, 'note-map-list', 'No lines in this picture.')}
      ${impactItems ? readingFold('Notes that depend on this', impactItems, 'note-map-impact', '') : ''}
    </section>
    <ul class="note-map-legend">${projectLegend}${legend}</ul>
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
  const picture = claimPicture(container);
  const reduced = handlers.reducedMotion === true || (
    typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
  );
  container.innerHTML = noteMapHtml(model, { reducedMotion: reduced });
  const root = container.querySelector('.note-map');
  const stage = container.querySelector('.note-map-stage');
  if (!root || !stage) return;
  const order = [...container.querySelectorAll('.note-map-node')];
  let index = Math.max(0, order.findIndex((node) => node.dataset.path === model.focus));

  let pinned = model.focus || null;

  function labelFor(node) {
    return container.querySelector(`[data-label-for="${CSS.escape(node.dataset.key || '')}"]`);
  }

  function mark() {
    order.forEach((node, i) => {
      const selected = i === index;
      node.classList.toggle('is-selected', selected);
      const label = labelFor(node);
      if (!label) return;
      label.hidden = !(label.dataset.keep === '1' || selected || node.dataset.path === pinned);
    });
  }
  mark();

  function paintHover(path) {
    const hot = new Set();
    container.querySelectorAll('.note-map-line').forEach((line) => {
      const on = Boolean(path) && (line.dataset.from === path || line.dataset.to === path);
      line.classList.toggle('is-dim', Boolean(path) && !on);
      line.classList.toggle('is-hot', on);
      if (on) {
        hot.add(line.dataset.from);
        hot.add(line.dataset.to);
      }
    });
    order.forEach((node) => {
      const on = !path || node.dataset.path === path || hot.has(node.dataset.path);
      node.classList.toggle('is-dim', Boolean(path) && !on);
      node.classList.toggle('is-hot', node.dataset.path === path);
      const label = labelFor(node);
      if (!label) return;
      label.classList.toggle('is-dim', Boolean(path) && !on);
      label.hidden = !(label.dataset.keep === '1' || node.dataset.path === path || node.classList.contains('is-selected'));
    });
    const hover = container.querySelector('.note-map-hover');
    if (hover) {
      const sentences = path
        ? [...container.querySelectorAll('.note-map-line')]
          .filter((line) => line.dataset.from === path || line.dataset.to === path)
          .map((line) => line.dataset.sentence)
        : [];
      hover.textContent = sentences.slice(0, 3).join(' ');
    }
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
      if (item.node.tagName.toLowerCase() === 'circle') {
        item.node.setAttribute('cx', item.projected.x);
        item.node.setAttribute('cy', item.projected.y);
        item.node.setAttribute('r', radius);
      }
      const label = labelFor(item.node);
      if (label) {
        label.setAttribute('x', item.projected.x);
        label.setAttribute('y', item.projected.y + radius + 14);
      }
      cameraGroup.appendChild(item.node);
      if (label) cameraGroup.appendChild(label);
    }
    const firstNode = cameraGroup.querySelector('.note-map-node');
    const nodeFor = (id) => {
      if (!id) return null;
      const escaped = CSS.escape(id);
      return container.querySelector(`.note-map-node[data-path="${escaped}"]`)
        || container.querySelector(`.note-map-node[data-key="${escaped}"]`);
    };
    container.querySelectorAll('.note-map-line').forEach((line) => {
      const from = nodeFor(line.dataset.from);
      const to = nodeFor(line.dataset.to);
      if (!from || !to) return;
      line.setAttribute('x1', from.getAttribute('cx'));
      line.setAttribute('y1', from.getAttribute('cy'));
      line.setAttribute('x2', to.getAttribute('cx'));
      line.setAttribute('y2', to.getAttribute('cy'));
      if (firstNode) cameraGroup.insertBefore(line, firstNode);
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
    if (!['ArrowRight', 'ArrowLeft', 'ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter'].includes(event.key)) return;
    event.preventDefault();
    if (event.key === 'Enter') {
      const selected = order[index];
      if (!selected?.dataset.path) return;
      if (root.dataset.mode === 'explore') {
        pinNote(selected.dataset.path);
        return;
      }
      if (handlers.onChange) {
        handlers.onChange({ ...readControls(container), focus: selected.dataset.path, motion: 'recenter' });
      }
      return;
    }
    index = nextSelectionIndex(order.length, index, event.key);
    mark();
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
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY, originX: event.clientX, originY: event.clientY });
    if (pointers.size === 1) moved = false;
    stage.setPointerCapture?.(event.pointerId);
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
    if (select && path) select.value = path;
    paintHover(pinned);
    if (path) centerOn(path);
    mark();
  }

  stage.addEventListener('pointermove', (event) => {
    if (pointers.size === 0) {
      const target = event.target?.closest?.('.note-map-node');
      paintHover(target?.dataset?.path || pinned);
      return;
    }
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    const next = { x: event.clientX, y: event.clientY, originX: previous.originX, originY: previous.originY };
    pointers.set(event.pointerId, next);
    const travel = Math.hypot(next.x - next.originX, next.y - next.originY);
    if (dragExceeded(travel)) {
      moved = true;
      stage.classList.add('is-panning');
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

  function endPointer(event) {
    pointers.delete(event.pointerId);
    if (pointers.size === 0) stage.classList.remove('is-panning');
  }
  stage.addEventListener('pointerup', endPointer);
  stage.addEventListener('pointercancel', endPointer);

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
    if (pointers.size === 0) paintHover(pinned);
  });

  container.querySelectorAll('.note-map-node[data-path]').forEach((node) => {
    node.addEventListener('click', () => {
      if (moved) return;
      if (root.dataset.mode === 'explore') {
        pinNote(node.dataset.path);
        return;
      }
      if (handlers.onChange) handlers.onChange({ ...readControls(container), focus: node.dataset.path, motion: 'recenter' });
    });
  });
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
      const next = readControls(container);
      if (name === 'focus') next.motion = 'recenter';
      if (handlers.onChange) handlers.onChange(next);
    });
  }
  for (const name of ['project', 'folder', 'tag']) {
    const control = container.querySelector(`[data-control="${name}"]`);
    if (!control) continue;
    control.addEventListener('change', () => {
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
    link_type: filter.startsWith('link:') ? filter.slice(5) : '',
    hubs: filter === 'hubs' ? '1' : '',
    unlinked: filter === 'unlinked' ? '1' : '',
    path_to: value('pathTo'),
    motion: 'still',
  };
}
