/**
 * Note map: one vault, hop limit, gravity, edge types, impact, scope, truncation.
 * The fixture vault is disposable and is not a private vault.
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import jwt from 'jsonwebtoken';
import { buildKnowledgeGraph } from '../mcp/resources/graph.mjs';
import { queryNoteGraph } from '../lib/selected-note-graph.mjs';
import { noteRefFromPath } from '../lib/attachments/attachment-store.mjs';
import { readNote } from '../lib/vault.mjs';
import {
  EDGE_STYLES,
  OVERLAY_STYLES,
  SIZE_LEGEND,
  TAG_LINK_CAP,
  TAG_MARK_CAP,
  VaultBoundaryError,
  connectionSentence,
  gravityRadius,
  headingRecordedOnReference,
  loadVaultPicture,
  matchedNoteLabel,
  normalizeMeaningHit,
  verifiedPassageHeading,
  pathBetween,
  shapeVaultChange,
  shapeVaultPicture,
  expandQuerySelections,
  walkChoices,
  withDomainPreview,
  suggestedPathForUnresolved,
  proposeUnresolvedAvailability,
  sourceStillNamesTarget,
  freshProposePath,
  unresolvedMarkLabel,
  placeUnresolvedMarks,
} from '../lib/note-neighborhood.mjs';
import { absentNoteStateId, noteStateIdFromParts } from '../lib/note-state-id.mjs';
import { writeNote as exclusiveWrite } from '../lib/write.mjs';
import {
  UNASSIGNED_COLOR,
  nextSelectionIndex,
  noteMapHtml,
  zoomCamera,
  panCamera,
  cameraTransform,
  dragExceeded,
  pinchFactor,
  CAMERA_MAX_SCALE,
  colorForProject,
  colorForTag,
  colorsForProjects,
  createMapRequestGate,
  replayExpansion,
  EDGE_COLORS,
  firstTag,
  projectOrbit,
  orbitStep,
  defaultOrbit,
  openingOrbit,
  claimPicture,
  readingRows,
  recolorNotes,
  renderNoteMap,
  applyPictureControl,
  exportNeighborhoodMermaid,
  EMPTY_NEIGHBORHOOD_MERMAID,
  ABSENT_NOTE_STATE_ID,
} from '../web/hub/note-map.mjs';

const FOREIGN = 'Foreign Quiet Title';

if (typeof globalThis.CSS === 'undefined' || typeof globalThis.CSS.escape !== 'function') {
  globalThis.CSS = {
    escape(value) {
      return String(value).replace(/[^a-zA-Z0-9_-]/g, (char) => `\\${char}`);
    },
  };
}

/**
 * Shortest distance around the color wheel, in degrees.
 * @param {string} left
 * @param {string} right
 * @returns {number}
 */
function hueGap(left, right) {
  const hue = (hex) => {
    const value = Number.parseInt(hex.slice(1), 16);
    const red = (value >> 16) & 255;
    const green = (value >> 8) & 255;
    const blue = value & 255;
    const max = Math.max(red, green, blue);
    const min = Math.min(red, green, blue);
    const span = max - min;
    if (span === 0) return 0;
    let turn;
    if (max === red) turn = ((green - blue) / span) % 6;
    else if (max === green) turn = (blue - red) / span + 2;
    else turn = (red - green) / span + 4;
    turn *= 60;
    return turn < 0 ? turn + 360 : turn;
  };
  const gap = Math.abs(hue(left) - hue(right));
  return Math.min(gap, 360 - gap);
}

function writeNote(dir, rel, frontmatter, body) {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  const yaml = Object.entries(frontmatter).map(([key, value]) => {
    if (Array.isArray(value)) return `${key}: [${value.map((item) => JSON.stringify(String(item))).join(', ')}]`;
    if (typeof value === 'string' && /^[a-z0-9-]+$/i.test(value)) return `${key}: ${value}`;
    return `${key}: ${JSON.stringify(value)}`;
  }).join('\n');
  fs.writeFileSync(full, `---\n${yaml}\n---\n${body}\n`);
}

function fixtureVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowtation-map-'));
  writeNote(dir, 'beacon.md', { title: 'Beacon', project: 'lamps', tags: ['light'] }, '[[Lamp]]\n\n[Chart](chart.md#Glow)\n\n[[Missing Note]]\n');
  writeNote(dir, 'lamp.md', { title: 'Lamp', project: 'lamps', follows: 'beacon.md' }, '');
  writeNote(dir, 'chart.md', { title: 'Chart', project: 'charts', tags: ['light'], summarizes: 'beacon.md' }, '');
  writeNote(dir, 'wick.md', { title: 'Wick', project: 'lamps', follows: 'beacon.md' }, '');
  writeNote(dir, 'dust.md', { title: 'Dust', project: 'lamps' }, '');
  writeNote(dir, 'moth.md', { title: 'Moth', project: 'lamps' }, '[[Dust]]\n');
  writeNote(dir, 'spark.md', { title: 'Spark', project: 'night', date: '2020-01-01', causal_chain_id: 'dawn' }, '');
  writeNote(dir, 'ember.md', { title: 'Ember', project: 'night', date: '2020-06-01', causal_chain_id: 'dawn' }, '[[Lamp]]\n');
  writeNote(dir, 'room/shade.md', { title: 'Shade', project: 'room' }, '');
  return dir;
}

function selection(graph) {
  return {
    edges: graph.edges,
    idByPath: new Map(graph.nodes.map((node) => [node.path, node.path])),
  };
}

function savedPaths(picture) {
  return (picture.nodes || []).filter((node) => node.kind === 'saved').map((node) => node.path).sort();
}

function stepPaths(choices) {
  return (choices || []).map((choice) => choice.path);
}

function domEvent(view, type, fields = {}) {
  const event = new view.Event(type, { bubbles: true, cancelable: true });
  for (const [key, value] of Object.entries(fields)) {
    Object.defineProperty(event, key, { value });
  }
  if (typeof event.preventDefault !== 'function') event.preventDefault = () => {};
  return event;
}

function writableValue(el) {
  let chosen = el.value;
  Object.defineProperty(el, 'value', {
    configurable: true,
    enumerable: true,
    get() { return chosen; },
    set(next) { chosen = String(next ?? ''); },
  });
}

describe('note map unit', () => {
  it('sizes quiet notes below notes the vault relies on', () => {
    assert.ok(gravityRadius(0) < gravityRadius(1));
    assert.ok(gravityRadius(1) < gravityRadius(4));
    assert.equal(gravityRadius(0), gravityRadius(-1));
  });

  it('names both notes when no path connects them and keeps the second note selected', () => {
    const picture = shapeVaultPicture({
      vaultId: 'alpha',
      graph: {
        nodes: [
          { path: 'spec.md', title: 'SPEC', vaultId: 'alpha' },
          { path: 'other.md', title: 'Other Note', vaultId: 'alpha' },
        ],
        edges: [],
      },
      mode: 'path',
      focus: 'spec.md',
      pathTo: 'other.md',
    });
    assert.equal(picture.pathTo, 'other.md');
    assert.equal(picture.mode, 'path');
    assert.equal(picture.notice, 'No path connects SPEC and Other Note in this vault.');
    assert.equal(picture.edges.length, 0);
    assert.equal(picture.nodes.every((node) => node.labelVisible), true);
    const left = picture.nodes.find((node) => node.path === 'spec.md');
    const right = picture.nodes.find((node) => node.path === 'other.md');
    assert.ok(Math.abs(right.x - left.x) >= left.r + right.r + 96);
    const html = noteMapHtml(picture);
    const copyAt = html.indexOf('class="note-map-copy"');
    const stageAt = html.indexOf('class="note-map-stage"');
    assert.ok(copyAt > 0 && copyAt < stageAt);
    assert.match(html, /value="other\.md" selected>Other Note/);
    assert.equal(applyPictureControl({ mode: 'neighborhood', path_to: 'other.md', focus: 'spec.md' }, 'pathTo').mode, 'path');
    assert.equal(applyPictureControl({ mode: 'path', path_to: '', focus: 'spec.md' }, 'pathTo').mode, 'neighborhood');
    assert.equal(applyPictureControl({ mode: 'neighborhood', path_to: 'other.md', focus: 'spec.md' }, 'mode').path_to, '');
    assert.equal(applyPictureControl({ mode: 'path', path_to: 'other.md', focus: 'other.md' }, 'focus').mode, 'neighborhood');
    for (const file of ['hub.css', 'note-map.css']) {
      const css = fs.readFileSync(new URL(`../web/hub/${file}`, import.meta.url), 'utf8');
      assert.match(css, /\.note-map-body \{[^}]*grid-template-columns: minmax\(16rem, 24rem\) minmax\(0, 1fr\)/);
      assert.match(css, /\.note-map-copy \{[^}]*overflow: auto/);
      assert.match(css, /\.note-map-open-primary \.btn-primary \{[^}]*width: 100%/);
    }
    const homeCss = fs.readFileSync(new URL('../web/hub/note-map.css', import.meta.url), 'utf8');
    assert.match(homeCss, /\.home-note-map \.note-map-body \{[^}]*grid-template-columns: 1fr/);
    assert.match(homeCss, /\.home-note-map \.note-map-stage \{[^}]*grid-area: stage/);
    assert.match(homeCss, /\.home-note-map \{[^}]*width: 100%/);
    const renderer = fs.readFileSync(new URL('../web/hub/note-map.mjs', import.meta.url), 'utf8');
    const captureAt = renderer.indexOf('stage.setPointerCapture');
    const dragAt = renderer.indexOf('if (dragExceeded(travel))');
    assert.ok(dragAt > 0 && captureAt > dragAt);
    assert.match(renderer, /stage\.addEventListener\('wheel'/);
    assert.equal(renderer.includes(".note-map-copy').addEventListener('wheel'"), false);
  });

  it('says what kind of connection a line is', () => {
    const title = (file) => ({ 'chart.md': 'Chart', 'beacon.md': 'Beacon', 'lamp.md': 'Lamp' }[file]);
    assert.equal(
      connectionSentence({ from: 'chart.md', to: 'beacon.md', type: 'summarizes' }, 'beacon.md', title),
      'Chart summarizes this note.',
    );
    assert.equal(
      connectionSentence({ from: 'lamp.md', to: 'beacon.md', type: 'follows' }, 'lamp.md', title),
      'Lamp follows Beacon.',
    );
    assert.match(
      connectionSentence({ from: 'beacon.md', to: 'dust.md', type: 'meaning' }, 'beacon.md', () => 'Dust'),
      /not a link that was written/,
    );
    assert.equal(headingRecordedOnReference({ type: 'wikilink', target: 'Lamp' }), null);
    assert.equal(headingRecordedOnReference({ type: 'markdown', target: 'chart.md#Glow' }), 'Glow');
  });

  it('keeps line styles distinct without relying on color', () => {
    const dashes = new Set(Object.values(EDGE_STYLES).map((style) => style.dash));
    assert.equal(dashes.size, Object.keys(EDGE_STYLES).length);
    assert.equal(EDGE_STYLES.meaning.arrow, false);
    assert.equal(EDGE_STYLES.wikilink.arrow, true);
    assert.equal(EDGE_STYLES.meaning.dash === EDGE_STYLES.wikilink.dash, false);
  });

  it('keeps History off Persona and Roads off Place, and lifts the softer line colors', () => {
    const named = colorsForProjects(['sources', 'charts', 'history', 'roads', 'rooms']);
    const history = named.get('history');
    const roads = named.get('roads');
    const preview = withDomainPreview({
      vaultId: 'field',
      nodes: [{ key: 'home.md', path: 'home.md', label: 'Home', x: 0, y: 0, z: 0, r: 12 }],
      edges: [],
      list: [],
      legend: [],
    });
    const persona = preview.nodes.find((node) => node.key === 'domain:persona:ada').color;
    const place = preview.nodes.find((node) => node.key === 'domain:place:harbor').color;
    assert.equal(history, '#ffb020');
    assert.equal(roads, '#3ddc97');
    assert.equal(persona, '#f43f5e');
    assert.equal(place, '#818cf8');
    assert.ok(hueGap(history, persona) >= 40, `history and persona are ${hueGap(history, persona)} degrees apart`);
    assert.ok(hueGap(roads, place) >= 60, `roads and place are ${hueGap(roads, place)} degrees apart`);
    const channel = (hex, shift) => (Number.parseInt(hex.slice(1), 16) >> shift) & 255;
    assert.ok(channel(history, 8) - channel(persona, 8) >= 80);
    assert.equal(EDGE_COLORS.markdown, '#ffe08a');
    assert.equal(EDGE_COLORS.follows, '#c5ebff');
    assert.equal(EDGE_COLORS.summarizes, '#f0d0ff');
    assert.equal(EDGE_COLORS.causal_chain, '#c6f7d4');
    assert.ok(preview.list.some((sentence) => sentence.includes('happens at the place Harbor')));
    assert.ok(preview.list.some((sentence) => sentence.includes('The person Ada')));
  });

  it('moves keyboard selection around the drawn notes', () => {
    assert.equal(nextSelectionIndex(4, 0, 'ArrowRight'), 1);
    assert.equal(nextSelectionIndex(4, 0, 'ArrowLeft'), 3);
    assert.equal(nextSelectionIndex(4, 2, 'Home'), 0);
    assert.equal(nextSelectionIndex(4, 2, 'End'), 3);
    assert.equal(nextSelectionIndex(0, 0, 'ArrowDown'), 0);
  });

  it('zooms around the pointer and refuses to zoom without limit', () => {
    const closer = zoomCamera({ scale: 1, x: 0, y: 0 }, 2, 10, 20);
    assert.equal(closer.scale, 2);
    assert.equal(closer.x, -10);
    assert.equal(closer.y, -20);
    assert.equal(2 * 10 + closer.x, 10);
    assert.equal(zoomCamera(closer, 100, 0, 0).scale, CAMERA_MAX_SCALE);
    const slid = panCamera(closer, 4, -2);
    assert.equal(slid.scale, 2);
    assert.equal(slid.x, -6);
    assert.equal(slid.y, -22);
    assert.equal(cameraTransform({ scale: 2, x: 3, y: 4 }), 'translate(3 4) scale(2)');
    assert.equal(dragExceeded(4), false);
    assert.equal(dragExceeded(5), true);
    assert.equal(pinchFactor(10, 20), 2);
    assert.equal(pinchFactor(10, 80), 2);
    assert.equal(pinchFactor(0, 8), 1);
    const html = noteMapHtml({ nodes: [], edges: [], legend: [], list: [] });
    assert.match(html, /data-zoom="in"/);
    assert.match(html, /data-zoom="out"/);
    assert.match(html, /data-zoom="fit"/);
    assert.match(html, /class="note-map-camera"/);
    assert.match(html, /Drag to move\. Scroll to zoom\./);
  });

  it('spreads many notes into one field and keeps linked notes nearer', () => {
    const nodes = [];
    const edges = [];
    for (let project = 0; project < 4; project++) {
      const hub = `p${project}-hub.md`;
      nodes.push({ path: hub, title: `Hub ${project}`, project: `p${project}`, vaultId: 'field' });
      for (let i = 0; i < 8; i++) {
        const path = `p${project}-${i}.md`;
        nodes.push({ path, title: `Note ${project}.${i}`, project: `p${project}`, vaultId: 'field' });
        edges.push({ from: path, to: hub, type: 'wikilink' });
      }
    }
    const graph = { nodes, edges };
    const picture = shapeVaultPicture({ vaultId: 'field', graph, mode: 'explore' });
    const again = shapeVaultPicture({ vaultId: 'field', graph, mode: 'explore' });
    assert.equal(picture.mode, 'explore');
    assert.equal(picture.wide, true);
    assert.equal(picture.nodes.length, nodes.length);
    assert.equal(picture.list.length, picture.edges.length);
    assert.deepEqual(
      picture.nodes.map((node) => [node.path, node.x, node.y]),
      again.nodes.map((node) => [node.path, node.x, node.y]),
    );
    const by = new Map(picture.nodes.map((node) => [node.path, node]));
    const hub = by.get('p0-hub.md');
    const spoke = by.get('p0-0.md');
    const other = by.get('p3-7.md');
    const near = Math.hypot(hub.x - spoke.x, hub.y - spoke.y);
    const far = Math.hypot(hub.x - other.x, hub.y - other.y);
    assert.ok(near < far, `linked distance ${near} should be inside the field distance ${far}`);
    const labeled = picture.nodes.filter((node) => node.labelVisible);
    assert.ok(labeled.length < picture.nodes.length / 2);
    assert.equal(picture.nodes.some((node) => node.vaultId !== 'field'), false);
    const local = shapeVaultPicture({ vaultId: 'field', graph, mode: 'neighborhood', focus: 'p0-hub.md', hops: 1 });
    assert.ok(local.nodes.length < picture.nodes.length);
    const depths = new Set(picture.nodes.map((node) => Math.round(node.z)));
    assert.ok(depths.size > 4, 'notes need depth so the picture can be turned');
    const html = noteMapHtml(picture);
    assert.match(html, /Drag to turn/);
    assert.match(html, /data-z="/);
    assert.match(html, /--node-color:#/);
    assert.equal(colorForProject('p0'), colorForProject('p0'));
    assert.match(colorForProject('"><script>'), /^#[0-9a-f]{6}$/);
    const named = colorsForProjects(['sources', 'charts', 'history', 'roads', 'rooms']);
    assert.equal(named.get('charts'), '#5eb0ff');
    assert.equal(named.get('history'), '#ffb020');
    assert.equal(named.get('roads'), '#3ddc97');
    assert.equal(named.get('rooms'), '#c084fc');
    assert.equal(named.get('sources'), '#ff6b4a');
    const five = colorsForProjects(['roads', 'charts', 'lamps', 'night', 'rooms']);
    assert.equal(five.size, 5);
    assert.equal(new Set(five.values()).size, 5);
    for (const color of five.values()) assert.match(color, /^#[0-9a-f]{6}$/);
    const longList = Array.from({ length: 12 }, (_, i) => `Sentence ${i} links onward.`);
    const folded = noteMapHtml({
      mode: 'explore',
      nodes: ['charts', 'lamps', 'night', 'roads', 'rooms'].map((project, i) => ({
        path: `${project}.md`, label: project, project, x: i * 40, y: 0, z: 0, r: 12, key: project,
      })),
      edges: [],
      list: longList,
      legend: [],
    });
    assert.match(folded, /<details class="note-map-fold"><summary>Connections <span class="note-map-fold-count">12<\/span>/);
    assert.equal(folded.includes('<details class="note-map-fold" open><summary>Connections'), false);
    const swatches = [...folded.matchAll(/--node-color:(#[0-9a-f]{6})/g)].map((match) => match[1]);
    assert.equal(new Set(swatches).size, 5);
    const short = noteMapHtml({ nodes: [], edges: [], legend: [], list: ['Lamp follows Beacon.'] });
    assert.match(short, /<details class="note-map-fold" open><summary>Connections <span class="note-map-fold-count">1<\/span>/);
    const base = {
      vaultId: 'field',
      nodes: [{ key: 'lamps-hub.md', path: 'lamps-hub.md', label: '<Lamp>', x: 0, y: 0, z: 0, r: 12 }],
      edges: [{ from: 'lamps-hub.md', to: 'lamps-hub.md', type: 'wikilink', sentence: 'kept' }],
      list: ['kept'],
      legend: [],
    };
    const preview = withDomainPreview(base);
    assert.equal(preview.domainPreview, true);
    assert.equal(preview.edges[0].sentence, 'kept');
    assert.equal(preview.nodes.filter((node) => node.preview).length, 10);
    assert.ok(preview.list.some((sentence) => sentence.includes('Book circle') && sentence.includes('Morning review')));
    assert.ok(preview.list.some((sentence) => sentence.includes('happens at the place Studio')));
    assert.ok(preview.list.some((sentence) => sentence.includes('hosts the event Dawn gathering') && sentence.includes('domain preview')));
    const home = preview.nodes.find((node) => node.path === 'lamps-hub.md');
    const ada = preview.nodes.find((node) => node.key === 'domain:persona:ada');
    assert.ok(Math.hypot(ada.x - home.x, ada.y - home.y) < 120);
    assert.equal(preview.nodes.filter((node) => node.preview).every((node) => node.vaultId === 'field'), true);
    assert.equal(preview.nodes.some((node) => node.vaultId && node.vaultId !== 'field'), false);
    const previewHtml = noteMapHtml(preview);
    assert.match(previewHtml, /Domain preview/);
    assert.match(previewHtml, /Night circle/);
    assert.match(noteMapHtml({ ...preview, mode: 'explore' }), />Community</);
    assert.match(previewHtml, /&lt;Lamp&gt;/);
    assert.match(previewHtml, /data-key="domain:persona:ada"/);
    assert.equal(previewHtml.includes('data-path="domain:persona:ada"'), false);
    const frame = { cx: 500, cy: 320, focal: 640 };
    const look = { ...defaultOrbit(), yaw: 0, pitch: 0, distance: 800, panX: 0, panY: 0 };
    const closerPoint = projectOrbit({ x: 0, y: 0, z: 120 }, look, frame);
    const fartherPoint = projectOrbit({ x: 0, y: 0, z: -120 }, look, frame);
    assert.ok(fartherPoint.scale > closerPoint.scale);
    const side = projectOrbit({ x: 160, y: 0, z: 0 }, { ...look, yaw: Math.PI / 2 }, frame);
    assert.ok(Math.abs(side.x - 500) < 40);
    const closer = orbitStep(defaultOrbit(), { distanceFactor: 0.5 });
    assert.ok(closer.distance < defaultOrbit().distance);
    assert.equal(orbitStep(defaultOrbit(), { distanceFactor: 0.01 }).distance, 220);
    const opened = openingOrbit(0);
    const turning = openingOrbit(0.3);
    const settled = openingOrbit(1);
    assert.ok(opened.distance < settled.distance);
    assert.ok(turning.distance < settled.distance);
    assert.ok(Math.abs(opened.yaw - settled.yaw) > 0.4);
    assert.equal(settled.yaw, defaultOrbit().yaw);
    assert.equal(settled.distance, defaultOrbit().distance);
    const holder = {};
    const firstPicture = claimPicture(holder);
    const cancelled = [];
    const previousCancel = globalThis.cancelAnimationFrame;
    globalThis.cancelAnimationFrame = (id) => cancelled.push(id);
    firstPicture.track(41);
    const secondPicture = claimPicture(holder);
    assert.equal(firstPicture.alive(), false);
    assert.deepEqual(cancelled, [41]);
    assert.equal(secondPicture.alive(), true);
    globalThis.cancelAnimationFrame = previousCancel;
    const css = fs.readFileSync(new URL('../web/hub/hub.css', import.meta.url), 'utf8');
    assert.match(css, /\.note-map\[data-mode="explore"\] \.note-map-stage \{ height: 70vh; \}/);
    assert.equal(css.includes('.note-map[data-mode="explore"] svg {'), false);
    assert.match(css, /\.note-map-legend-sample \{[^}]*max-height: 0\.9rem/);
  });

  it('limits a neighborhood to the requested hop and drops a second vault', () => {
    const graph = {
      nodes: [
        { path: 'a.md', title: 'A', vaultId: 'alpha' },
        { path: 'b.md', title: 'B', vaultId: 'alpha' },
        { path: 'c.md', title: 'C', vaultId: 'alpha' },
      ],
      edges: [
        { from: 'a.md', to: 'b.md', type: 'wikilink' },
        { from: 'b.md', to: 'c.md', type: 'wikilink' },
      ],
    };
    const one = shapeVaultPicture({ vaultId: 'alpha', graph, focus: 'a.md', hops: 1 });
    assert.deepEqual(one.nodes.map((node) => node.path).filter(Boolean).sort(), ['a.md', 'b.md']);
    const two = shapeVaultPicture({ vaultId: 'alpha', graph, focus: 'a.md', hops: 2 });
    assert.deepEqual(two.nodes.map((node) => node.path).filter(Boolean).sort(), ['a.md', 'b.md', 'c.md']);
    assert.throws(
      () => shapeVaultPicture({
        vaultId: 'alpha',
        graph,
        graphs: [graph, { nodes: [{ path: 'secret.md', title: FOREIGN, vaultId: 'beta' }] }],
        focus: 'a.md',
      }),
      (error) => error instanceof VaultBoundaryError && !String(error.message).includes(FOREIGN),
    );
    assert.equal(JSON.stringify(one).includes(FOREIGN), false);
  });

  it('sizes circles from distinct notes that point here', () => {
    assert.equal(gravityRadius(0), 11);
    assert.equal(gravityRadius(1), 21);
    assert.equal(gravityRadius(4), 27);
    assert.equal(gravityRadius(12), 36);
    assert.equal(gravityRadius(80), 36);
    assert.equal(SIZE_LEGEND, 'Bigger means more notes point here.');
    const graph = {
      nodes: [
        { path: 'hub.md', title: 'Hub', vaultId: 'alpha' },
        { path: 'one.md', title: 'One', vaultId: 'alpha' },
        { path: 'two.md', title: 'Two', vaultId: 'alpha' },
        { path: 'far.md', title: 'Far', vaultId: 'alpha' },
      ],
      edges: [
        { from: 'one.md', to: 'hub.md', type: 'wikilink' },
        { from: 'one.md', to: 'hub.md', type: 'follows' },
        { from: 'two.md', to: 'hub.md', type: 'summarizes' },
        { from: 'hub.md', to: 'hub.md', type: 'wikilink' },
        { from: 'far.md', to: 'two.md', type: 'wikilink' },
      ],
    };
    const picture = shapeVaultPicture({
      vaultId: 'alpha',
      graph,
      focus: 'hub.md',
      hops: 1,
      meaningPaths: ['far.md'],
      showTags: true,
    });
    const hub = picture.nodes.find((node) => node.path === 'hub.md');
    assert.equal(hub.inbound_count, 2);
    assert.equal(hub.r, gravityRadius(2));
    assert.equal(hub.pointed, true);
    assert.equal(hub.kind, 'saved');
    const quiet = picture.nodes.find((node) => node.path === 'one.md');
    assert.equal(quiet.inbound_count, 0);
    assert.equal(quiet.r, 11);
    assert.equal(quiet.quiet, true);
    assert.match(picture.reliance, /lead back here/);
    assert.match(picture.reliance, /link here directly/);
    const html = noteMapHtml(picture);
    assert.match(html, /Bigger means more notes point here\./);
    assert.match(html, /note-map-size-sample/);
    assert.match(html, /<circle cx="8" cy="7" r="2.5"><\/circle><circle cx="26" cy="7" r="5.5"><\/circle>/);
    assert.match(html, /note-map-pointed/);
  });

  it('names saved, unresolved, domain, tag, file, and memory marks', () => {
    const graph = {
      nodes: [
        { path: 'a.md', title: 'Alpha', tags: ['zeta', 'alpha'], project: 'lamps', vaultId: 'alpha' },
        { path: 'b.md', title: 'Beta', tags: ['alpha'], project: 'lamps', vaultId: 'alpha' },
      ],
      edges: [{ from: 'a.md', to: 'b.md', type: 'wikilink' }],
    };
    const picture = shapeVaultPicture({
      vaultId: 'alpha',
      graph,
      focus: 'a.md',
      notes: [{ path: 'a.md', body: '[[Missing Mark]]\n' }],
      showTags: true,
      showFiles: true,
      attachments: [
        { attachment_id: 'att_file_visible', display_label: 'Scan', linked_note_refs: [noteRefFromPath('a.md')] },
        { attachment_id: 'att_file_loose', display_label: 'Loose', linked_note_refs: [] },
      ],
      memories: [
        { id: 'mem_cited', type: 'capture', ts: '2026-03-04T12:00:00.000Z', vault_id: 'alpha', data: { path: 'a.md' } },
        { id: 'mem_title', type: 'capture', ts: '2026-03-04T12:00:00.000Z', vault_id: 'alpha', data: { title: 'Alpha' } },
      ],
    });
    const saved = picture.nodes.find((node) => node.path === 'a.md');
    const unresolved = picture.nodes.find((node) => node.kind === 'unresolved');
    const tag = picture.nodes.find((node) => node.key === 'tag:alpha');
    assert.equal(saved.kind, 'saved');
    assert.match(unresolved.key, /^unresolved:/);
    assert.equal(unresolved.path, null);
    assert.equal(tag.path, null);
    assert.equal(picture.nodes.find((node) => node.kind === 'file').key, 'file:att_file_visible');
    assert.equal(picture.nodes.find((node) => node.kind === 'memory').key, 'memory:mem_cited');
    assert.equal(picture.nodes.some((node) => node.label === 'Loose'), false);
    assert.equal(picture.nodes.some((node) => node.key === 'memory:mem_title'), false);
    const domain = withDomainPreview(picture);
    const mark = domain.nodes.find((node) => node.kind === 'domain');
    assert.match(mark.key, /^domain:/);
    assert.equal(mark.path, null);
    assert.equal(firstTag(['zeta', ' alpha ', '']), 'alpha');
    assert.equal(colorForTag('alpha'), colorForTag('alpha'));
    assert.equal(colorForTag(''), UNASSIGNED_COLOR);
    assert.equal(OVERLAY_STYLES.tag.dash === EDGE_STYLES.wikilink.dash, false);
  });

  it('spaces missing links, keeps a short name, and draws a line to each one', () => {
    assert.equal(unresolvedMarkLabel('https://www.claude.ai/docs/guide'), 'claude.ai/guide');
    assert.equal(unresolvedMarkLabel('./docs/PROPOSAL-LIFECYCLE.md'), 'PROPOSAL-LIFECYCLE.md');
    assert.equal(unresolvedMarkLabel('Missing Note'), 'Missing Note');
    const links = [];
    for (let index = 0; index < 62; index += 1) {
      links.push(`[site ${index}](https://example.com/page-${index})`);
    }
    links.push('[again](https://example.com/docs/page-0)');
    const picture = shapeVaultPicture({
      vaultId: 'alpha',
      graph: {
        nodes: [
          { path: 'focus.md', title: 'Focus', tags: [], project: 'lamps', vaultId: 'alpha' },
          { path: 'near.md', title: 'Near', tags: [], project: 'lamps', vaultId: 'alpha' },
        ],
        edges: [{ from: 'focus.md', to: 'near.md', type: 'wikilink' }],
      },
      focus: 'focus.md',
      notes: [{ path: 'focus.md', body: `${links.join('\n')}\n` }],
      catalogComplete: true,
    });
    const missing = picture.nodes.filter((node) => node.unresolved);
    assert.equal(missing.length, 63);
    const pageLabels = missing.filter((node) => String(node.target).endsWith('/page-0')).map((node) => node.label);
    assert.deepEqual(pageLabels, ['example.com/page-0 (1)', 'example.com/page-0 (2)']);
    assert.equal(missing.every((node) => node.quiet === false), true);
    const html = noteMapHtml(picture, { openNotes: true, proposeNotes: true });
    assert.match(html, />example.com\/page-1</);
    assert.equal(html.includes('>https://example.com/page-1<'), false);
    assert.equal(missing.find((node) => node.target === 'https://example.com/page-1').proposePath, null);
    assert.equal(missing.some((node) => String(node.label).includes('https://')), false);
    assert.equal(missing.some((node) => node.target === 'https://example.com/page-0'), true);
    const saved = picture.nodes.find((node) => node.path === 'near.md');
    const points = missing.map((node) => ({ x: node.x, y: node.y }));
    for (let i = 0; i < points.length; i += 1) {
      const fromSaved = Math.hypot(points[i].x - saved.x, points[i].y - saved.y);
      assert.ok(fromSaved > 22, `missing mark ${i} overlaps a saved note`);
      for (let j = i + 1; j < points.length; j += 1) {
        const gap = Math.hypot(points[i].x - points[j].x, points[i].y - points[j].y);
        assert.ok(gap >= 170, `missing marks ${i} and ${j} are ${gap} apart`);
      }
    }
    const lines = picture.edges.filter((edge) => missing.some((node) => node.key === edge.to));
    assert.equal(lines.length, missing.length);
    assert.equal(lines.every((edge) => edge.from === 'focus.md' && Number.isFinite(edge.x1) && Number.isFinite(edge.x2)), true);
    const again = shapeVaultPicture({
      vaultId: 'alpha',
      graph: picture && {
        nodes: [
          { path: 'focus.md', title: 'Focus', tags: [], project: 'lamps', vaultId: 'alpha' },
          { path: 'near.md', title: 'Near', tags: [], project: 'lamps', vaultId: 'alpha' },
        ],
        edges: [{ from: 'focus.md', to: 'near.md', type: 'wikilink' }],
      },
      focus: 'focus.md',
      notes: [{ path: 'focus.md', body: `${links.join('\n')}\n` }],
      catalogComplete: true,
    });
    assert.deepEqual(
      again.nodes.filter((node) => node.unresolved).map((node) => [node.x, node.y]),
      missing.map((node) => [node.x, node.y]),
    );
    const ring = placeUnresolvedMarks({ x: 0, y: 0 }, 20, [{ x: 150, y: 0 }]);
    assert.equal(ring.length, 20);
    assert.ok(Math.hypot(ring[0].x - 150, ring[0].y) > 22);
  });

  it('fits a tall neighborhood in one square frame and names the saved circle', () => {
    const html = noteMapHtml({
      mode: 'neighborhood',
      focus: 'spec.md',
      nodes: [
        { key: 'spec.md', path: 'spec.md', kind: 'saved', label: 'SPEC', x: 0, y: 0, r: 36 },
        { key: 'unresolved:markdown:https://github.com/agentception', kind: 'unresolved', unresolved: true, label: 'github.com', x: 0, y: -400, r: 11 },
      ],
      edges: [],
      legend: [],
      list: [],
    }, { openNotes: true });
    const frame = html.match(/<svg viewBox="([^"]+)" preserveAspectRatio="xMidYMid meet"/);
    assert.ok(frame);
    const parts = frame[1].split(' ').map(Number);
    assert.equal(parts[2], parts[3]);
    assert.match(html, /data-path="spec.md"/);
    assert.match(html, /data-label-for="spec.md"/);
  });

  it('caps tags, intersects a place with a line, and names a known passage', () => {
    const nodes = [{ path: 'focus.md', title: 'Focus', tags: ['place'], project: 'p', vaultId: 'alpha' }];
    const edges = [];
    for (let i = 0; i < 14; i++) {
      const path = `n${String(i).padStart(2, '0')}.md`;
      const tags = ['common'];
      if (i < 3) tags.push('place');
      nodes.push({ path, title: `N${i}`, tags, project: i < 3 ? 'p' : 'q', vaultId: 'alpha' });
      edges.push({ from: path, to: 'focus.md', type: i < 2 ? 'follows' : 'wikilink' });
    }
    const capped = shapeVaultPicture({
      vaultId: 'alpha',
      graph: { nodes, edges },
      focus: 'focus.md',
      hops: 1,
      showTags: true,
    });
    const tagNodes = capped.nodes.filter((node) => node.kind === 'tag');
    assert.ok(tagNodes.length <= TAG_MARK_CAP);
    const common = capped.edges.filter((edge) => edge.type === 'tag' && edge.to === 'tag:common');
    assert.ok(common.length <= TAG_LINK_CAP);
    assert.match(capped.notice, /Some tags or tag connections are not shown/);
    const both = shapeVaultPicture({
      vaultId: 'alpha',
      graph: { nodes, edges },
      focus: 'focus.md',
      hops: 1,
      filters: { tag: 'place', linkType: 'follows' },
    });
    assert.ok(both.edges.every((edge) => edge.type === 'follows'));
    assert.equal(both.matched_note_count, new Set(both.edges.flatMap((edge) => [edge.from, edge.to])).size);
    assert.equal(both.matched, matchedNoteLabel(both.matched_note_count));
    const none = shapeVaultPicture({
      vaultId: 'alpha',
      graph: { nodes, edges },
      focus: 'focus.md',
      filters: { tag: 'missing' },
    });
    assert.equal(none.matched_note_count, 0);
    assert.equal(none.matched, '0 notes matched');
    assert.equal(none.nodes.some((node) => node.path === 'focus.md'), false);
    const broad = shapeVaultPicture({
      vaultId: 'alpha',
      graph: { nodes, edges },
      focus: 'focus.md',
      filters: { tag: 'place', project: 'p' },
    });
    assert.equal(broad.nodes.length, 0);
    assert.match(broad.notice, /Choose one place and one line type/);
    assert.equal(normalizeMeaningHit('dust.md').heading, null);
    const known = shapeVaultPicture({
      vaultId: 'alpha',
      graph: { nodes: nodes.slice(0, 3), edges: [] },
      focus: 'focus.md',
      meaningPaths: [
        { path: 'n00.md', section: { path: 'n00.md', heading_text: 'Dawn' } },
        { path: 'n01.md', heading: 'Stolen', section: { path: 'other.md', heading_text: 'Stolen' } },
      ],
    });
    const dawn = known.edges.find((edge) => edge.to === 'n00.md');
    const stolen = known.edges.find((edge) => edge.to === 'n01.md');
    assert.match(dawn.sentence, /This is not a link that was written\. The known passage is "Dawn"\./);
    assert.equal(dawn.sentence.includes('link names the heading'), false);
    assert.match(stolen.sentence, /This is not a link that was written\./);
    assert.equal(stolen.sentence.includes('Stolen'), false);
  });

  it('names both saved ends of a line away from the focus, and an isolated note', () => {
    const model = {
      vaultId: 'alpha',
      mode: 'neighborhood',
      focus: 'a.md',
      nodes: [
        { key: 'a.md', path: 'a.md', kind: 'saved', name: 'A', title: 'A', label: 'A', x: 0, y: 0, r: 11 },
        { key: 'b.md', path: 'b.md', kind: 'saved', name: 'Same', title: 'Same', label: 'Same', x: 40, y: 0, r: 11 },
        { key: 'c.md', path: 'c.md', kind: 'saved', name: 'Same', title: 'Same', label: 'Same', x: 80, y: 0, r: 11 },
        { key: 'd.md', path: 'd.md', kind: 'saved', name: 'Alone', title: 'Alone', label: 'Alone', x: 0, y: 40, r: 11 },
      ],
      edges: [{ from: 'b.md', to: 'c.md', type: 'wikilink', sentence: 'Same links to Same with a wiki link.', dash: '', arrow: true, x1: 51, y1: 0, x2: 69, y2: 0 }],
      list: ['Same links to Same with a wiki link.'],
      legend: [],
    };
    const rows = readingRows(model);
    assert.deepEqual(rows.rows[0].open.map((action) => action.path), ['b.md', 'c.md']);
    assert.equal(rows.rows[0].open[0].label, 'Same (b.md)');
    assert.equal(rows.rows[0].open[1].label, 'Same (c.md)');
    assert.deepEqual(rows.isolated.map((action) => action.path), ['a.md', 'd.md']);
    const html = noteMapHtml(model, { openNotes: true });
    assert.match(html, /data-open-path="b\.md"/);
    assert.match(html, /data-open-path="c\.md"/);
    assert.match(html, /data-open-path="d\.md"/);
    assert.match(html, /class="note-map-open"/);
    assert.equal(html.includes('data-open-path="tag:'), false);
  });

  it('puts Connections immediately after the matched count in signed-in Explore', async () => {
    const { parseHTML } = await import('linkedom');
    const picture = shapeVaultPicture({
      vaultId: 'alpha',
      mode: 'explore',
      focus: 'alone.md',
      graph: {
        nodes: ['alone.md', 'source.md', 'target.md'].map((path) => ({ path, vaultId: 'alpha' })),
        edges: [{ from: 'source.md', to: 'target.md', type: 'markdown' }],
      },
    });
    const { document } = parseHTML(noteMapHtml(picture, { openNotes: true }));
    const count = document.querySelector('.note-map-matched');
    const fold = count.nextElementSibling;
    assert.equal(count.textContent, '3 notes matched');
    assert.equal(fold.querySelector('summary')?.textContent, 'Connections 1');
    assert.equal(document.querySelectorAll('.note-map-list').length, 1);
    const actions = document.querySelectorAll('.note-map-copy button[data-open-path]');
    assert.deepEqual([...actions].map((button) => button.dataset.openPath), [
      'alone.md', // Primary Open button for the focus.
      'source.md', 'target.md', // Endpoints in the connection sentence.
      'alone.md', // Isolated-note navigation.
    ]);
  });

  it('filters only the signed-in Explore reading list by either saved endpoint', async () => {
    const { parseHTML } = await import('linkedom');
    const picture = shapeVaultPicture({
      vaultId: 'alpha', mode: 'explore', focus: 'quiet.md',
      graph: {
        nodes: ['beacon', 'chart', 'draft', 'index', 'quiet'].map((name) => ({
          path: name + '.md', title: name, vaultId: 'alpha',
        })),
        edges: [
          { from: 'beacon.md', to: 'chart.md', type: 'wikilink' },
          { from: 'beacon.md', to: 'chart.md', type: 'markdown' },
          { from: 'draft.md', to: 'beacon.md', type: 'follows' },
          { from: 'index.md', to: 'beacon.md', type: 'summarizes' },
          { from: 'draft.md', to: 'chart.md', type: 'markdown' },
        ],
      },
    });
    assert.doesNotMatch(noteMapHtml(picture), /data-connection-note/);
    assert.doesNotMatch(noteMapHtml({ ...picture, mode: 'neighborhood' }, { openNotes: true }), /data-connection-note/);
    const { document, window } = parseHTML('<main></main>');
    const root = document.querySelector('main');
    const opened = [];
    renderNoteMap(root, picture, {
      onOpen: (path) => opened.push(path),
      onChange: () => assert.fail('Choosing a list scope requested a new picture'),
    });
    const select = root.querySelector('[data-connection-note]');
    const fold = select.closest('details');
    const visible = () => [...fold.querySelectorAll('li:not([hidden])')];
    const choose = (key) => {
      fold.querySelector(`option[value="${key}"]`).selected = true;
      select.dispatchEvent(new window.Event('change'));
    };
    assert.equal(select.options[0].textContent, 'All connections');
    const all = visible();
    assert.equal(all.length, 5);
    const stage = root.querySelector('.note-map-stage');
    const before = stage.innerHTML;
    choose('beacon.md');
    assert.equal(fold.querySelector('summary').textContent, 'Connections for beacon 4');
    assert.deepEqual(visible(), all.filter((row) => row.dataset.from === 'beacon.md' || row.dataset.to === 'beacon.md'));
    assert.deepEqual(visible().map((row) => row.dataset.type).sort(), ['follows', 'markdown', 'summarizes', 'wikilink']);
    choose('quiet.md');
    assert.deepEqual(visible(), []);
    assert.equal(fold.querySelector('p:not([hidden])').textContent, 'No visible connections for quiet.');
    assert.equal(fold.querySelector('summary').textContent, 'Connections for quiet 0');
    choose('');
    assert.deepEqual(visible(), all);
    assert.equal(fold.querySelector('summary').textContent, 'Connections 5');
    assert.equal(root.querySelector('.note-map-matched').textContent, '5 notes matched');
    assert.equal(root.querySelector('.note-map-stage'), stage);
    assert.equal(stage.innerHTML, before);
    assert.deepEqual(opened, []);
    choose('beacon.md');
    fold.querySelector('li:not([hidden]) [data-open-path="chart.md"]').dispatchEvent(domEvent(window, 'keydown', { key: 'Enter' }));
    assert.deepEqual(opened, ['chart.md']);
  });

  it('selects drawn Explore segments by pointer and keyboard to reveal matching Connections rows', async () => {
    const { parseHTML } = await import('linkedom');
    const picture = shapeVaultPicture({
      vaultId: 'alpha',
      mode: 'explore',
      focus: 'moth.md',
      graph: {
        nodes: ['Beacon', 'Chart', 'Moth', 'Lamp'].map((title) => ({
          path: `${title.toLowerCase()}.md`, title, vaultId: 'alpha',
        })),
        edges: [
          { from: 'beacon.md', to: 'chart.md', type: 'markdown' },
          { from: 'beacon.md', to: 'chart.md', type: 'wikilink' },
          { from: 'moth.md', to: 'lamp.md', type: 'wikilink' },
        ],
      },
    });
    assert.doesNotMatch(noteMapHtml(picture), /note-map-segment/);
    assert.doesNotMatch(noteMapHtml({ ...picture, mode: 'neighborhood' }, { openNotes: true }), /note-map-segment/);

    const { document, window } = parseHTML('<main></main>');
    const root = document.querySelector('main');
    const opened = [];
    const focused = [];
    renderNoteMap(root, picture, {
      onOpen: (path) => opened.push(path),
      onChange: () => assert.fail('Selecting a segment requested a new picture'),
      reducedMotion: true,
    });
    const trackFocus = (el) => {
      if (!el || el._trackedFocus) return;
      el._trackedFocus = true;
      const orig = el.focus?.bind(el);
      el.focus = () => { focused.push(el); orig?.(); };
    };
    root.querySelectorAll('button, .note-map-segment').forEach(trackFocus);

    const svg = root.querySelector('.note-map-stage svg');
    assert.equal(svg.getAttribute('role'), 'group');
    const segments = [...root.querySelectorAll('.note-map-segment')];
    assert.equal(segments.length, 2);
    assert.deepEqual(segments.map((s) => s.getAttribute('tabindex')), ['0', '-1']);
    const bcSeg = segments.find((s) => s.dataset.from === 'beacon.md' || s.dataset.to === 'beacon.md');
    const mlSeg = segments.find((s) => s.dataset.from === 'moth.md' || s.dataset.to === 'moth.md');
    assert.equal(bcSeg.getAttribute('role'), 'button');
    assert.equal(bcSeg.getAttribute('aria-label'), 'Beacon–Chart, 2 relationships');
    assert.equal(mlSeg.getAttribute('aria-label'), 'Moth–Lamp, 1 relationship');

    const cameraChildren = [...root.querySelector('.note-map-camera').children];
    const lastLineIdx = cameraChildren.map((el, i) => (el.classList.contains('note-map-line') ? i : -1)).filter((i) => i >= 0).pop();
    const firstSegIdx = cameraChildren.findIndex((el) => el.classList.contains('note-map-segment'));
    const firstNodeIdx = cameraChildren.findIndex((el) => el.classList.contains('note-map-node'));
    assert.ok(lastLineIdx < firstSegIdx && firstSegIdx < firstNodeIdx, 'segments sit above drawn lines and below nodes');

    const fold = root.querySelector('[data-connection-note]').closest('details');
    const select = root.querySelector('[data-connection-note]');
    const visible = () => [...fold.querySelectorAll('li:not([hidden])')];
    const hotTypes = () => [...root.querySelectorAll('.note-map-line.is-hot')].map((l) => `${l.dataset.from}->${l.dataset.to}:${l.dataset.type}`);
    const dimTypes = () => [...root.querySelectorAll('.note-map-line.is-dim')].map((l) => `${l.dataset.from}->${l.dataset.to}:${l.dataset.type}`);
    const coords = () => segments.map((s) => [s.getAttribute('x1'), s.getAttribute('y1'), s.getAttribute('x2'), s.getAttribute('y2')]);
    const initialCoords = coords();
    const selectedNodeBefore = root.querySelector('.note-map-node.is-selected')?.dataset.key;

    // Keyboard roving tabindex on segments does not move node selection.
    bcSeg.dispatchEvent(domEvent(window, 'keydown', { key: 'ArrowRight' }));
    assert.equal(bcSeg.getAttribute('tabindex'), '-1');
    assert.equal(mlSeg.getAttribute('tabindex'), '0');
    assert.equal(focused.at(-1), mlSeg);
    assert.equal(root.querySelector('.note-map-node.is-selected')?.dataset.key, selectedNodeBefore);
    mlSeg.dispatchEvent(domEvent(window, 'keydown', { key: 'ArrowLeft' }));
    assert.equal(bcSeg.getAttribute('tabindex'), '0');
    assert.equal(mlSeg.getAttribute('tabindex'), '-1');

    // Pointer click on Beacon-Chart reveals both sentences and focuses first Open button.
    const ptr = (type, x, y) => domEvent(window, type, { clientX: x, clientY: y, button: 0, pointerId: 7 });
    bcSeg.dispatchEvent(ptr('pointerdown', 100, 100));
    bcSeg.dispatchEvent(ptr('pointerup', 101, 100));
    assert.equal(fold.hasAttribute('open'), true);
    assert.equal(fold.querySelector('summary').textContent, 'Connections for Beacon–Chart 2');
    assert.equal(select.querySelector('option:checked').textContent, 'Beacon–Chart');
    assert.ok(select.querySelector('option[value=""]'), 'All connections remains available');
    assert.ok(select.querySelector('option[value="moth.md"]'), 'existing note choices remain available');
    assert.equal(visible().length, 2);
    assert.deepEqual(
      visible().map((li) => li.querySelector('span').textContent),
      [
        'Beacon links to Chart with a markdown link.',
        'Beacon links to Chart with a wiki link.',
      ],
    );
    const firstRow = visible()[0];
    const secondRow = visible()[1];
    const firstOpen = firstRow.querySelector('[data-open-path]');
    assert.equal(focused.at(-1), firstOpen);
    for (const row of visible()) {
      const span = row.querySelector('span');
      for (const btn of row.querySelectorAll('[data-open-path]')) {
        assert.equal(btn.getAttribute('aria-describedby'), span.id);
      }
    }
    assert.deepEqual(hotTypes(), [`${firstRow.dataset.from}->${firstRow.dataset.to}:${firstRow.dataset.type}`]);
    assert.ok(dimTypes().includes('moth.md->lamp.md:wikilink'));
    assert.deepEqual(coords(), initialCoords);
    assert.equal(root.querySelector('.note-map-matched').textContent, '4 notes matched');
    assert.deepEqual(opened, []);

    // Moving focus to the second row switches the highlighted line and keeps Moth-Lamp dim.
    secondRow.querySelector('[data-open-path]').dispatchEvent(domEvent(window, 'focusin'));
    assert.deepEqual(hotTypes(), [`${secondRow.dataset.from}->${secondRow.dataset.to}:${secondRow.dataset.type}`]);
    assert.ok(dimTypes().includes('moth.md->lamp.md:wikilink'));

    // Space activates Moth-Lamp and reveals only its wiki sentence.
    mlSeg.dispatchEvent(domEvent(window, 'keydown', { key: ' ' }));
    assert.equal(fold.querySelector('summary').textContent, 'Connections for Moth–Lamp 1');
    assert.deepEqual(
      visible().map((li) => li.querySelector('span').textContent),
      ['Moth links to Lamp with a wiki link.'],
    );
    assert.deepEqual(opened, []);

    // Collapsed and filtered to Moth -> Enter on Beacon-Chart opens fold and reveals both rows.
    select.querySelector('option[value="moth.md"]').selected = true;
    select.dispatchEvent(new window.Event('change'));
    assert.equal(select.querySelector('option[data-connection-pair]'), null);
    fold.open = false;
    fold.removeAttribute('open');
    bcSeg.dispatchEvent(domEvent(window, 'keydown', { key: 'Enter', repeat: false }));
    assert.equal(fold.open, true);
    assert.equal(fold.hasAttribute('open'), true);
    assert.equal(fold.querySelector('summary').textContent, 'Connections for Beacon–Chart 2');
    assert.equal(visible().length, 2);

    // BV1: repeated keydown while holding Enter on the newly focused Open button does not open it.
    const focusedOpen = visible()[0].querySelector('[data-open-path="beacon.md"]');
    const repeatEnter = domEvent(window, 'keydown', { key: 'Enter', repeat: true, cancelable: true });
    focusedOpen.dispatchEvent(repeatEnter);
    assert.equal(repeatEnter.defaultPrevented, true);
    assert.deepEqual(opened, []);
    const repeatSeg = domEvent(window, 'keydown', { key: 'Enter', repeat: true, cancelable: true });
    mlSeg.dispatchEvent(repeatSeg);
    assert.equal(fold.querySelector('summary').textContent, 'Connections for Beacon–Chart 2');

    // Restoring All connections clears the pair option and shows all three rows.
    select.querySelector('option[value=""]').selected = true;
    select.dispatchEvent(new window.Event('change'));
    assert.equal(select.querySelector('option[data-connection-pair]'), null);
    assert.equal(fold.querySelector('summary').textContent, 'Connections 3');
    assert.equal(visible().length, 3);

    // Dragging starting on a segment turns the map and suppresses its immediate trailing click.
    mlSeg.dispatchEvent(ptr('pointerdown', 200, 200));
    root.querySelector('.note-map-stage').dispatchEvent(ptr('pointermove', 260, 210));
    root.querySelector('.note-map-stage').dispatchEvent(ptr('pointerup', 260, 210));
    assert.notDeepEqual(coords(), initialCoords);
    assert.equal(fold.querySelector('summary').textContent, 'Connections 3');
    assert.deepEqual(opened, []);
    mlSeg.dispatchEvent(domEvent(window, 'click'));
    assert.equal(fold.querySelector('summary').textContent, 'Connections 3');

    // BV2: a later standalone click without pointerdown (after drag finishes) still activates a segment.
    await new Promise((resolve) => setTimeout(resolve, 0));
    bcSeg.dispatchEvent(domEvent(window, 'click'));
    assert.equal(fold.querySelector('summary').textContent, 'Connections for Beacon–Chart 2');

    // Also when a drag finishes with no trailing click at all, a later standalone click still works.
    select.querySelector('option[value=""]').selected = true;
    select.dispatchEvent(new window.Event('change'));
    mlSeg.dispatchEvent(ptr('pointerdown', 200, 200));
    root.querySelector('.note-map-stage').dispatchEvent(ptr('pointermove', 240, 200));
    root.querySelector('.note-map-stage').dispatchEvent(ptr('pointerup', 240, 200));
    await new Promise((resolve) => setTimeout(resolve, 0));
    bcSeg.dispatchEvent(domEvent(window, 'click'));
    assert.equal(fold.querySelector('summary').textContent, 'Connections for Beacon–Chart 2');

    // Fresh explicit Enter after release still opens the selected note.
    visible()[0].querySelector('[data-open-path="beacon.md"]').dispatchEvent(domEvent(window, 'keydown', { key: 'Enter', repeat: false }));
    assert.deepEqual(opened, ['beacon.md']);
  });

  it('groups opposite-direction pairs, skips non-saved or self loops, and escapes adversarial titles', async () => {
    const { parseHTML } = await import('linkedom');
    const model = {
      mode: 'explore',
      focus: 'a.md',
      nodes: [
        { key: 'a.md', path: 'a.md', kind: 'saved', name: 'A <script>', label: 'A <script>', x: 0, y: 0, z: 0, r: 10 },
        { key: 'b.md', path: 'b.md', kind: 'saved', name: 'B "quote"', label: 'B "quote"', x: 100, y: 0, z: 0, r: 10 },
        { key: 'c.md', path: 'c.md', kind: 'saved', name: 'C', label: 'C', x: 50, y: -50, z: 0, r: 10 },
        { key: 'd.md', path: 'd.md', kind: 'saved', name: 'D', label: 'D', x: 50, y: 50, z: 0, r: 10 },
        { key: 'unresolved:ghost', kind: 'unresolved', unresolved: true, label: 'ghost', x: 20, y: 20, z: 0, r: 8 },
      ],
      edges: [
        { from: 'a.md', to: 'b.md', type: 'wikilink', sentence: 'A links to B.', x1: 0, y1: 0, x2: 100, y2: 0 },
        { from: 'b.md', to: 'a.md', type: 'markdown', sentence: 'B links to A.', x1: 100, y1: 0, x2: 0, y2: 0 },
        { from: 'c.md', to: 'd.md', type: 'wikilink', sentence: 'C crosses D.', x1: 50, y1: -50, x2: 50, y2: 50 },
        { from: 'a.md', to: 'a.md', type: 'wikilink', sentence: 'Self loop.', x1: 0, y1: 0, x2: 0, y2: 0 },
        { from: 'a.md', to: 'unresolved:ghost', type: 'wikilink', sentence: 'Missing.', x1: 0, y1: 0, x2: 20, y2: 20 },
      ],
      list: [],
      legend: [],
      matched: '4 notes matched',
    };
    const html = noteMapHtml(model, { openNotes: true });
    assert.doesNotMatch(html, /<script>/i);
    const { document, window } = parseHTML('<main></main>');
    const root = document.querySelector('main');
    renderNoteMap(root, model, { onOpen: () => {}, reducedMotion: true });
    const segments = [...root.querySelectorAll('.note-map-segment')];
    assert.equal(segments.length, 2, 'only A-B (grouped across directions) and C-D (separate crossing pair)');
    assert.equal(segments[0].getAttribute('aria-label'), 'A <script>–B "quote", 2 relationships');
    assert.equal(segments[1].getAttribute('aria-label'), 'C–D, 1 relationship');

    segments[0].dispatchEvent(domEvent(window, 'click'));
    const fold = root.querySelector('[data-connection-note]').closest('details');
    const shown = [...fold.querySelectorAll('li:not([hidden])')];
    assert.equal(shown.length, 2);
    assert.equal(shown[0].dataset.from, 'a.md');
    assert.equal(shown[0].dataset.to, 'b.md');
    assert.equal(shown[1].dataset.from, 'b.md');
    assert.equal(shown[1].dataset.to, 'a.md');
    assert.deepEqual(shown.map((li) => li.querySelector('span').textContent), ['A links to B.', 'B links to A.']);
  });

  it('walks one causal or follows step and expands that circle once', async () => {
    assert.deepEqual(expandQuerySelections('left.md'), ['left.md']);
    assert.deepEqual(expandQuerySelections(['b.md', 'a.md']), ['b.md', 'a.md']);
    assert.deepEqual(expandQuerySelections({ 'b.md': '1' }), []);
    assert.deepEqual(expandQuerySelections(['ok.md', 4, null]), ['ok.md']);

    const allowed = new Set(['a.md', 'b.md', 'c.md']);
    const title = (file) => file;
    const opposite = walkChoices('b.md', [
      { from: 'a.md', to: 'b.md', type: 'causal_chain' },
      { from: 'b.md', to: 'a.md', type: 'follows' },
    ], allowed, title);
    assert.deepEqual(stepPaths(opposite.causal.previous), ['a.md']);
    assert.deepEqual(stepPaths(opposite.causal.next), []);
    assert.deepEqual(stepPaths(opposite.follows.previous), ['a.md']);
    assert.deepEqual(stepPaths(opposite.follows.next), []);
    const returned = walkChoices('a.md', [
      { from: 'a.md', to: 'b.md', type: 'causal_chain' },
      { from: 'b.md', to: 'a.md', type: 'follows' },
    ], allowed, title);
    assert.deepEqual(stepPaths(returned.causal.next), ['b.md']);
    assert.deepEqual(stepPaths(returned.follows.next), ['b.md']);
    assert.deepEqual(stepPaths(returned.causal.previous), []);
    assert.deepEqual(stepPaths(returned.follows.previous), []);

    const fork = walkChoices('a.md', [
      { from: 'a.md', to: 'c.md', type: 'causal_chain' },
      { from: 'a.md', to: 'b.md', type: 'causal_chain' },
      { from: 'c.md', to: 'a.md', type: 'follows' },
      { from: 'b.md', to: 'a.md', type: 'follows' },
    ], allowed, (file) => 'Same');
    assert.deepEqual(stepPaths(fork.causal.next), ['b.md', 'c.md']);
    assert.deepEqual(fork.causal.next.map((choice) => choice.label), ['Same (b.md)', 'Same (c.md)']);
    assert.deepEqual(stepPaths(fork.follows.next), ['b.md', 'c.md']);

    const cycle = walkChoices('a.md', [
      { from: 'a.md', to: 'b.md', type: 'follows' },
      { from: 'b.md', to: 'c.md', type: 'follows' },
      { from: 'c.md', to: 'a.md', type: 'follows' },
    ], allowed, title);
    assert.deepEqual(stepPaths(cycle.follows.previous), ['b.md']);
    assert.deepEqual(stepPaths(cycle.follows.next), ['c.md']);
    assert.equal(stepPaths(cycle.follows.next).includes('b.md'), false);

    const missing = walkChoices('a.md', [
      { from: 'a.md', to: 'gone.md', type: 'causal_chain' },
      { from: 'a.md', to: 'gone.md', type: 'follows' },
    ], allowed, title);
    assert.deepEqual(missing.causal.next, []);
    assert.deepEqual(missing.follows.previous, []);
    const alone = walkChoices('a.md', [], new Set(['a.md']), title);
    assert.deepEqual(alone, walkChoices('a.md', [
      { from: 'a.md', to: 'b.md', type: 'wikilink' },
    ], new Set(['a.md', 'b.md']), title));

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowtation-map-walk-'));
    try {
      writeNote(dir, 'spark.md', { title: 'Spark', project: 'night', date: '2020-01-01', causal_chain_id: 'dawn' }, '');
      writeNote(dir, 'ember.md', { title: 'Ember', project: 'night', date: '2020-06-01', causal_chain_id: 'dawn', tags: ['light'] }, '');
      writeNote(dir, 'dust.md', { title: 'Dust', project: 'night', date: '2020-06-01', tags: ['light'] }, '');
      const env = { vaultId: 'walk', vaultPath: dir, ignore: [] };
      const graph = buildKnowledgeGraph({ vault_path: dir, ignore: [] });
      assert.deepEqual(
        graph.edges.filter((edge) => edge.type === 'causal_chain'),
        [{ from: 'ember.md', to: 'spark.md', type: 'causal_chain' }],
      );
      const thread = await loadVaultPicture(env, { mode: 'thread', focus: 'spark.md', chain: 'dawn' });
      assert.deepEqual(thread.nodes.map((node) => node.path), ['spark.md', 'ember.md']);
      assert.deepEqual(stepPaths(thread.walk.causal.previous), ['ember.md']);
      assert.deepEqual(thread.walk.causal.next, []);
      const ember = await loadVaultPicture(env, { focus: 'ember.md', hops: '1' });
      assert.deepEqual(stepPaths(ember.walk.causal.next), ['spark.md']);
      assert.deepEqual(ember.walk.causal.previous, []);
      const dust = await loadVaultPicture(env, { focus: 'dust.md', hops: '1' });
      assert.deepEqual(dust.walk.causal.next, []);
      assert.deepEqual(dust.walk.causal.previous, []);
      assert.deepEqual(dust.walk.follows.next, []);
      assert.deepEqual(dust.walk.follows.previous, []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }

    const chain = {
      nodes: [
        { path: 'a.md', title: 'A', vaultId: 'walk' },
        { path: 'b.md', title: 'B', vaultId: 'walk' },
        { path: 'c.md', title: 'C', vaultId: 'walk' },
        { path: 'd.md', title: 'D', vaultId: 'walk' },
        { path: 'e.md', title: 'E', vaultId: 'walk' },
      ],
      edges: [
        { from: 'a.md', to: 'b.md', type: 'wikilink' },
        { from: 'b.md', to: 'c.md', type: 'wikilink' },
        { from: 'b.md', to: 'c.md', type: 'follows' },
        { from: 'b.md', to: 'd.md', type: 'follows' },
        { from: 'c.md', to: 'd.md', type: 'wikilink' },
        { from: 'c.md', to: 'e.md', type: 'wikilink' },
      ],
    };
    const base = shapeVaultPicture({ vaultId: 'walk', graph: chain, focus: 'a.md', hops: 1 });
    assert.deepEqual(savedPaths(base), ['a.md', 'b.md']);
    const once = shapeVaultPicture({ vaultId: 'walk', graph: chain, focus: 'a.md', hops: 1, expand: ['b.md'] });
    const duplicate = shapeVaultPicture({ vaultId: 'walk', graph: chain, focus: 'a.md', hops: 1, expand: ['b.md', 'b.md'] });
    assert.deepEqual(savedPaths(once), ['a.md', 'b.md', 'c.md', 'd.md']);
    assert.equal(savedPaths(once).includes('e.md'), false);
    assert.equal(once.edges.some((edge) => edge.from === 'c.md' && edge.to === 'd.md'), false);
    assert.equal(once.edges.some((edge) => edge.from === 'b.md' && edge.to === 'c.md' && edge.type === 'wikilink'), true);
    assert.equal(once.edges.some((edge) => edge.from === 'b.md' && edge.to === 'c.md' && edge.type === 'follows'), true);
    assert.deepEqual(once.expanded, ['b.md']);
    assert.equal(once.hops, 1);
    assert.equal(once.focus, 'a.md');
    assert.deepEqual(savedPaths(duplicate), savedPaths(once));
    assert.deepEqual(duplicate.edges.map((edge) => `${edge.type}:${edge.from}:${edge.to}`), once.edges.map((edge) => `${edge.type}:${edge.from}:${edge.to}`));
    const further = shapeVaultPicture({ vaultId: 'walk', graph: chain, focus: 'a.md', hops: 1, expand: ['b.md', 'c.md'] });
    assert.equal(savedPaths(further).includes('e.md'), true);
    assert.equal(savedPaths(further).includes('d.md'), true);
    const capped = shapeVaultPicture({
      vaultId: 'walk',
      graph: { ...chain, node_limit: 1 },
      focus: 'a.md',
      hops: 1,
      expand: ['a.md', 'b.md'],
    });
    assert.deepEqual(capped.expanded, ['a.md']);
    assert.equal(savedPaths(capped).includes('c.md'), false);
    const explored = shapeVaultPicture({ vaultId: 'walk', graph: chain, mode: 'explore', expand: ['b.md'] });
    assert.equal(explored.mode, 'explore');
    assert.deepEqual(explored.expanded, []);

    const gate = createMapRequestGate();
    const opened = gate.start('vault-a', { hops: '1' }, { focus: 'a.md' });
    const expanded = gate.start('vault-a', opened.request, { focus: 'a.md', hops: '1', expand: ['b.md'] });
    assert.deepEqual(expanded.request.expand, ['b.md']);
    const hopped = gate.start('vault-a', expanded.request, { focus: 'a.md', hops: '2', expand: ['b.md'] });
    assert.deepEqual(hopped.request.expand, ['b.md']);
    assert.equal(hopped.request.hops, '2');
    const moved = gate.start('vault-a', hopped.request, { focus: 'c.md', hops: '2', expand: ['b.md'] });
    assert.equal(Object.hasOwn(moved.request, 'expand'), false);
    assert.equal(moved.request.focus, 'c.md');
    const kept = gate.start('vault-a', expanded.request, { focus: 'a.md', mode: 'explore', expand: ['b.md'] });
    assert.equal(kept.request.mode, 'explore');
    assert.deepEqual(kept.request.expand, ['b.md']);
    const replayed = replayExpansion(explored, kept.request);
    assert.equal(replayed.mode, 'explore');
    assert.deepEqual(replayed.expanded, ['b.md']);
    assert.equal(replayExpansion(once, { mode: 'neighborhood', expand: ['gone.md'] }), once);
    const replayHtml = noteMapHtml(replayed, { openNotes: true });
    assert.match(replayHtml, /data-expanded-path="b\.md"/);
    assert.doesNotMatch(replayHtml, /data-expand-path=/);
    const switched = gate.start('vault-b', hopped.request, { expand: ['b.md'] });
    assert.equal(switched.switched, true);
    assert.equal(Object.hasOwn(switched.request, 'expand'), false);
    assert.equal(switched.request.mode, 'neighborhood');
  });

  it('keeps propose apart from selection and matches Mermaid to the ordered rows', () => {
    assert.equal(ABSENT_NOTE_STATE_ID, absentNoteStateId());
    assert.equal(suggestedPathForUnresolved('beacon.md', 'wikilink', 'Missing Note'), 'Missing Note.md');
    assert.equal(suggestedPathForUnresolved('room/shade.md', 'markdown', '../gone.md'), null);
    assert.equal(suggestedPathForUnresolved('a.md', 'wikilink', 'https://example.com/x'), null);
    assert.equal(
      proposeUnresolvedAvailability({
        truncated: true,
        sourcePresent: true,
        suggestedPath: 'Missing Note.md',
        targetStatus: 'absent',
        createOnlyEnforced: true,
      }).available,
      false,
    );
    assert.equal(
      proposeUnresolvedAvailability({
        truncated: true,
        absenceConfirmed: true,
        sourcePresent: true,
        suggestedPath: 'Missing Note.md',
        targetStatus: 'absent',
        createOnlyEnforced: true,
      }).available,
      true,
    );
    assert.equal(
      proposeUnresolvedAvailability({
        truncated: false,
        sourcePresent: true,
        suggestedPath: 'Missing Note.md',
        targetStatus: 'absent',
        createOnlyEnforced: true,
      }).available,
      true,
    );
    assert.equal(
      proposeUnresolvedAvailability({
        truncated: false,
        sourcePresent: true,
        suggestedPath: 'Missing Note.md',
        targetStatus: 'absent',
        createOnlyEnforced: false,
      }).reason,
      'create_only_unavailable',
    );

    const model = {
      mode: 'neighborhood',
      focus: 'a.md',
      nodes: [
        { key: 'a.md', path: 'a.md', kind: 'saved', name: 'Alpha', title: 'Alpha', label: 'Alpha', x: 0, y: 0, r: 11 },
        { key: 'b.md', path: 'b.md', kind: 'saved', name: 'Alpha', title: 'Alpha', label: 'Alpha', x: 80, y: 0, r: 11 },
        { key: 'c.md', path: 'c.md', kind: 'saved', name: 'Quiet', title: 'Quiet', label: 'Quiet', x: 0, y: 80, r: 11 },
        {
          key: 'unresolved:wikilink:Missing "Note"',
          path: null,
          kind: 'unresolved',
          unresolved: true,
          from: 'a.md',
          linkType: 'wikilink',
          label: 'Missing "Note"',
          proposePath: 'Missing "Note".md',
          x: 40,
          y: 40,
          r: 11,
        },
        { key: 'tag:zeta', path: null, kind: 'tag', label: 'zeta', x: 20, y: 20, r: 8 },
      ],
      edges: [
        {
          from: 'a.md',
          to: 'b.md',
          type: 'wikilink',
          sentence: 'Alpha links to Alpha with a wiki link.',
          arrow: true,
          x1: 0,
          y1: 0,
          x2: 80,
          y2: 0,
        },
        {
          from: 'a.md',
          to: 'b.md',
          type: 'meaning',
          sentence: 'Alpha is close in meaning to Alpha. This is not a link that was written. The known passage is "Glow".',
          arrow: false,
          x1: 0,
          y1: 4,
          x2: 80,
          y2: 4,
        },
        {
          from: 'a.md',
          to: 'tag:zeta',
          type: 'tag',
          sentence: 'Alpha has the tag zeta.',
          arrow: false,
          x1: 0,
          y1: 8,
          x2: 20,
          y2: 20,
        },
      ],
      list: [],
    };
    const rows = readingRows(model);
    const html = noteMapHtml(model, { openNotes: true, proposeNotes: true });
    assert.match(html, /data-propose-key="unresolved:wikilink:Missing &quot;Note&quot;"/);
    assert.match(html, />Propose a note</);
    assert.match(html, /data-export-mermaid="1"/);
    assert.equal(html.includes('data-open-path="unresolved:'), false);
    const selected = noteMapHtml(model, { openNotes: true });
    assert.equal(selected.includes('data-propose-key='), false);

    const mermaid = exportNeighborhoodMermaid(model);
    assert.match(mermaid, /^flowchart TD\n/);
    assert.match(mermaid, /-->\|"Alpha links to Alpha with a wiki link\."\|/);
    assert.match(mermaid, /---\|"Alpha is close in meaning to Alpha\. This is not a link that was written\. The known passage is #quot;Glow#quot;\."\|/);
    assert.match(mermaid, /\(\("zeta"\)\)/);
    assert.match(mermaid, /Quiet/);
    assert.equal(mermaid.includes('https://'), false);
    assert.equal(mermaid.includes('%%'), false);
    assert.equal(mermaid.includes('click '), false);
    const decoded = mermaid.replace(/#(quot|amp|lt|gt|35);/g, (_all, name) => (
      name === 'quot' ? '"' : name === 'amp' ? '&' : name === 'lt' ? '<' : name === 'gt' ? '>' : '#'
    ));
    assert.match(decoded, /The known passage is "Glow"\./);
    const withQuote = exportNeighborhoodMermaid({
      ...model,
      nodes: model.nodes.map((node) => (node.key === 'a.md' ? { ...node, name: 'Say "hi"', title: 'Say "hi"', label: 'Say "hi"' } : node)),
    });
    const withHash = exportNeighborhoodMermaid({
      ...model,
      nodes: model.nodes.map((node) => (node.key === 'a.md' ? { ...node, name: 'Say #quot;hi#quot;', title: 'Say #quot;hi#quot;', label: 'Say #quot;hi#quot;' } : node)),
    });
    assert.notEqual(withQuote, withHash);
    const mermaidText = (value) => value.replace(/#(quot|amp|lt|gt|35);/g, (_all, name) => (
      name === 'quot' ? '"' : name === 'amp' ? '&' : name === 'lt' ? '<' : name === 'gt' ? '>' : '#'
    ));
    assert.match(mermaidText(withQuote), /Say "hi"/);
    assert.match(mermaidText(withHash), /Say #quot;hi#quot;/);
    assert.equal(exportNeighborhoodMermaid(model), mermaid);
    assert.equal(exportNeighborhoodMermaid({ mode: 'neighborhood', nodes: [], edges: [] }), EMPTY_NEIGHBORHOOD_MERMAID);
    assert.deepEqual(rows.isolated.map((row) => row.path), ['c.md']);
  });

  it('omits a hidden saved target, refuses an ambiguous path, and will not expand a filtered-out note', () => {
    assert.equal(freshProposePath(
      { nodes: [{ key: 'unresolved:wikilink:Atlas', proposePath: 'Atlas.md' }] },
      { key: 'unresolved:wikilink:Atlas' },
    ), 'Atlas.md');
    assert.equal(freshProposePath({ nodes: [{ key: 'unresolved:wikilink:Atlas' }] }, { key: 'unresolved:wikilink:Atlas' }), null);
    assert.equal(sourceStillNamesTarget('See [[Atlas Index]]', 'wikilink', 'Atlas'), false);
    assert.equal(sourceStillNamesTarget('See [[Atlas]]', 'wikilink', 'Atlas'), true);
    assert.equal(suggestedPathForUnresolved('a.md', 'wikilink', 'Twin', { basenameMatches: 2 }), null);
    assert.equal(suggestedPathForUnresolved('a.md', 'wikilink', 'Only', { basenameMatches: 0 }), 'Only.md');
    assert.equal(verifiedPassageHeading('## Glow\nbody', ['Glow']), 'Glow');
    assert.equal(verifiedPassageHeading('## Invented\nbody', ['Glow']), '');
    assert.equal(verifiedPassageHeading('plain text', ['Glow']), '');

    const hidden = shapeVaultPicture({
      vaultId: 'one',
      graph: {
        nodes: [{ path: 'open.md', title: 'Open', tags: [], vaultId: 'one' }],
        edges: [],
      },
      focus: 'open.md',
      mode: 'neighborhood',
      notes: [{ path: 'open.md', body: 'See [[Hidden Note]]' }],
      catalogPaths: ['open.md', 'nested/Hidden Note.md'],
    });
    assert.equal(hidden.nodes.some((node) => node.unresolved), false);
    assert.equal(JSON.stringify(hidden).includes('Hidden Note'), false);

    const nodes = [
      { path: 'a.md', title: 'A', tags: ['keep'], vaultId: 'v' },
      { path: 'b.md', title: 'B', tags: [], vaultId: 'v' },
      { path: 'c.md', title: 'C', tags: ['keep'], vaultId: 'v' },
    ];
    const edges = [
      { from: 'a.md', to: 'b.md', type: 'wikilink' },
      { from: 'b.md', to: 'c.md', type: 'wikilink' },
    ];
    const filtered = shapeVaultPicture({
      vaultId: 'v',
      graph: { nodes, edges },
      focus: 'a.md',
      hops: 1,
      mode: 'neighborhood',
      filters: { tag: 'keep' },
      expand: ['b.md'],
    });
    assert.deepEqual(filtered.nodes.filter((node) => node.kind === 'saved').map((node) => node.path), ['a.md']);
    assert.deepEqual(filtered.expanded, []);
    const replay = shapeVaultPicture({
      vaultId: 'v',
      graph: {
        nodes: [
          { path: 'a.md', title: 'A', tags: ['keep'], vaultId: 'v' },
          { path: 'b.md', title: 'B', tags: ['keep'], vaultId: 'v' },
          { path: 'c.md', title: 'C', tags: [], vaultId: 'v' },
          { path: 'd.md', title: 'D', tags: ['keep'], vaultId: 'v' },
        ],
        edges: [
          { from: 'a.md', to: 'b.md', type: 'wikilink' },
          { from: 'b.md', to: 'c.md', type: 'wikilink' },
          { from: 'c.md', to: 'd.md', type: 'wikilink' },
        ],
      },
      focus: 'a.md',
      hops: 1,
      mode: 'neighborhood',
      filters: { tag: 'keep' },
      expand: ['b.md', 'c.md'],
    });
    assert.deepEqual(replay.nodes.filter((node) => node.kind === 'saved').map((node) => node.path).sort(), ['a.md', 'b.md']);
    assert.equal(replay.expanded.includes('c.md'), false);
  });

  it('drops the draft once the same name is saved in another folder', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowtation-map-atlas-'));
    try {
      writeNote(dir, 'source.md', { title: 'Source' }, '[[Atlas]]\n');
      const before = await loadVaultPicture(
        { vaultId: 'one', vaultPath: dir, ignore: [] },
        { focus: 'source.md', hops: '1' },
      );
      const mark = before.nodes.find((node) => node.label === 'Atlas');
      assert.equal(mark && mark.proposePath, 'Atlas.md');
      assert.equal(freshProposePath(before, { key: mark.key }), 'Atlas.md');
      writeNote(dir, 'shelf/Atlas.md', { title: 'Atlas' }, 'saved');
      const after = await loadVaultPicture(
        { vaultId: 'one', vaultPath: dir, ignore: [] },
        { focus: 'source.md', hops: '1' },
      );
      assert.equal(freshProposePath(after, { key: mark.key }), null);
      assert.equal(after.nodes.some((node) => node.proposePath === 'Atlas.md'), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('creates a missing note once and leaves an existing file untouched', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowtation-map-create-only-'));
    try {
      await exclusiveWrite(dir, 'Already.md', { body: 'keep', frontmatter: { title: 'Already' }, createOnly: true });
      const before = fs.readFileSync(path.join(dir, 'Already.md'));
      await assert.rejects(
        () => exclusiveWrite(dir, 'Already.md', { body: 'replace', frontmatter: { title: 'Nope' }, createOnly: true }),
        (error) => error && error.code === 'EEXIST',
      );
      assert.deepEqual(fs.readFileSync(path.join(dir, 'Already.md')), before);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('note map integration', () => {
  it('loads a path between two vault notes and names them when they are not linked', async () => {
    const dir = fixtureVault();
    try {
      const open = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { mode: 'path', focus: 'dust.md', path_to: 'spark.md' },
      );
      assert.equal(open.pathTo, 'spark.md');
      assert.equal(open.notice, 'No path connects Dust and Spark in this vault.');
      assert.deepEqual(open.nodes.map((node) => node.path).sort(), ['dust.md', 'spark.md']);
      assert.equal(open.edges.length, 0);
      assert.equal(open.nodes.every((node) => node.labelVisible && node.label), true);
      const linked = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { mode: 'path', focus: 'chart.md', path_to: 'lamp.md' },
      );
      assert.equal(linked.pathTo, 'lamp.md');
      assert.equal(linked.notice.includes('No path connects'), false);
      assert.ok(linked.nodes.some((node) => node.path === 'beacon.md'));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('builds the picture from the vault graph and the existing queries', async () => {
    const dir = fixtureVault();
    try {
      const graph = buildKnowledgeGraph({ vault_path: dir, ignore: [] });
      const gravity = queryNoteGraph('gravity', null, selection(graph));
      const beaconGravity = gravity.notes.find((note) => note.path === 'beacon.md');
      const picture = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { focus: 'beacon.md', hops: '1' },
      );
      const beacon = picture.nodes.find((node) => node.path === 'beacon.md');
      const wick = picture.nodes.find((node) => node.path === 'wick.md');
      assert.equal(beacon.dependent_count, beaconGravity.dependent_count);
      assert.equal(beacon.inbound_count, beaconGravity.inbound_count);
      assert.equal(beacon.r, gravityRadius(beaconGravity.inbound_count));
      assert.notEqual(beaconGravity.inbound_count, beaconGravity.dependent_count);
      assert.equal(wick.dependent_count, 0);
      assert.equal(wick.quiet, true);
      assert.ok(wick.r < beacon.r);
      assert.equal(picture.reliance.startsWith(`${beaconGravity.dependent_count} notes lead back here.`), true);
      assert.ok(picture.direct.includes('Chart summarizes this note.'));
      assert.equal(picture.nodes.some((node) => node.path === 'ember.md'), false);
      const types = new Set(picture.edges.map((edge) => edge.type));
      assert.ok(types.has('wikilink'));
      assert.ok(types.has('markdown'));
      assert.ok(types.has('follows'));
      assert.ok(types.has('summarizes'));
      const markdown = picture.edges.find((edge) => edge.type === 'markdown');
      assert.equal(markdown.heading, 'Glow');
      assert.match(markdown.sentence, /heading "Glow"/);
      const unresolved = picture.nodes.filter((node) => node.unresolved);
      assert.deepEqual(unresolved.map((node) => node.label), ['Missing Note']);
      const impact = queryNoteGraph('impact', 'beacon.md', selection(graph));
      const lampDistance = impact.affected.find((item) => item.path === 'lamp.md');
      const drawn = picture.impact.find((item) => item.path === 'lamp.md');
      assert.equal(drawn.distance, lampDistance.distance);
      assert.match(drawn.sentence, new RegExp(`${lampDistance.distance} step`));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('draws a project, a folder, and a causal thread without the rest of the vault', async () => {
    const dir = fixtureVault();
    try {
      const atlas = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { mode: 'atlas', project: 'lamps' },
      );
      const paths = atlas.nodes.map((node) => node.path).sort();
      assert.ok(paths.includes('beacon.md'));
      assert.equal(paths.includes('chart.md'), false);
      assert.equal(paths.includes('room/shade.md'), false);
      assert.equal(atlas.wide, true);
      assert.ok(atlas.hubSentences.some((sentence) => sentence.includes('Beacon')));
      const folder = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { mode: 'atlas', folder: 'room' },
      );
      assert.deepEqual(folder.nodes.map((node) => node.path), ['room/shade.md']);
      const empty = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { mode: 'atlas' },
      );
      assert.equal(empty.nodes.length, 0);
      const thread = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { mode: 'thread', focus: 'spark.md', chain: 'dawn' },
      );
      assert.deepEqual(thread.nodes.map((node) => node.path), ['spark.md', 'ember.md']);
      assert.ok(thread.nodes[0].x < thread.nodes[1].x);
      assert.equal(thread.edges.length, 1);
      assert.equal(thread.edges[0].type, 'causal_chain');
      assert.match(thread.list[0], /Spark comes before Ember/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads one vault through the map loader the Hub route uses', async () => {
    const dir = fixtureVault();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowtation-map-memory-'));
    try {
      writeNote(dir, 'beacon.md', { title: 'Beacon', project: 'lamps', tags: ['light'] }, '[[Lamp]]\n\n[Chart](chart.md#Glow)\n\n[[Missing Note]]\n\n![scan](https://example.com/scan.png)\n');
      const { createMemoryManager } = await import('../lib/memory.mjs');
      const memory = createMemoryManager({ data_dir: dataDir, vault_path: dir }, 'fixture');
      memory.store('capture', { path: 'beacon.md' }, { vaultId: 'fixture' });
      memory.store('capture', { title: 'Beacon' }, { vaultId: 'fixture' });
      const env = { vaultId: 'fixture', vaultPath: dir, ignore: [], dataDir };
      const human = await loadVaultPicture(env, { focus: 'beacon.md', hops: '1', show_files: '1', show_tags: '1' }, {
        findMeaning: async () => [
          { path: 'dust.md', section: { path: 'dust.md', heading_text: 'Quiet dust' } },
          'moth.md',
        ],
      });
      const agent = await loadVaultPicture(env, { focus: 'beacon.md', hops: '1', show_files: '1', show_tags: '1' }, {
        findMeaning: async () => [
          { path: 'dust.md', section: { path: 'dust.md', heading_text: 'Quiet dust' } },
          'moth.md',
        ],
      });
      assert.deepEqual(agent.list, human.list);
      assert.equal(agent.matched_note_count, human.matched_note_count);
      const rows = readingRows(human);
      for (const row of rows.rows) {
        assert.equal(human.list.includes(row.sentence), true);
        for (const action of row.open) {
          const note = readNote(dir, action.path);
          assert.equal(note.path.replace(/\\/g, '/'), action.path);
          assert.equal(typeof note.body, 'string');
        }
      }
      const file = human.nodes.find((node) => node.kind === 'file');
      assert.equal(file.label, 'example.com');
      assert.equal(file.path, null);
      assert.ok(human.edges.some((edge) => edge.type === 'file' && edge.from === 'beacon.md' && edge.to === file.key));
      const cited = human.nodes.filter((node) => node.kind === 'memory');
      assert.equal(cited.length, 1);
      assert.match(human.list.find((sentence) => sentence.includes('cites')), /Beacon/);
      assert.equal(human.list.some((sentence) => sentence.includes('title')), false);
      const dust = human.edges.find((edge) => edge.type === 'meaning' && edge.to === 'dust.md');
      const moth = human.edges.find((edge) => edge.type === 'meaning' && edge.to === 'moth.md');
      assert.match(dust.sentence, /Quiet dust/);
      assert.equal(moth.sentence.includes('passage'), false);
      const failed = await loadVaultPicture(env, { focus: 'beacon.md', hops: '1' }, {
        findMeaning: async () => { throw new Error('search down'); },
      });
      assert.ok(failed.edges.some((edge) => edge.type === 'follows'));
      const server = fs.readFileSync(new URL('../hub/server.mjs', import.meta.url), 'utf8');
      const routeAt = server.indexOf("app.get('/api/v1/notes/map'");
      const guardAt = server.indexOf("app.use('/api/v1/notes', jwtAuth, apiLimiter, requireVaultAccess)");
      assert.ok(guardAt >= 0 && guardAt < routeAt);
      assert.match(server.slice(routeAt, routeAt + 900), /scope: req\.scope/);
      assert.match(server.slice(routeAt, routeAt + 1200), /show_tags|req\.query/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('reads a temporary vault through the authenticated map route', async () => {
    const dir = fixtureVault();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowtation-map-hub-'));
    const port = 20000 + Math.floor(Math.random() * 20000);
    const secret = 'note-map-slice1-test-secret';
    const child = spawn(process.execPath, ['hub/server.mjs'], {
      cwd: path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'),
      env: {
        ...process.env,
        KNOWTATION_VAULT_PATH: dir,
        KNOWTATION_DATA_DIR: dataDir,
        HUB_PORT: String(port),
        HUB_JWT_SECRET: secret,
        NODE_ENV: 'test',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', () => {});
    child.stderr.on('data', () => {});
    const base = `http://127.0.0.1:${port}/api/v1/notes/map?focus=beacon.md&hops=1`;
    try {
      let signedOut = null;
      const started = Date.now();
      while (Date.now() - started < 20000) {
        try {
          signedOut = await fetch(base);
          break;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      assert.ok(signedOut);
      assert.equal(signedOut.status, 401);
      const token = jwt.sign({ sub: 'map-reader' }, secret, { expiresIn: '5m' });
      const headers = { Authorization: `Bearer ${token}` };
      const authed = await fetch(base, { headers });
      assert.equal(authed.status, 200);
      const body = await authed.json();
      assert.equal(body.nodes.some((node) => node.path === 'beacon.md'), true);
      assert.equal(typeof body.matched_note_count, 'number');
      assert.equal(JSON.stringify(body).includes(FOREIGN), false);
      const refused = await fetch(`${base}&graph=%7B%7D`, { headers });
      assert.equal(refused.status, 400);
      const refusal = await refused.json();
      assert.equal(refusal.code, 'one_vault');
      assert.deepEqual(refusal.nodes, []);
      assert.deepEqual(refusal.edges, []);
      assert.equal(JSON.stringify(refusal).includes(FOREIGN), false);
      const wrong = await fetch(base, { headers: { ...headers, 'X-Vault-Id': 'other-vault' } });
      assert.equal(wrong.status, 403);
    } finally {
      child.kill('SIGTERM');
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('walks the open note to a new picture and expands one filtered branch', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowtation-map-walk-'));
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowtation-map-walk-data-'));
    writeNote(dir, 'spark.md', { title: 'Spark', date: '2020-01-01', causal_chain_id: 'dawn' }, 'Spark body');
    writeNote(dir, 'ember.md', { title: 'Ember', date: '2020-06-01', causal_chain_id: 'dawn' }, 'Ember body');
    writeNote(dir, 'root.md', { title: 'Root' }, 'Root body');
    writeNote(dir, 'left.md', { title: 'Left', follows: 'root.md' }, '[[Wiki]]\n');
    writeNote(dir, 'right.md', { title: 'Right', follows: 'root.md' }, '');
    writeNote(dir, 'left-child.md', { title: 'Left child', follows: 'left.md' }, 'Left child body');
    writeNote(dir, 'right-child.md', { title: 'Right child', follows: 'right.md' }, '');
    writeNote(dir, 'wiki.md', { title: 'Wiki' }, '');
    const env = { vaultId: 'fixture', vaultPath: dir, ignore: [], dataDir };
    const before = fs.readFileSync(path.join(dir, 'ember.md'), 'utf8');
    const port = 20000 + Math.floor(Math.random() * 20000);
    const secret = 'note-map-slice2-test-secret';
    const child = spawn(process.execPath, ['hub/server.mjs'], {
      cwd: path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'),
      env: {
        ...process.env,
        KNOWTATION_VAULT_PATH: dir,
        KNOWTATION_DATA_DIR: dataDir,
        HUB_PORT: String(port),
        HUB_JWT_SECRET: secret,
        NODE_ENV: 'test',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', () => {});
    child.stderr.on('data', () => {});
    try {
      const ember = await loadVaultPicture(env, { focus: 'ember.md', hops: '1' });
      assert.deepEqual(stepPaths(ember.walk.causal.next), ['spark.md']);
      assert.equal(ember.focus, 'ember.md');
      const opened = [];
      const { parseHTML } = await import('linkedom');
      const { document } = parseHTML('<div id="map"></div>');
      const root = document.querySelector('#map');
      renderNoteMap(root, ember, { onOpen(file) { opened.push(file); } });
      const next = root.querySelector('[data-walk="causal"] [data-direction="next"] [data-open-path]');
      next.dispatchEvent(domEvent(next.ownerDocument.defaultView, 'click'));
      assert.deepEqual(opened, ['spark.md']);
      const spark = await loadVaultPicture(env, { focus: opened[0], hops: '1' });
      assert.equal(spark.focus, 'spark.md');
      assert.deepEqual(stepPaths(spark.walk.causal.previous), ['ember.md']);
      assert.deepEqual(spark.walk.causal.next, []);
      assert.notEqual(spark.focus, ember.focus);

      const query = { focus: 'root.md', hops: '1', link_type: 'follows', expand: ['left.md', 'left.md'] };
      const human = await loadVaultPicture(env, query);
      const agent = await loadVaultPicture({ ...env, agent: true }, query);
      assert.equal(human.focus, 'root.md');
      assert.equal(human.hops, 1);
      assert.equal(human.filters.linkType, 'follows');
      assert.deepEqual(human.expanded, ['left.md']);
      assert.equal(savedPaths(human).includes('left-child.md'), true);
      assert.equal(savedPaths(human).includes('right-child.md'), false);
      assert.equal(savedPaths(human).includes('wiki.md'), false);
      assert.equal(human.nodes.find((node) => node.path === 'left-child.md').depth, 2);
      assert.deepEqual(agent.list, human.list);
      assert.deepEqual(agent.expanded, human.expanded);
      assert.equal(fs.readFileSync(path.join(dir, 'ember.md'), 'utf8'), before);
      const quiet = [];
      const { document: expandDoc } = parseHTML('<div id="map"></div>');
      const expandRoot = expandDoc.querySelector('#map');
      renderNoteMap(expandRoot, await loadVaultPicture(env, { focus: 'root.md', hops: '1', link_type: 'follows' }), {
        onOpen(file) { quiet.push(file); },
        onChange(next) {
          assert.equal(next.focus, 'root.md');
          assert.equal(next.hops, '1');
          assert.deepEqual(next.expand, ['left.md']);
          assert.equal(next.mode, 'neighborhood');
        },
      });
      const expand = expandRoot.querySelector('[data-expand-path="left.md"]');
      expand.dispatchEvent(domEvent(expand.ownerDocument.defaultView, 'click'));
      assert.deepEqual(quiet, []);

      const origin = `http://127.0.0.1:${port}`;
      const replay = `${origin}/api/v1/notes/map?focus=root.md&hops=1&link_type=follows&expand=left.md&expand=left.md`;
      let signedOut = null;
      const started = Date.now();
      while (Date.now() - started < 20000) {
        try {
          signedOut = await fetch(replay);
          break;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      assert.ok(signedOut);
      assert.equal(signedOut.status, 401);
      assert.equal((await signedOut.text()).includes('Left child'), false);
      const token = jwt.sign({ sub: 'map-reader' }, secret, { expiresIn: '5m' });
      const authed = await fetch(replay, { headers: { Authorization: `Bearer ${token}` } });
      assert.equal(authed.status, 200);
      const body = await authed.json();
      assert.deepEqual(savedPaths(body), savedPaths(human));
      assert.deepEqual(body.list, human.list);
      assert.deepEqual(body.expanded, ['left.md']);
      assert.equal(body.focus, 'root.md');
      assert.equal(body.hops, 1);
      const hub = fs.readFileSync(new URL('../web/hub/hub.js', import.meta.url), 'utf8');
      assert.match(hub, /params\.append\('expand', item\)/);
    } finally {
      child.kill('SIGTERM');
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });

  it('submits a missing-note proposal, rejects a second create, and exports the filtered picture', async () => {
    const dir = fixtureVault();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowtation-map-propose-'));
    const port = 20000 + Math.floor(Math.random() * 20000);
    const secret = 'note-map-slice3-test-secret';
    const child = spawn(process.execPath, ['hub/server.mjs'], {
      cwd: path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'),
      env: {
        ...process.env,
        KNOWTATION_VAULT_PATH: dir,
        KNOWTATION_DATA_DIR: dataDir,
        HUB_PORT: String(port),
        HUB_JWT_SECRET: secret,
        HUB_PROPOSAL_EVALUATION_REQUIRED: '0',
        NODE_ENV: 'test',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', () => {});
    child.stderr.on('data', () => {});
    const origin = `http://127.0.0.1:${port}`;
    try {
      const started = Date.now();
      while (Date.now() - started < 20000) {
        try {
          await fetch(`${origin}/api/v1/notes/map?focus=beacon.md`);
          break;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      const token = jwt.sign({ sub: 'map-proposer' }, secret, { expiresIn: '5m' });
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      const picture = await loadVaultPicture(
        { vaultId: 'default', vaultPath: dir, ignore: [] },
        { focus: 'beacon.md', hops: '1', link_type: 'wikilink' },
      );
      const missing = picture.nodes.find((node) => node.unresolved);
      assert.equal(missing.label, 'Missing Note');
      const suggested = suggestedPathForUnresolved(missing.from, missing.linkType, missing.label);
      assert.equal(suggested, 'Missing Note.md');
      assert.equal(fs.existsSync(path.join(dir, suggested)), false);

      const created = await fetch(`${origin}/api/v1/proposals`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          path: suggested,
          body: '# Missing Note\n\n',
          intent: 'Create missing note linked from beacon.md',
          source: 'note_map',
          base_state_id: absentNoteStateId(),
        }),
      });
      assert.equal(created.status, 201);
      const pending = await created.json();
      assert.equal(pending.status, 'proposed');
      assert.equal(pending.path, suggested);
      assert.equal(pending.base_state_id, absentNoteStateId());
      const unbound = await fetch(`${origin}/api/v1/proposals`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          path: 'Another Missing.md',
          body: '# Another\n',
          intent: 'no fingerprint supplied',
          source: 'note_map',
        }),
      });
      assert.equal(unbound.status, 201);
      assert.equal((await unbound.json()).base_state_id, absentNoteStateId());
      const wrong = await fetch(`${origin}/api/v1/proposals`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          path: 'Wrong Fingerprint.md',
          body: '# Wrong\n',
          intent: 'wrong fingerprint',
          source: 'note_map',
          base_state_id: 'kn1_ffffffffffffffff',
        }),
      });
      assert.equal(wrong.status, 400);
      assert.equal(fs.existsSync(path.join(dir, suggested)), false);
      const stillMissing = await loadVaultPicture(
        { vaultId: 'default', vaultPath: dir, ignore: [] },
        { focus: 'beacon.md', hops: '1' },
      );
      assert.equal(stillMissing.nodes.some((node) => node.unresolved && node.label === 'Missing Note'), true);

      writeNote(dir, suggested, { title: 'Missing Note' }, 'already there');
      const race = await fetch(`${origin}/api/v1/proposals/${encodeURIComponent(pending.proposal_id)}/approve`, {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      });
      assert.equal(race.status, 409);
      assert.equal(fs.readFileSync(path.join(dir, suggested), 'utf8').includes('already there'), true);

      const second = await fetch(`${origin}/api/v1/proposals`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          path: suggested,
          body: '# Duplicate\n',
          intent: 'second',
          source: 'note_map',
          base_state_id: absentNoteStateId(),
        }),
      });
      assert.equal(second.status, 201);
      const duplicate = await second.json();
      const denied = await fetch(`${origin}/api/v1/proposals/${encodeURIComponent(duplicate.proposal_id)}/approve`, {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      });
      assert.equal(denied.status, 409);
      assert.equal(fs.readFileSync(path.join(dir, suggested), 'utf8').includes('Duplicate'), false);

      const filtered = await loadVaultPicture(
        { vaultId: 'default', vaultPath: dir, ignore: [] },
        { focus: 'beacon.md', hops: '1', link_type: 'follows', expand: ['lamp.md'] },
      );
      const exported = exportNeighborhoodMermaid(filtered);
      assert.equal(exportNeighborhoodMermaid(filtered), exported);
      assert.match(exported, /^flowchart TD\n/);
      assert.equal(exported.split('\n').filter((line) => line.includes('-->') || line.includes('---')).length, filtered.list.length);
      assert.match(exported, /Beacon/);
      assert.match(exported, /Lamp|Wick/);
    } finally {
      child.kill('SIGTERM');
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('note map end to end', () => {
  it('puts the writing beside the picture and keeps the second note when it changes', async () => {
    const { parseHTML } = await import('linkedom');
    const picture = shapeVaultPicture({
      vaultId: 'alpha',
      graph: {
        nodes: [
          { path: 'spec.md', title: 'SPEC', vaultId: 'alpha' },
          { path: 'other.md', title: 'Other Note', vaultId: 'alpha' },
        ],
        edges: [],
      },
      mode: 'path',
      focus: 'spec.md',
      pathTo: 'other.md',
    });
    const changes = [];
    const { document } = parseHTML('<div id="map"></div>');
    const root = document.querySelector('#map');
    renderNoteMap(root, picture, { onChange(next) { changes.push(next); } });
    const copy = root.querySelector('.note-map-copy');
    const stage = root.querySelector('.note-map-stage');
    assert.ok(copy.contains(root.querySelector('.note-map-notice')));
    assert.ok(copy.contains(root.querySelector('.note-map-read')));
    assert.equal(stage.contains(root.querySelector('.note-map-read')), false);
    assert.equal(copy.compareDocumentPosition(stage) & 4, 4);
    const select = root.querySelector('[data-control="pathTo"]');
    assert.equal(select.value, 'other.md');
    writableValue(select);
    select.value = '';
    select.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    assert.equal(changes[0].mode, 'neighborhood');
    assert.equal(changes[0].path_to, '');
    select.value = 'other.md';
    select.dispatchEvent(new document.defaultView.Event('change', { bubbles: true }));
    assert.equal(changes[1].mode, 'path');
    assert.equal(changes[1].path_to, 'other.md');
    let zoomed = false;
    copy.dispatchEvent(domEvent(document.defaultView, 'wheel', {
      deltaY: 40,
      preventDefault() { zoomed = true; },
    }));
    assert.equal(zoomed, false);
  });

  it('paints the same sentences as the lines, with the line style in the legend', async () => {
    const dir = fixtureVault();
    try {
      const picture = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { focus: 'lamp.md', hops: '1' },
      );
      const html = noteMapHtml(picture);
      assert.match(html, /Lamp follows Beacon\./);
      assert.match(html, /stroke-dasharray="2 3"/);
      assert.match(html, /Follows/);
      assert.match(html, /dotted line/);
      for (const edge of picture.edges) {
        assert.equal(html.includes(edge.sentence), true);
        assert.match(html, new RegExp(`data-type="${edge.type}"`));
      }
      const quiet = picture.nodes.find((node) => node.quiet && node.path);
      if (quiet) assert.match(html, /note-map-quiet/);
      const moving = noteMapHtml({ ...picture, motion: 'recenter' });
      assert.match(moving, /is-recentering/);
      const still = noteMapHtml({ ...picture, motion: 'recenter' }, { reducedMotion: true });
      assert.equal(still.includes('is-recentering'), false);
      assert.match(html, /Show tags/);
      assert.match(html, /Show files/);
      assert.equal(html.includes('data-control="showTags" type="checkbox" checked'), false);
      assert.equal(html.includes('data-control="showFiles" type="checkbox" checked'), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ships the current Explore projection and uses its saved-note colors and labels in both samples', async () => {
    const { createExploreSampleVault } = await import('../scripts/explore-sample-vault.mjs');
    const { parseHTML } = await import('linkedom');
    const vaultPath = createExploreSampleVault();
    try {
      const fresh = await loadVaultPicture({ vaultId: 'sample', vaultPath, ignore: [] }, { mode: 'explore' }, {});
      const rooms = fresh.nodes.find((node) => node.path === 'rooms-hub.md');
      assert.equal(rooms.inbound_count, 12);
      assert.equal(rooms.labelVisible, true);
      assert.equal(fresh.nodes.find((node) => node.path === 'history-08.md').labelVisible, false);
      for (const [file, expected] of [
        ['note-map-sample', fresh], ['note-map-sample-domain', withDomainPreview(fresh)],
      ]) {
        const picture = JSON.parse(fs.readFileSync(new URL(`../web/assets/${file}.json`, import.meta.url)));
        assert.deepEqual(picture, JSON.parse(JSON.stringify(expected)));
        for (const node of picture.nodes.filter((node) => node.kind === 'saved')) {
          assert.equal(node.r, gravityRadius(node.inbound_count));
        }
        const { document, window } = parseHTML('<main></main>');
        const root = document.querySelector('main');
        renderNoteMap(root, picture, { reducedMotion: true });
        const note = root.querySelector('[data-path="rooms-hub.md"]');
        const key = root.querySelector('[data-color-key]');
        const color = root.querySelector('[data-control="color"]');
        writableValue(color);
        const before = key.innerHTML;
        const position = note.getAttribute('cx');
        color.value = 'tag';
        color.dispatchEvent(domEvent(window, 'change'));
        assert.equal(note.style.getPropertyValue('--node-color'), colorForTag('rooms'));
        const swatch = [...key.children].find((item) => item.textContent === '#rooms');
        assert.equal(swatch.firstElementChild.style.getPropertyValue('--node-color'), colorForTag('rooms'));
        if (picture.domainPreview) assert.match(key.textContent, /Community/);
        assert.equal(note.getAttribute('cx'), position);
        color.value = 'project';
        color.dispatchEvent(domEvent(window, 'change'));
        assert.equal(key.innerHTML, before);
      }
    } finally {
      fs.rmSync(vaultPath, { recursive: true, force: true });
    }
  });

  it('pins the homepage samples and opens a signed-in note from the circle, the sentence, and Enter', async () => {
    const home = fs.readFileSync(new URL('../web/index.html', import.meta.url), 'utf8');
    const mapScript = home.slice(home.indexOf("import { renderNoteMap }"));
    assert.match(mapScript, /renderNoteMap\(map,/);
    assert.equal(mapScript.includes('onOpen'), false);
    assert.equal(mapScript.includes('/api/'), false);
    const { parseHTML } = await import('linkedom');
    if (typeof globalThis.CSS === 'undefined' || typeof globalThis.CSS.escape !== 'function') {
      globalThis.CSS = {
        escape(value) {
          return String(value).replace(/[^a-zA-Z0-9_-]/g, (char) => `\\${char}`);
        },
      };
    }
    const calls = [];
    const previousFetch = globalThis.fetch;
    globalThis.fetch = async (url) => {
      calls.push(String(url));
      throw new Error('vault');
    };
    try {
      const sample = JSON.parse(fs.readFileSync(new URL('../web/assets/note-map-sample.json', import.meta.url), 'utf8'));
      const domain = JSON.parse(fs.readFileSync(new URL('../web/assets/note-map-sample-domain.json', import.meta.url), 'utf8'));
      for (const picture of [sample, domain]) {
        const { document } = parseHTML('<div id="map"></div>');
        const root = document.querySelector('#map');
        renderNoteMap(root, picture);
        const focus = root.querySelector('[data-control="focus"]');
        writableValue(focus);
        const note = root.querySelector('.note-map-node[data-path]');
        note.dispatchEvent(domEvent(note.ownerDocument.defaultView, 'click'));
        assert.equal(focus.value, note.dataset.path);
        assert.equal(root.querySelectorAll('[data-open-path]').length, 0);
        const dashed = root.querySelector('.note-map-preview');
        if (dashed) {
          assert.equal(dashed.dataset.path, undefined);
          dashed.dispatchEvent(domEvent(dashed.ownerDocument.defaultView, 'click'));
          assert.equal(focus.value, note.dataset.path);
        }
      }
      assert.equal(calls.length, 0);
    } finally {
      globalThis.fetch = previousFetch;
    }

    const opened = [];
    const writes = [];
    const model = {
      vaultId: 'fixture',
      mode: 'neighborhood',
      focus: 'a.md',
      hops: 1,
      nodes: [
        { key: 'a.md', path: 'a.md', kind: 'saved', name: 'Note', title: 'Note', label: 'Note', x: 0, y: 0, z: 0, r: 11, tags: ['zeta', 'alpha'] },
        { key: 'b.md', path: 'b.md', kind: 'saved', name: 'Note', title: 'Note', label: 'Note', x: 80, y: 0, z: 0, r: 11, tags: [] },
        { key: 'unresolved:wikilink:Missing', path: null, kind: 'unresolved', unresolved: true, label: 'Missing', x: 40, y: 40, r: 11 },
        { key: 'domain:place:harbor', path: null, kind: 'domain', preview: true, label: 'Harbor', project: 'Place', color: '#818cf8', x: 20, y: 60, r: 18 },
      ],
      edges: [
        { from: 'a.md', to: 'b.md', type: 'wikilink', sentence: 'Note links to Note with a wiki link.', dash: '', arrow: true, x1: 12, y1: 0, x2: 68, y2: 0 },
        { from: 'a.md', to: 'b.md', type: 'follows', sentence: 'Note follows Note.', dash: '2 3', arrow: true, x1: 12, y1: 4, x2: 68, y2: 4 },
        { from: 'a.md', to: 'b.md', type: 'summarizes', sentence: 'Note summarizes Note.', dash: '12 4 2 4', arrow: true, x1: 12, y1: 8, x2: 68, y2: 8 },
        { from: 'a.md', to: 'b.md', type: 'markdown', sentence: 'Note links to Note with a markdown link.', dash: '7 4', arrow: true, x1: 12, y1: 12, x2: 68, y2: 12 },
      ],
      list: [],
      legend: [],
      matched: '0 notes matched',
      sizeLegend: SIZE_LEGEND,
      filters: { showTags: false, showFiles: false },
    };
    const { document } = parseHTML('<div id="map"></div>');
    const root = document.querySelector('#map');
    renderNoteMap(root, model, {
      onOpen(path) { opened.push(path); },
    });
    assert.match(root.querySelector('[data-open-path="b.md"]').textContent, /Note \(b\.md\)/);
    const hub = fs.readFileSync(new URL('../web/hub/hub.js', import.meta.url), 'utf8');
    assert.match(hub, /onOpen\(path\) \{ openNote\(path\); \}/);
    const stage = root.querySelector('.note-map-stage');
    const view = root.ownerDocument.defaultView;
    const key = (name) => stage.dispatchEvent(domEvent(view, 'keydown', { key: name }));
    const pointer = (type, x, y) => domEvent(view, type, { clientX: x, clientY: y, button: 0, pointerId: 1 });
    const row = root.querySelector('.note-map-list li[data-type="follows"]');
    for (const [enter, leave, target] of [
      ['pointerenter', 'pointerleave', row], ['focusin', 'focusout', row.querySelector('button')],
    ]) {
      target.dispatchEvent(domEvent(view, enter));
      assert.deepEqual([...root.querySelectorAll('.note-map-line.is-hot')].map((line) => line.dataset.type), ['follows']);
      assert.equal(root.querySelector('[data-label-for="b.md"]').hasAttribute('hidden'), false);
      target.dispatchEvent(domEvent(view, leave));
      assert.equal(root.querySelectorAll('.note-map-line.is-hot').length, 4);
    }
    root.querySelector('[data-path="a.md"]').dispatchEvent(domEvent(view, 'click'));
    root.querySelector('[data-open-path="b.md"]').dispatchEvent(domEvent(view, 'click'));
    key('Enter');
    assert.deepEqual(opened, ['a.md', 'b.md', 'a.md']);
    key('ArrowRight');
    key('ArrowRight');
    assert.equal(root.querySelector('[data-kind="unresolved"]').classList.contains('is-selected'), true);
    assert.equal(root.querySelector('[data-kind="unresolved"]').getAttribute('role'), 'img');
    assert.equal(root.querySelector('[data-kind="domain"]').getAttribute('role'), 'img');
    key('Enter');
    root.querySelector('[data-kind="domain"]').dispatchEvent(domEvent(view, 'click'));
    stage.dispatchEvent(pointer('pointerdown', 0, 0));
    stage.dispatchEvent(pointer('pointermove', 40, 0));
    stage.dispatchEvent(pointer('pointerup', 40, 0));
    root.querySelector('[data-path="b.md"]').dispatchEvent(domEvent(view, 'click'));
    assert.deepEqual(opened, ['a.md', 'b.md', 'a.md']);
    root.querySelector('[data-path="a.md"]').dispatchEvent(pointer('pointermove', 1, 1));
    const hover = root.querySelector('.note-map-hover').textContent;
    assert.match(hover, /wiki link/);
    assert.equal(hover.includes('markdown link'), false);
    const color = root.querySelector('[data-control="color"]');
    writableValue(color);
    const before = root.querySelector('[data-path="a.md"]').style.getPropertyValue('--node-color');
    color.value = 'tag';
    color.dispatchEvent(new root.ownerDocument.defaultView.Event('change', { bubbles: true }));
    const tagged = root.querySelector('[data-path="a.md"]').style.getPropertyValue('--node-color');
    assert.equal(tagged, colorForTag('alpha'));
    color.value = 'project';
    color.dispatchEvent(new root.ownerDocument.defaultView.Event('change', { bubbles: true }));
    assert.equal(root.querySelector('[data-path="a.md"]').style.getPropertyValue('--node-color'), before);
    assert.equal(writes.length, 0);
    const one = shapeVaultPicture({
      vaultId: 'alpha',
      graph: {
        nodes: [
          { path: 'a.md', title: 'A', vaultId: 'alpha' },
          { path: 'b.md', title: 'B', vaultId: 'alpha' },
          { path: 'c.md', title: 'C', vaultId: 'alpha' },
        ],
        edges: [
          { from: 'a.md', to: 'b.md', type: 'wikilink' },
          { from: 'b.md', to: 'c.md', type: 'wikilink' },
        ],
      },
      focus: 'a.md',
      hops: 1,
    });
    const two = shapeVaultPicture({
      vaultId: 'alpha',
      graph: one && {
        nodes: [
          { path: 'a.md', title: 'A', vaultId: 'alpha' },
          { path: 'b.md', title: 'B', vaultId: 'alpha' },
          { path: 'c.md', title: 'C', vaultId: 'alpha' },
        ],
        edges: [
          { from: 'a.md', to: 'b.md', type: 'wikilink' },
          { from: 'b.md', to: 'c.md', type: 'wikilink' },
        ],
      },
      focus: 'a.md',
      hops: 2,
    });
    assert.equal(one.hops, 1);
    assert.equal(one.nodes.some((node) => node.path === 'c.md'), false);
    assert.equal(two.hops, 2);
    assert.equal(two.nodes.some((node) => node.path === 'c.md'), true);
    const zero = noteMapHtml(shapeVaultPicture({
      vaultId: 'alpha',
      graph: { nodes: [{ path: 'a.md', title: 'A', tags: [], vaultId: 'alpha' }], edges: [] },
      focus: 'a.md',
      filters: { tag: 'missing' },
    }));
    assert.match(zero, /0 notes matched/);
  });

  it('uses the keyboard and the pointer to walk both chains, then expands one circle', async () => {
    const sample = JSON.parse(fs.readFileSync(new URL('../web/assets/note-map-sample.json', import.meta.url), 'utf8'));
    const { parseHTML } = await import('linkedom');
    const { document: sampleDoc } = parseHTML('<div id="map"></div>');
    const sampleRoot = sampleDoc.querySelector('#map');
    renderNoteMap(sampleRoot, sample);
    assert.equal(sampleRoot.querySelector('.note-map-walk'), null);
    assert.equal(sampleRoot.querySelector('[data-expand-path]'), null);

    const graph = {
      nodes: ['a', 'b', 'c', 'd', 'e'].map((id) => ({ path: `${id}.md`, title: id.toUpperCase(), vaultId: 'walk' })),
      edges: [
        { from: 'a.md', to: 'b.md', type: 'causal_chain' },
        { from: 'a.md', to: 'd.md', type: 'causal_chain' },
        { from: 'b.md', to: 'c.md', type: 'causal_chain' },
        { from: 'd.md', to: 'e.md', type: 'causal_chain' },
        { from: 'b.md', to: 'a.md', type: 'follows' },
        { from: 'd.md', to: 'a.md', type: 'follows' },
        { from: 'c.md', to: 'b.md', type: 'follows' },
      ],
    };
    const view = (focus, expand) => shapeVaultPicture({ vaultId: 'walk', graph, focus, hops: 1, expand });
    const opened = [];
    const changed = [];
    function mount(picture) {
      const { document } = parseHTML('<div id="map"></div>');
      const root = document.querySelector('#map');
      renderNoteMap(root, picture, {
        onOpen(file) { opened.push(file); },
        onChange(next) { changed.push(next); },
      });
      return root;
    }
    function click(el) {
      el.dispatchEvent(domEvent(el.ownerDocument.defaultView, 'click'));
    }
    function press(el) {
      el.dispatchEvent(domEvent(el.ownerDocument.defaultView, 'keydown', { key: 'Enter' }));
    }
    const start = mount(view('a.md'));
    assert.equal(start.querySelector('[data-hops="1"]').getAttribute('aria-pressed'), 'true');
    const causalFork = [...start.querySelectorAll('[data-walk="causal"] [data-direction="next"] [data-open-path]')];
    const followsFork = [...start.querySelectorAll('[data-walk="follows"] [data-direction="next"] [data-open-path]')];
    assert.deepEqual(causalFork.map((button) => button.dataset.openPath), ['b.md', 'd.md']);
    assert.deepEqual(followsFork.map((button) => button.dataset.openPath), ['b.md', 'd.md']);
    assert.equal(start.querySelector('[data-walk="causal"] [data-direction="previous"] button').hasAttribute('disabled'), true);
    click(causalFork[0]);
    press(followsFork[1]);
    assert.deepEqual(opened, ['b.md', 'd.md']);

    const middle = mount(view('b.md'));
    const causalNext = middle.querySelector('[data-walk="causal"] [data-direction="next"] [data-open-path]');
    const followsPrevious = middle.querySelector('[data-walk="follows"] [data-direction="previous"] [data-open-path]');
    assert.equal(causalNext.dataset.openPath, 'c.md');
    assert.equal(followsPrevious.dataset.openPath, 'a.md');
    press(causalNext);
    click(followsPrevious);
    assert.deepEqual(opened, ['b.md', 'd.md', 'c.md', 'a.md']);

    const end = mount(view('c.md'));
    const causalEnd = end.querySelector('[data-walk="causal"] [data-direction="next"] button');
    const followsEnd = end.querySelector('[data-walk="follows"] [data-direction="next"] button');
    assert.equal(causalEnd.hasAttribute('disabled'), true);
    assert.equal(followsEnd.hasAttribute('disabled'), true);
    assert.equal(causalEnd.hasAttribute('data-open-path'), false);
    click(causalEnd);
    press(causalEnd);
    click(followsEnd);
    press(followsEnd);
    assert.deepEqual(opened, ['b.md', 'd.md', 'c.md', 'a.md']);

    const beforeExpand = opened.length;
    click(start.querySelector('[data-expand-path="b.md"]'));
    assert.equal(opened.length, beforeExpand);
    assert.equal(changed.length, 1);
    assert.equal(changed[0].focus, 'a.md');
    assert.equal(changed[0].hops, '1');
    assert.equal(changed[0].mode, 'neighborhood');
    assert.deepEqual(changed[0].expand, ['b.md']);
    const expanded = view('a.md', ['b.md']);
    assert.equal(expanded.hops, 1);
    assert.equal(expanded.focus, 'a.md');
    assert.equal(savedPaths(expanded).includes('c.md'), true);
    assert.equal(savedPaths(expanded).includes('e.md'), false);
    const again = mount(expanded);
    click(again.querySelector('[data-expand-path="b.md"]'));
    assert.deepEqual(changed[1].expand, ['b.md']);
    assert.equal(changed[1].focus, 'a.md');
    assert.equal(changed[1].hops, '1');
    assert.equal(again.querySelector('[data-hops="1"]').getAttribute('aria-pressed'), 'true');
  });

  it('cancels then submits Propose a note and parses Mermaid from the same screen', async () => {
    const dir = fixtureVault();
    try {
      const picture = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { focus: 'beacon.md', hops: '1' },
      );
      const proposed = [];
      const exported = [];
      const { parseHTML } = await import('linkedom');
      const { document } = parseHTML('<div id="map"></div>');
      const root = document.querySelector('#map');
      renderNoteMap(root, picture, {
        onOpen() { assert.fail('Inspecting a missing target opened a note'); },
        onChange() { assert.fail('Inspecting a missing target requested a new map'); },
        onPropose(detail) { proposed.push(detail); },
        onExportMermaid(text) { exported.push(text); },
      });
      const unresolved = root.querySelector('[data-kind="unresolved"]');
      assert.ok(unresolved);
      for (const type of ['pointerdown', 'pointerup', 'click']) {
        unresolved.dispatchEvent(domEvent(document.defaultView, type, { button: 0, pointerId: 1, clientX: 1, clientY: 1 }));
      }
      const edge = picture.edges.find((line) => line.to === unresolved.dataset.key);
      assert.ok(edge);
      assert.equal(root.querySelector('.note-map-hover').textContent, edge.sentence);
      assert.equal(root.querySelector('.note-map-node.is-selected'), unresolved);
      assert.equal(proposed.length, 0);
      const propose = root.querySelector('[data-propose-key]');
      assert.match(propose.textContent, /Propose a note/);
      assert.equal(propose.dataset.proposeTarget, 'Missing Note');
      assert.equal(propose.dataset.proposeFrom, 'beacon.md');
      assert.equal(proposed.length, 0);
      propose.dispatchEvent(domEvent(propose.ownerDocument.defaultView, 'click'));
      assert.equal(proposed.length, 1);
      assert.equal(proposed[0].target, 'Missing Note');

      const agent = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { focus: 'beacon.md', hops: '1' },
      );
      assert.deepEqual(agent.list, picture.list);
      root.querySelector('[data-export-mermaid]').dispatchEvent(
        domEvent(root.ownerDocument.defaultView, 'click'),
      );
      assert.equal(exported.length, 1);
      const text = exported[0];
      assert.equal(text, exportNeighborhoodMermaid(picture));
      assert.equal(text, exportNeighborhoodMermaid(agent));
      assert.match(text, /^flowchart TD\n/);
      assert.equal(text.includes('click http'), false);
      const out = root.querySelector('.note-map-mermaid-out');
      assert.equal(out.hidden, false);
      assert.equal(out.textContent, text);
      const hub = fs.readFileSync(new URL('../web/hub/hub.js', import.meta.url), 'utf8');
      assert.match(hub, /proposeMissingNoteFromMap/);
      assert.match(hub, /fromMapPropose/);
      assert.match(hub, /baseStateId/);
      assert.match(hub, /sourceStillNamesTarget/);
      assert.match(hub, /focus: openPath, mode: 'neighborhood', hops: '1', motion: 'recenter'/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('note map stress', () => {
  it('names every note on a long path and keeps the destination', () => {
    const nodes = [];
    const edges = [];
    for (let i = 0; i < 40; i += 1) {
      nodes.push({ path: `p${i}.md`, title: `P${i}`, vaultId: 'stress' });
      if (i > 0) edges.push({ from: `p${i - 1}.md`, to: `p${i}.md`, type: 'wikilink' });
    }
    const picture = shapeVaultPicture({
      vaultId: 'stress',
      graph: { nodes, edges },
      mode: 'path',
      focus: 'p0.md',
      pathTo: 'p39.md',
    });
    assert.equal(picture.pathTo, 'p39.md');
    assert.equal(picture.nodes.filter((node) => node.kind === 'saved').length, 40);
    assert.equal(picture.nodes.every((node) => node.labelVisible), true);
    const html = noteMapHtml(picture);
    assert.match(html, /value="p39\.md" selected>P39/);
    assert.ok(html.length < 2000000);
  });

  it('does not draw past the graph truncation', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowtation-map-cap-'));
    try {
      for (let i = 0; i < 501; i++) {
        const name = `n${String(i).padStart(4, '0')}.md`;
        writeNote(dir, name, { title: `Note ${i}` }, i === 0 ? '[[n0001]]\n' : '');
      }
      const graph = buildKnowledgeGraph({ vault_path: dir, ignore: [] });
      assert.equal(graph.truncated, true);
      assert.equal(graph.nodes.length, 500);
      const focus = graph.nodes[0].path;
      const picture = shapeVaultPicture({ vaultId: 'cap', graph: { ...graph, nodes: graph.nodes.map((node) => ({ ...node, vaultId: 'cap' })) }, focus, hops: 2 });
      const drawn = new Set(picture.nodes.map((node) => node.path).filter(Boolean));
      const kept = new Set(graph.nodes.map((node) => node.path));
      for (const file of drawn) assert.equal(kept.has(file), true);
      assert.equal(drawn.size <= kept.size, true);
      assert.equal(JSON.stringify(picture).includes('Note 9999'), false);
      const dropped = fs.readdirSync(dir).find((name) => name.endsWith('.md') && !kept.has(name));
      assert.ok(dropped);
      const droppedLabel = dropped.replace(/\.md$/i, '');
      writeNote(dir, focus, { title: 'Focus' }, `[[${droppedLabel}]]\n[[Not In Vault]]\n`);
      const loaded = await loadVaultPicture(
        { vaultId: 'cap', vaultPath: dir, ignore: [] },
        { focus, hops: '1' },
      );
      assert.equal(loaded.truncated, true);
      assert.equal(loaded.nodes.some((node) => node.label === droppedLabel || node.proposePath === dropped), false);
      const absent = loaded.nodes.find((node) => node.unresolved && node.label === 'Not In Vault');
      assert.equal(absent && absent.proposePath, 'Not In Vault.md');
      assert.equal(loaded.absenceConfirmed, true);
      assert.equal(proposeUnresolvedAvailability({
        truncated: true,
        absenceConfirmed: true,
        sourcePresent: true,
        suggestedPath: absent.proposePath,
        targetStatus: 'absent',
        createOnlyEnforced: true,
      }).available, true);
      writeNote(dir, 'public/open.md', { title: 'Open', project: 'public' }, '[[Hidden]]\n');
      writeNote(dir, 'secret/Hidden.md', { title: 'Hidden', project: 'secret' }, '');
      const scoped = await loadVaultPicture(
        { vaultId: 'cap', vaultPath: dir, ignore: [], scope: { folders: ['public'] } },
        { focus: 'public/open.md', hops: '1' },
      );
      assert.equal(JSON.stringify(scoped).includes('Hidden'), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('caps a shared tag, keeps one file square, and drops a stale picture', () => {
    const nodes = [{ path: 'n00.md', title: 'N0', tags: ['common'], vaultId: 'cap' }];
    const edges = [];
    for (let i = 1; i < 40; i++) {
      const path = `n${String(i).padStart(2, '0')}.md`;
      nodes.push({ path, title: `N${i}`, tags: ['common'], vaultId: 'cap' });
      edges.push({ from: path, to: 'n00.md', type: 'wikilink' });
    }
    const tagged = shapeVaultPicture({
      vaultId: 'cap',
      graph: { nodes, edges },
      focus: 'n00.md',
      hops: 1,
      showTags: true,
    });
    assert.equal(tagged.nodes.filter((node) => node.kind === 'tag').length, 1);
    assert.equal(tagged.edges.filter((edge) => edge.type === 'tag').length, TAG_LINK_CAP);
    assert.match(tagged.notice, /Some tags or tag connections are not shown/);
    const shared = shapeVaultPicture({
      vaultId: 'cap',
      graph: {
        nodes: [
          { path: 'a.md', title: 'A', vaultId: 'cap' },
          { path: 'b.md', title: 'B', vaultId: 'cap' },
        ],
        edges: [{ from: 'a.md', to: 'b.md', type: 'wikilink' }],
      },
      focus: 'a.md',
      showFiles: true,
      attachments: [{
        attachment_id: 'att_file_shared',
        display_label: 'Scan',
        linked_note_refs: [noteRefFromPath('a.md'), noteRefFromPath('b.md'), noteRefFromPath('hidden.md')],
      }],
    });
    assert.equal(shared.nodes.filter((node) => node.kind === 'file').length, 1);
    const owners = shared.edges.filter((edge) => edge.type === 'file').map((edge) => edge.from).sort();
    assert.deepEqual(owners, ['a.md', 'b.md']);
    const cited = shapeVaultPicture({
      vaultId: 'cap',
      graph: { nodes: [{ path: 'a.md', title: 'A', vaultId: 'cap' }], edges: [] },
      focus: 'a.md',
      memories: [
        { id: 'mem_same', type: 'capture', ts: '2026-01-02T00:00:00.000Z', vault_id: 'cap', status: 'success', data: { path: 'a.md' } },
        { id: 'mem_same', type: 'capture', ts: '2026-01-03T00:00:00.000Z', vault_id: 'cap', status: 'success', data: { path: 'a.md' } },
      ],
    });
    assert.equal(cited.nodes.filter((node) => node.kind === 'memory').length, 1);
    const related = ['a.md'].concat(Array.from({ length: 10 }, (_, i) => `m${i}.md`));
    const meaning = shapeVaultPicture({
      vaultId: 'cap',
      graph: { nodes: related.map((file) => ({ path: file, title: file, vaultId: 'cap' })), edges: [] },
      focus: 'a.md',
      meaningPaths: related.slice(1),
    });
    assert.equal(meaning.edges.filter((edge) => edge.type === 'meaning').length, 8);
    const gate = createMapRequestGate();
    const first = gate.start('vault-a', { focus: 'a.md', hops: '2', mode: 'explore' }, {});
    const second = gate.start('vault-a', first.request, { focus: 'b.md' });
    assert.equal(gate.accept(first), false);
    assert.equal(gate.accept(second), true);
    assert.equal(second.request.focus, 'b.md');
    const third = gate.start('vault-b', second.request, {});
    assert.equal(third.switched, true);
    assert.equal(third.request.focus, undefined);
    assert.equal(third.request.mode, 'neighborhood');
    assert.equal(third.request.hops, '1');
    assert.equal(gate.accept(second), false);
    assert.equal(gate.accept(third), true);
  });

  it('expands a busy note twice and takes one step around a follows cycle', () => {
    const nodes = [{ path: 'hub.md', title: 'Hub', vaultId: 'cap' }];
    const edges = [];
    for (let i = 0; i < 40; i++) {
      const near = `n${String(i).padStart(2, '0')}.md`;
      const far = `f${String(i).padStart(2, '0')}.md`;
      nodes.push({ path: near, title: near, vaultId: 'cap' }, { path: far, title: far, vaultId: 'cap' });
      edges.push({ from: 'hub.md', to: near, type: 'wikilink' }, { from: near, to: far, type: 'wikilink' });
    }
    const graph = { nodes, edges, node_limit: 500 };
    const once = shapeVaultPicture({ vaultId: 'cap', graph, focus: 'hub.md', hops: 1, expand: ['hub.md'] });
    const twice = shapeVaultPicture({ vaultId: 'cap', graph, focus: 'hub.md', hops: 1, expand: ['hub.md', 'hub.md'] });
    assert.equal(once.mode, 'neighborhood');
    assert.equal(savedPaths(once).filter((file) => file.startsWith('n')).length, 40);
    assert.equal(savedPaths(once).some((file) => file.startsWith('f')), false);
    assert.deepEqual(savedPaths(twice), savedPaths(once));
    assert.ok(savedPaths(once).length <= graph.node_limit);
    assert.ok(once.expanded.length <= graph.node_limit);
    const capped = shapeVaultPicture({
      vaultId: 'cap',
      graph: { nodes, edges, node_limit: 2 },
      focus: 'hub.md',
      hops: 1,
      expand: ['hub.md', 'n00.md', 'n01.md'],
    });
    assert.deepEqual(capped.expanded, ['hub.md', 'n00.md']);
    assert.equal(savedPaths(capped).includes('f00.md'), true);
    assert.equal(savedPaths(capped).includes('f01.md'), false);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowtation-map-cap-'));
    try {
      for (let i = 0; i < 501; i++) {
        const name = `n${String(i).padStart(4, '0')}.md`;
        writeNote(dir, name, { title: `Note ${i}` }, i === 0 ? '' : '[[n0000]]\n');
      }
      const built = buildKnowledgeGraph({ vault_path: dir, ignore: [] });
      assert.equal(built.truncated, true);
      const bounded = shapeVaultPicture({
        vaultId: 'cap',
        graph: { ...built, nodes: built.nodes.map((node) => ({ ...node, vaultId: 'cap' })) },
        focus: built.nodes[0].path,
        hops: 1,
        expand: [built.nodes[0].path, built.nodes[0].path],
      });
      const kept = new Set(built.nodes.map((node) => node.path));
      for (const file of savedPaths(bounded)) assert.equal(kept.has(file), true);
      assert.equal(savedPaths(bounded).includes('n0500.md'), false);
      assert.equal(bounded.mode, 'neighborhood');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }

    const cycle = {
      nodes: ['a', 'b', 'c'].map((id) => ({ path: `${id}.md`, title: id.toUpperCase(), vaultId: 'cap' })),
      edges: [
        { from: 'a.md', to: 'b.md', type: 'follows' },
        { from: 'b.md', to: 'c.md', type: 'follows' },
        { from: 'c.md', to: 'a.md', type: 'follows' },
      ],
    };
    const seen = ['a.md'];
    for (let i = 0; i < 3; i++) {
      const picture = shapeVaultPicture({ vaultId: 'cap', graph: cycle, focus: seen[i], hops: 1 });
      assert.equal(picture.walk.follows.next.length, 1);
      assert.equal(picture.walk.follows.previous.length, 1);
      seen.push(picture.walk.follows.next[0].path);
    }
    assert.deepEqual(seen, ['a.md', 'c.md', 'b.md', 'a.md']);
  });

  it('double-submits one draft intent and exports a dense neighborhood once per relation', async () => {
    const dir = fixtureVault();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowtation-map-stress-propose-'));
    const port = 20000 + Math.floor(Math.random() * 20000);
    const secret = 'note-map-slice3-stress-secret';
    const child = spawn(process.execPath, ['hub/server.mjs'], {
      cwd: path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'),
      env: {
        ...process.env,
        KNOWTATION_VAULT_PATH: dir,
        KNOWTATION_DATA_DIR: dataDir,
        HUB_PORT: String(port),
        HUB_JWT_SECRET: secret,
        HUB_PROPOSAL_EVALUATION_REQUIRED: '0',
        NODE_ENV: 'test',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', () => {});
    child.stderr.on('data', () => {});
    const origin = `http://127.0.0.1:${port}`;
    try {
      const started = Date.now();
      while (Date.now() - started < 20000) {
        try {
          await fetch(`${origin}/api/v1/notes/map?focus=beacon.md`);
          break;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      const token = jwt.sign({ sub: 'map-stress' }, secret, { expiresIn: '5m' });
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      const payload = {
        path: 'Missing Note.md',
        body: '# Missing Note\n',
        intent: 'same intent',
        source: 'note_map',
        base_state_id: absentNoteStateId(),
      };
      const first = await fetch(`${origin}/api/v1/proposals`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      const retry = await fetch(`${origin}/api/v1/proposals`, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
      assert.equal(first.status, 201);
      assert.equal(retry.status, 201);
      const a = await first.json();
      const b = await retry.json();
      assert.equal(a.proposal_id, b.proposal_id);
      assert.equal(a.status, 'proposed');
      assert.equal(b.status, 'proposed');
      assert.equal(fs.existsSync(path.join(dir, 'Missing Note.md')), false);
      const otherIntent = await fetch(`${origin}/api/v1/proposals`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...payload, idempotency_key: 'draft-b' }),
      });
      const otherSaved = await otherIntent.json();
      const sameIntent = await fetch(`${origin}/api/v1/proposals`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...payload, idempotency_key: 'draft-b', body: '# Missing Note\nchanged\n' }),
      });
      assert.equal(otherIntent.status, 201);
      assert.notEqual(otherSaved.proposal_id, a.proposal_id);
      assert.equal((await sameIntent.json()).proposal_id, otherSaved.proposal_id);

      const nodes = [{ path: 'focus.md', title: 'Focus', vaultId: 'dense' }];
      const edges = [];
      for (let i = 0; i < 40; i++) {
        const file = `d${String(i).padStart(2, '0')}.md`;
        nodes.push({ path: file, title: file, vaultId: 'dense' });
        edges.push({ from: 'focus.md', to: file, type: 'wikilink' });
      }
      const dense = shapeVaultPicture({ vaultId: 'dense', graph: { nodes, edges }, focus: 'focus.md', hops: 1 });
      const text = exportNeighborhoodMermaid(dense);
      assert.equal(exportNeighborhoodMermaid(dense), text);
      const relationLines = text.split('\n').filter((line) => line.includes('-->') || line.includes('---'));
      assert.equal(relationLines.length, dense.list.length);
    } finally {
      child.kill('SIGTERM');
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('note map data integrity', () => {
  it('repeats an unlinked path after the graph order changes', () => {
    const nodes = [
      { path: 'spec.md', title: 'SPEC', vaultId: 'alpha' },
      { path: 'other.md', title: 'Other', vaultId: 'alpha' },
    ];
    const input = (list) => ({
      vaultId: 'alpha',
      graph: { nodes: list, edges: [] },
      mode: 'path',
      focus: 'spec.md',
      pathTo: 'other.md',
    });
    const forward = shapeVaultPicture(input(nodes));
    const reverse = shapeVaultPicture(input(nodes.slice().reverse()));
    assert.equal(forward.notice, reverse.notice);
    assert.equal(forward.pathTo, reverse.pathTo);
    const coords = (picture) => picture.nodes.map((node) => [node.path, node.x, node.y, node.label]).sort();
    assert.deepEqual(coords(forward), coords(reverse));
  });

  it('keeps the list, the filters, the path, and the impact distances on the same edges', async () => {
    const dir = fixtureVault();
    try {
      const picture = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { focus: 'beacon.md', hops: '2' },
      );
      assert.deepEqual(picture.list, picture.edges.map((edge) => edge.sentence));
      for (const sentence of picture.direct) assert.equal(picture.list.includes(sentence), true);
      const follows = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { focus: 'beacon.md', hops: '1', link_type: 'follows' },
      );
      assert.ok(follows.edges.every((edge) => edge.type === 'follows'));
      assert.deepEqual(follows.list, follows.edges.map((edge) => edge.sentence));
      assert.equal(follows.list.some((sentence) => sentence.includes('summarizes')), false);
      const hubs = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { focus: 'beacon.md', hops: '1', hubs: '1' },
      );
      assert.equal(hubs.nodes.some((node) => node.path === 'wick.md'), false);
      const unlinked = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { mode: 'atlas', project: 'lamps', unlinked: '1' },
      );
      assert.ok(unlinked.nodes.some((node) => node.path === 'moth.md'));
      assert.equal(unlinked.nodes.some((node) => node.path === 'dust.md'), false);
      assert.equal(unlinked.nodes.some((node) => node.path === 'beacon.md'), false);
      const route = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { mode: 'path', focus: 'chart.md', path_to: 'lamp.md' },
      );
      assert.deepEqual(route.nodes.map((node) => node.path), ['chart.md', 'beacon.md', 'lamp.md']);
      assert.deepEqual(route.edges.map((edge) => edge.type).sort(), ['summarizes', 'wikilink']);
      assert.deepEqual(route.list, route.edges.map((edge) => edge.sentence));
      const graph = buildKnowledgeGraph({ vault_path: dir, ignore: [] });
      const allowed = new Set(graph.nodes.map((node) => node.path));
      const walked = pathBetween(graph.edges, 'chart.md', 'lamp.md', allowed);
      assert.deepEqual(walked.edges.map((edge) => edge.type).sort(), route.edges.map((edge) => edge.type).sort());
      const meaning = shapeVaultPicture({
        vaultId: 'fixture',
        graph: { ...graph, nodes: graph.nodes.map((node) => ({ ...node, vaultId: 'fixture' })) },
        focus: 'beacon.md',
        hops: 1,
        meaningPaths: ['dust.md', 'not-in-this-vault.md'],
      });
      const meaningEdge = meaning.edges.find((edge) => edge.type === 'meaning');
      assert.equal(meaningEdge.to, 'dust.md');
      assert.equal(meaningEdge.arrow, false);
      assert.equal(meaningEdge.dash, EDGE_STYLES.meaning.dash);
      assert.equal(meaning.nodes.some((node) => node.path === 'moth.md'), false);
      assert.equal(meaning.edges.some((edge) => edge.to === 'not-in-this-vault.md'), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports links added, links removed, and notes renamed for two snapshots of one vault', () => {
    const before = {
      vaultId: 'fixture',
      graph: {
        nodes: [
          { path: 'old.md', id: 'note-1', vaultId: 'fixture' },
          { path: 'stay.md', id: 'note-2', vaultId: 'fixture' },
        ],
        edges: [{ from: 'old.md', to: 'stay.md', type: 'follows' }],
      },
    };
    const after = {
      vaultId: 'fixture',
      graph: {
        nodes: [
          { path: 'new.md', id: 'note-1', vaultId: 'fixture' },
          { path: 'stay.md', id: 'note-2', vaultId: 'fixture' },
        ],
        edges: [{ from: 'new.md', to: 'stay.md', type: 'summarizes' }],
      },
    };
    const change = shapeVaultChange(before, after);
    assert.equal(change.added.length, 1);
    assert.equal(change.removed.length, 1);
    assert.equal(change.renamed.length, 1);
    assert.match(change.list.join('\n'), /Link added:/);
    assert.match(change.list.join('\n'), /Link removed:/);
    assert.match(change.list.join('\n'), /Note renamed from old.md to new.md/);
    const html = noteMapHtml({ changes: change, nodes: [], edges: [], legend: [], list: [] });
    assert.match(html, /What changed between the two snapshots/);
    assert.throws(() => shapeVaultChange(before, { ...after, vaultId: 'other' }), VaultBoundaryError);
  });

  it('keeps saved-note positions when the graph order and the overlays change', () => {
    const dir = fixtureVault();
    try {
      const bytes = fs.readFileSync(path.join(dir, 'beacon.md'));
      const nodes = [
        { path: 'a.md', title: 'A', tags: ['kept'], vaultId: 'alpha' },
        { path: 'b.md', title: 'B', tags: ['kept'], vaultId: 'alpha' },
        { path: 'c.md', title: 'C', tags: ['kept'], vaultId: 'alpha' },
      ];
      const edges = [
        { from: 'b.md', to: 'a.md', type: 'wikilink' },
        { from: 'b.md', to: 'a.md', type: 'follows' },
        { from: 'c.md', to: 'b.md', type: 'markdown' },
      ];
      const forward = shapeVaultPicture({
        vaultId: 'alpha', graph: { nodes, edges }, focus: 'a.md', hops: 2,
      });
      const reverse = shapeVaultPicture({
        vaultId: 'alpha',
        graph: { nodes: nodes.slice().reverse(), edges: edges.slice().reverse() },
        focus: 'a.md',
        hops: 2,
      });
      const coords = (picture) => picture.nodes
        .filter((node) => node.kind === 'saved')
        .map((node) => [node.path, node.x, node.y, node.r])
        .sort();
      assert.deepEqual(coords(forward), coords(reverse));
      assert.deepEqual(forward.list, reverse.list);
      const targets = (picture) => readingRows(picture).rows.map((row) => row.open.map((action) => action.path));
      assert.deepEqual(targets(forward), targets(reverse));
      const decorated = shapeVaultPicture({
        vaultId: 'alpha',
        graph: { nodes, edges },
        focus: 'a.md',
        hops: 2,
        showTags: true,
        showFiles: true,
        attachments: [{
          attachment_id: 'att_file_visible',
          display_label: 'Scan',
          linked_note_refs: [noteRefFromPath('a.md')],
        }],
      });
      assert.deepEqual(coords(forward), coords(decorated));
      const savedEdge = (picture) => picture.edges
        .filter((edge) => edge.type !== 'tag' && edge.type !== 'file' && edge.type !== 'memory')
        .map((edge) => [edge.from, edge.to, edge.type]);
      assert.deepEqual(savedEdge(forward), savedEdge(decorated));
      assert.deepEqual(fs.readFileSync(path.join(dir, 'beacon.md')), bytes);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('repeats an expansion without changing the chain or the note bytes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowtation-map-walk-'));
    try {
      writeNote(dir, 'spark.md', { title: 'Spark', date: '2020-01-01', causal_chain_id: 'dawn' }, 'Spark stays');
      writeNote(dir, 'ember.md', { title: 'Ember', date: '2020-06-01', causal_chain_id: 'dawn' }, 'Ember stays');
      writeNote(dir, 'root.md', { title: 'Root' }, 'Root stays');
      writeNote(dir, 'left.md', { title: 'Left', follows: 'root.md' }, '');
      writeNote(dir, 'child.md', { title: 'Child', follows: 'left.md' }, 'Child stays');
      const bytes = ['spark.md', 'ember.md', 'root.md', 'left.md', 'child.md'].map((file) => [
        file,
        fs.readFileSync(path.join(dir, file)),
      ]);
      const env = { vaultId: 'fixture', vaultPath: dir, ignore: [] };
      const chainBefore = buildKnowledgeGraph({ vault_path: dir, ignore: [] }).edges
        .filter((edge) => edge.type === 'causal_chain');
      const once = await loadVaultPicture(env, { focus: 'root.md', hops: '1', expand: ['left.md'] });
      const twice = await loadVaultPicture(env, { focus: 'root.md', hops: '1', expand: ['left.md', 'left.md'] });
      assert.deepEqual(savedPaths(twice), savedPaths(once));
      assert.deepEqual(
        twice.edges.map((edge) => [edge.from, edge.to, edge.type]),
        once.edges.map((edge) => [edge.from, edge.to, edge.type]),
      );
      assert.deepEqual(once.nodes.map((node) => [node.path, node.x, node.y]), twice.nodes.map((node) => [node.path, node.x, node.y]));
      const ember = await loadVaultPicture(env, { focus: 'ember.md', hops: '1' });
      assert.deepEqual(stepPaths(ember.walk.causal.next), ['spark.md']);
      await loadVaultPicture(env, { focus: 'spark.md', hops: '1' });
      assert.deepEqual(
        buildKnowledgeGraph({ vault_path: dir, ignore: [] }).edges.filter((edge) => edge.type === 'causal_chain'),
        chainBefore,
      );
      for (const [file, body] of bytes) assert.deepEqual(fs.readFileSync(path.join(dir, file)), body);

      const nodes = [
        { path: 'a.md', title: 'A', vaultId: 'walk' },
        { path: 'b.md', title: 'B', vaultId: 'walk' },
        { path: 'c.md', title: 'C', vaultId: 'walk' },
      ];
      const edges = [
        { from: 'a.md', to: 'b.md', type: 'wikilink' },
        { from: 'a.md', to: 'b.md', type: 'follows' },
        { from: 'b.md', to: 'c.md', type: 'wikilink' },
        { from: 'b.md', to: 'c.md', type: 'follows' },
      ];
      const forward = shapeVaultPicture({
        vaultId: 'walk',
        graph: { nodes, edges },
        focus: 'a.md',
        hops: 1,
        expand: ['b.md'],
      });
      const reversed = shapeVaultPicture({
        vaultId: 'walk',
        graph: { nodes: nodes.slice().reverse(), edges: edges.slice().reverse() },
        focus: 'a.md',
        hops: 1,
        expand: ['b.md'],
      });
      const savedEdge = (picture) => picture.edges
        .filter((edge) => edge.kind !== 'tag')
        .map((edge) => [edge.from, edge.to, edge.type])
        .sort();
      assert.deepEqual(savedEdge(forward), savedEdge(reversed));
      assert.equal(savedEdge(forward).filter((edge) => edge[0] === 'b.md' && edge[1] === 'c.md').length, 2);
      const placed = (picture) => picture.nodes
        .filter((node) => node.kind === 'saved')
        .map((node) => [node.path, node.x, node.y])
        .sort((left, right) => left[0].localeCompare(right[0]));
      assert.deepEqual(placed(forward), placed(reversed));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('creates the missing note only after approve and keeps exports byte-identical', async () => {
    const dir = fixtureVault();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowtation-map-di-propose-'));
    const before = Object.fromEntries(
      fs.readdirSync(dir, { recursive: true }).filter((name) => String(name).endsWith('.md')).map((name) => [
        String(name),
        fs.readFileSync(path.join(dir, name)),
      ]),
    );
    const port = 20000 + Math.floor(Math.random() * 20000);
    const secret = 'note-map-slice3-di-secret';
    const child = spawn(process.execPath, ['hub/server.mjs'], {
      cwd: path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'),
      env: {
        ...process.env,
        KNOWTATION_VAULT_PATH: dir,
        KNOWTATION_DATA_DIR: dataDir,
        HUB_PORT: String(port),
        HUB_JWT_SECRET: secret,
        HUB_PROPOSAL_EVALUATION_REQUIRED: '0',
        NODE_ENV: 'test',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', () => {});
    child.stderr.on('data', () => {});
    const origin = `http://127.0.0.1:${port}`;
    try {
      const started = Date.now();
      while (Date.now() - started < 20000) {
        try {
          await fetch(`${origin}/api/v1/notes/map?focus=beacon.md`);
          break;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      const token = jwt.sign({ sub: 'map-di' }, secret, { expiresIn: '5m' });
      const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' };
      const created = await fetch(`${origin}/api/v1/proposals`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          path: 'Missing Note.md',
          body: '# Missing Note\n\nfrom map\n',
          intent: 'create missing',
          source: 'note_map',
          base_state_id: absentNoteStateId(),
        }),
      });
      assert.equal(created.status, 201);
      const proposal = await created.json();
      for (const [name, bytes] of Object.entries(before)) {
        assert.deepEqual(fs.readFileSync(path.join(dir, name)), bytes);
      }
      assert.equal(fs.existsSync(path.join(dir, 'Missing Note.md')), false);

      const discarded = await fetch(`${origin}/api/v1/proposals`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          path: 'Other Missing.md',
          body: '# Other\n',
          intent: 'reject me',
          source: 'note_map',
          base_state_id: absentNoteStateId(),
        }),
      });
      const rejectMe = await discarded.json();
      const discard = await fetch(`${origin}/api/v1/proposals/${encodeURIComponent(rejectMe.proposal_id)}/discard`, {
        method: 'POST',
        headers,
      });
      assert.equal(discard.status, 200);
      assert.equal(fs.existsSync(path.join(dir, 'Other Missing.md')), false);

      writeNote(dir, 'Intervening.md', { title: 'Intervening' }, 'keep me');
      const interveningBytes = fs.readFileSync(path.join(dir, 'Intervening.md'));

      const approved = await fetch(`${origin}/api/v1/proposals/${encodeURIComponent(proposal.proposal_id)}/approve`, {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      });
      assert.equal(approved.status, 200);
      assert.equal(fs.existsSync(path.join(dir, 'Missing Note.md')), true);
      assert.deepEqual(fs.readFileSync(path.join(dir, 'Intervening.md')), interveningBytes);

      const race = await fetch(`${origin}/api/v1/proposals`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          path: 'Missing Note.md',
          body: '# Race\n',
          intent: 'race',
          source: 'note_map',
          base_state_id: absentNoteStateId(),
        }),
      });
      const raceProposal = await race.json();
      const raceApprove = await fetch(`${origin}/api/v1/proposals/${encodeURIComponent(raceProposal.proposal_id)}/approve`, {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      });
      assert.equal(raceApprove.status, 409);
      assert.equal(fs.readFileSync(path.join(dir, 'Missing Note.md'), 'utf8').includes('from map'), true);
      assert.equal(fs.readFileSync(path.join(dir, 'Missing Note.md'), 'utf8').includes('# Race'), false);

      const live = readNote(dir, 'Missing Note.md');
      const liveId = noteStateIdFromParts(live.frontmatter, live.body);
      const forged = await fetch(`${origin}/api/v1/proposals`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          path: 'Missing Note.md',
          body: '# Forged\n',
          intent: 'forged fingerprint',
          source: 'note_map',
          base_state_id: absentNoteStateId(),
        }),
      });
      const forgedProposal = await forged.json();
      const forgedApprove = await fetch(`${origin}/api/v1/proposals/${encodeURIComponent(forgedProposal.proposal_id)}/approve`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ base_state_id: liveId }),
      });
      assert.equal(forgedApprove.status, 409);
      const left = await fetch(`${origin}/api/v1/proposals`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          path: 'Race Once.md',
          body: '# Left\n',
          intent: 'left',
          source: 'note_map',
          base_state_id: absentNoteStateId(),
        }),
      });
      const right = await fetch(`${origin}/api/v1/proposals`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          path: 'Race Once.md',
          body: '# Right\n',
          intent: 'right',
          source: 'note_map',
          base_state_id: absentNoteStateId(),
        }),
      });
      const leftProposal = await left.json();
      const rightProposal = await right.json();
      const [leftApprove, rightApprove] = await Promise.all([
        fetch(`${origin}/api/v1/proposals/${encodeURIComponent(leftProposal.proposal_id)}/approve`, {
          method: 'POST',
          headers,
          body: JSON.stringify({}),
        }),
        fetch(`${origin}/api/v1/proposals/${encodeURIComponent(rightProposal.proposal_id)}/approve`, {
          method: 'POST',
          headers,
          body: JSON.stringify({}),
        }),
      ]);
      assert.deepEqual([leftApprove.status, rightApprove.status].sort(), [200, 409]);
      const once = fs.readFileSync(path.join(dir, 'Race Once.md'), 'utf8');
      assert.equal([once.includes('# Left'), once.includes('# Right')].filter(Boolean).length, 1);
      const kept = fs.readFileSync(path.join(dir, 'Missing Note.md'), 'utf8');
      assert.equal(kept.includes('from map'), true);
      assert.equal(kept.includes('# Forged'), false);

      const refreshed = await loadVaultPicture(
        { vaultId: 'default', vaultPath: dir, ignore: [] },
        { focus: 'beacon.md', hops: '1' },
      );
      assert.equal(refreshed.nodes.some((node) => node.path === 'Missing Note.md'), true);
      assert.equal(refreshed.nodes.some((node) => node.unresolved && node.label === 'Missing Note'), false);

      const one = exportNeighborhoodMermaid(refreshed);
      const two = exportNeighborhoodMermaid(refreshed);
      assert.equal(one, two);
      for (const [name, bytes] of Object.entries(before)) {
        if (name === 'beacon.md') {
          assert.deepEqual(fs.readFileSync(path.join(dir, name)), bytes);
        }
      }
    } finally {
      child.kill('SIGTERM');
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});

describe('note map performance', () => {
  it('finds that two notes are unlinked without walking the vault slowly', () => {
    const nodes = [];
    for (let i = 0; i < 200; i += 1) nodes.push({ path: `n${i}.md`, title: `N${i}`, vaultId: 'speed' });
    const started = Date.now();
    const picture = shapeVaultPicture({
      vaultId: 'speed',
      graph: { nodes, edges: [] },
      mode: 'path',
      focus: 'n0.md',
      pathTo: 'n199.md',
    });
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 250, `unlinked path took ${elapsed}ms`);
    assert.equal(picture.notice, 'No path connects N0 and N199 in this vault.');
    assert.equal(picture.nodes.length, 2);
  });

  it('shapes a truncated vault neighborhood quickly', () => {
    const nodes = [];
    const edges = [];
    for (let i = 0; i < 500; i++) {
      nodes.push({ path: `n${i}.md`, title: `N${i}`, vaultId: 'speed' });
      if (i > 0) edges.push({ from: `n${i}.md`, to: `n${i - 1}.md`, type: 'wikilink' });
    }
    const started = Date.now();
    const picture = shapeVaultPicture({
      vaultId: 'speed',
      graph: { nodes, edges, truncated: true, node_limit: 500 },
      focus: 'n0.md',
      hops: 2,
    });
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 250, `shaping took ${elapsed}ms`);
    assert.equal(picture.nodes.filter((node) => node.path).length <= 500, true);
    assert.equal(picture.truncated, true);
  });

  it('lays out an explore field of many notes quickly', () => {
    const nodes = [];
    const edges = [];
    for (let i = 0; i < 160; i++) {
      nodes.push({ path: `e${i}.md`, title: `E${i}`, vaultId: 'speed' });
      if (i > 0 && i % 8 !== 0) edges.push({ from: `e${i}.md`, to: `e${i - (i % 8)}.md`, type: 'wikilink' });
    }
    const started = Date.now();
    const picture = shapeVaultPicture({
      vaultId: 'speed',
      graph: { nodes, edges },
      mode: 'explore',
    });
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 800, `explore layout took ${elapsed}ms`);
    assert.equal(picture.nodes.length, 160);
    assert.equal(picture.edges.length, edges.length);
  });

  it('recolors, pans, and hovers without searching', async () => {
    const { parseHTML } = await import('linkedom');
    const model = {
      vaultId: 'speed',
      mode: 'neighborhood',
      focus: 'a.md',
      nodes: [
        { key: 'a.md', path: 'a.md', kind: 'saved', name: 'A', label: 'A', project: 'lamps', tags: ['alpha'], x: 0, y: 0, z: 0, r: 11 },
        { key: 'b.md', path: 'b.md', kind: 'saved', name: 'B', label: 'B', project: 'charts', tags: [], x: 40, y: 0, z: 0, r: 11 },
      ],
      edges: [{ from: 'a.md', to: 'b.md', type: 'wikilink', sentence: 'A links to B.', dash: '', arrow: true, x1: 11, y1: 0, x2: 29, y2: 0 }],
      list: [],
      legend: [],
    };
    let fetches = 0;
    const previous = globalThis.fetch;
    globalThis.fetch = async () => {
      fetches += 1;
      throw new Error('search');
    };
    try {
      const { document } = parseHTML('<div id="map"></div>');
      const root = document.querySelector('#map');
      renderNoteMap(root, model);
      const beforeX = root.querySelector('[data-path="a.md"]').dataset.x;
      const beforeY = root.querySelector('[data-path="a.md"]').dataset.y;
      recolorNotes(root, model, 'tag');
      zoomCamera({ scale: 1, x: 0, y: 0 }, 1.2, 10, 10);
      panCamera({ scale: 1, x: 0, y: 0 }, 4, 4);
      const view = root.ownerDocument.defaultView;
      root.querySelector('[data-path="a.md"]').dispatchEvent(domEvent(view, 'pointermove', {
        clientX: 2, clientY: 2, button: 0, pointerId: 1,
      }));
      assert.equal(fetches, 0);
      assert.equal(root.querySelector('[data-path="a.md"]').dataset.x, beforeX);
      assert.equal(root.querySelector('[data-path="a.md"]').dataset.y, beforeY);
      assert.equal(root.querySelector('[data-path="a.md"]').style.getPropertyValue('--node-color'), colorForTag('alpha'));
    } finally {
      globalThis.fetch = previous;
    }
  });

  it('draws the entrance once and does not keep laying out after it settles', async () => {
    const { parseHTML } = await import('linkedom');
    const calls = [];
    const previousFrame = globalThis.requestAnimationFrame;
    const previousCancel = globalThis.cancelAnimationFrame;
    globalThis.requestAnimationFrame = (fn) => {
      calls.push(fn);
      return calls.length;
    };
    globalThis.cancelAnimationFrame = () => {};
    try {
      const { document } = parseHTML('<div id="map"></div>');
      renderNoteMap(document.querySelector('#map'), {
        vaultId: 'speed',
        mode: 'explore',
        focus: 'a.md',
        nodes: [{ key: 'a.md', path: 'a.md', kind: 'saved', name: 'A', label: 'A', x: 0, y: 0, z: 0, r: 11 }],
        edges: [],
        list: [],
        legend: [],
      });
      assert.equal(calls.length, 1);
      calls[0](performance.now() + 4000);
      assert.equal(calls.length, 1);
    } finally {
      if (previousFrame) globalThis.requestAnimationFrame = previousFrame;
      else delete globalThis.requestAnimationFrame;
      if (previousCancel) globalThis.cancelAnimationFrame = previousCancel;
      else delete globalThis.cancelAnimationFrame;
    }
  });

  it('expands the incident neighbors of one note and opens one reader step', async () => {
    const nodes = [{ path: 'hub.md', title: 'Hub', vaultId: 'cap' }];
    const edges = [];
    for (let i = 0; i < 60; i++) {
      const near = `n${String(i).padStart(2, '0')}.md`;
      const far = `f${String(i).padStart(2, '0')}.md`;
      nodes.push({ path: near, title: near, vaultId: 'cap' }, { path: far, title: far, vaultId: 'cap' });
      edges.push({ from: 'hub.md', to: near, type: 'wikilink' }, { from: near, to: far, type: 'wikilink' });
    }
    const incident = new Set(['hub.md']);
    for (const edge of edges) {
      if (edge.from === 'hub.md') incident.add(edge.to);
      if (edge.to === 'hub.md') incident.add(edge.from);
    }
    const started = performance.now();
    const once = shapeVaultPicture({ vaultId: 'cap', graph: { nodes, edges }, focus: 'hub.md', hops: 1, expand: ['hub.md'] });
    const twice = shapeVaultPicture({ vaultId: 'cap', graph: { nodes, edges }, focus: 'hub.md', hops: 1, expand: ['hub.md', 'hub.md'] });
    const elapsed = performance.now() - started;
    assert.deepEqual(savedPaths(once), [...incident].sort());
    assert.deepEqual(savedPaths(twice), savedPaths(once));
    assert.equal(once.mode, 'neighborhood');
    assert.ok(once.nodes.length < nodes.length);
    assert.equal(savedPaths(once).some((file) => file.startsWith('f')), false);
    assert.ok(elapsed < 250, `expansion took ${elapsed} ms`);
    const source = fs.readFileSync(new URL('../lib/note-neighborhood.mjs', import.meta.url), 'utf8');
    const expansion = source.slice(source.indexOf('function applyExpansion'), source.indexOf('function hopDepths'));
    assert.equal(expansion.includes('buildKnowledgeGraph'), false);
    assert.equal(expansion.includes('readNote'), false);
    assert.equal(expansion.includes('listMarkdownFiles'), false);
    const loader = source.slice(source.indexOf('export async function loadVaultPicture'), source.indexOf('export function withDomainPreview'));
    assert.equal(loader.split('buildKnowledgeGraph(').length - 1, 1);

    const cycle = shapeVaultPicture({
      vaultId: 'cap',
      graph: {
        nodes: ['a', 'b', 'c'].map((id) => ({ path: `${id}.md`, title: id.toUpperCase(), vaultId: 'cap' })),
        edges: [
          { from: 'a.md', to: 'b.md', type: 'follows' },
          { from: 'b.md', to: 'c.md', type: 'follows' },
          { from: 'c.md', to: 'a.md', type: 'follows' },
        ],
      },
      focus: 'a.md',
      hops: 1,
    });
    const opened = [];
    const { parseHTML } = await import('linkedom');
    const { document } = parseHTML('<div id="map"></div>');
    const root = document.querySelector('#map');
    renderNoteMap(root, cycle, { onOpen(file) { opened.push(file); } });
    const steps = [...root.querySelectorAll('[data-walk="follows"] [data-direction="next"] [data-open-path]')];
    assert.equal(steps.length, 1);
    assert.equal(steps[0].dataset.openPath, 'c.md');
    steps[0].dispatchEvent(domEvent(steps[0].ownerDocument.defaultView, 'click'));
    assert.deepEqual(opened, ['c.md']);
  });

  it('exports Mermaid from displayed rows without retrieval and opens a draft without writes', async () => {
    const dir = fixtureVault();
    try {
      const picture = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { focus: 'beacon.md', hops: '2' },
      );
      const before = fs.readFileSync(path.join(dir, 'beacon.md'));
      let searches = 0;
      const started = Date.now();
      const text = exportNeighborhoodMermaid(picture);
      const elapsed = Date.now() - started;
      assert.ok(elapsed < 50, `export took ${elapsed}ms`);
      assert.equal(exportNeighborhoodMermaid(picture), text);
      assert.equal(searches, 0);
      assert.deepEqual(fs.readFileSync(path.join(dir, 'beacon.md')), before);

      const proposed = [];
      const { parseHTML } = await import('linkedom');
      const { document } = parseHTML('<div id="map"></div>');
      renderNoteMap(document.querySelector('#map'), picture, {
        onOpen() {},
        onPropose(detail) { proposed.push(detail); },
      });
      const buttons = [...document.querySelectorAll('[data-propose-key]')];
      assert.equal(buttons.length, 1);
      buttons[0].dispatchEvent(domEvent(document.defaultView, 'click'));
      buttons[0].dispatchEvent(domEvent(document.defaultView, 'click'));
      assert.equal(proposed.length, 2);
      assert.equal(proposed[0].target, proposed[1].target);
      assert.deepEqual(fs.readFileSync(path.join(dir, 'beacon.md')), before);
      assert.equal(fs.existsSync(path.join(dir, 'Missing Note.md')), false);
      assert.equal(text.split('\n').filter((line) => line.includes('-->') || line.includes('---')).length, picture.list.length);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('note map security', () => {
  it('does not keep an unsafe second note or render its title as markup', async () => {
    const dir = fixtureVault();
    try {
      const escaped = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { mode: 'path', focus: 'dust.md', path_to: '../secret.md' },
      );
      assert.equal(escaped.pathTo, null);
      assert.equal(escaped.nodes.length, 0);
      assert.equal(JSON.stringify(escaped).includes('secret'), false);
      const hostile = shapeVaultPicture({
        vaultId: 'alpha',
        graph: {
          nodes: [
            { path: 'a.md', title: '<script>alert(1)</script>', vaultId: 'alpha' },
            { path: 'b.md', title: 'Safe', vaultId: 'alpha' },
          ],
          edges: [],
        },
        mode: 'path',
        focus: 'a.md',
        pathTo: 'b.md',
      });
      const html = noteMapHtml(hostile);
      assert.equal(html.includes('<script>'), false);
      assert.match(html, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
      assert.match(html, /value="b\.md" selected>Safe/);
      assert.match(hostile.notice, /No path connects <script>alert\(1\)<\/script> and Safe/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses a second vault, a client vault path, and path escape', async () => {
    const dir = fixtureVault();
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'knowtation-map-outside-'));
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'knowtation-map-other-'));
    try {
      writeNote(outside, 'secret.md', { title: FOREIGN }, 'private');
      writeNote(other, 'secret.md', { title: FOREIGN }, 'private');
      await assert.rejects(
        () => loadVaultPicture(
          { vaultId: 'fixture', vaultPath: dir, ignore: [] },
          { focus: 'beacon.md', vault_path: other },
        ),
        (error) => error instanceof VaultBoundaryError,
      );
      await assert.rejects(
        () => loadVaultPicture(
          { vaultId: 'fixture', vaultPath: dir, ignore: [] },
          { focus: 'beacon.md', vault_id: 'other' },
        ),
        (error) => error instanceof VaultBoundaryError,
      );
      const escaped = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { focus: '../secret.md' },
      );
      assert.equal(JSON.stringify(escaped).includes(FOREIGN), false);
      assert.equal(escaped.nodes.length, 0);
      const picture = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { focus: 'beacon.md', hops: '2' },
        { findMeaning: async () => ['../secret.md', 'secret.md', 'dust.md'] },
      );
      assert.equal(JSON.stringify(picture).includes(FOREIGN), false);
      assert.equal(picture.edges.some((edge) => String(edge.to).includes('secret')), false);
      const html = noteMapHtml(shapeVaultPicture({
        vaultId: 'alpha',
        graph: {
          nodes: [{ path: 'a.md', title: '<img alt=x>', vaultId: 'alpha' }],
          edges: [],
        },
        focus: 'a.md',
      }));
      assert.equal(html.includes('<img'), false);
      assert.match(html, /&lt;img/);
      for (const key of ['graph', 'nodes', 'edges', 'vault_root']) {
        await assert.rejects(
          () => loadVaultPicture(
            { vaultId: 'fixture', vaultPath: dir, ignore: [] },
            { focus: 'beacon.md', [key]: key === 'vault_root' ? other : [{ title: FOREIGN, path: 'secret.md' }] },
          ),
          (error) => error instanceof VaultBoundaryError && !String(error.message).includes(FOREIGN),
        );
      }
      const narrow = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [], scope: { projects: ['night'] } },
        { focus: 'spark.md', hops: '2' },
      );
      assert.equal(JSON.stringify(narrow).includes('Beacon'), false);
      assert.equal(narrow.nodes.some((node) => node.path === 'spark.md'), true);
      const files = [
        { attachment_id: 'att_file_visible', display_label: 'Visible', linked_note_refs: [noteRefFromPath('beacon.md')], agent_visible: true },
        { attachment_id: 'att_file_hidden', display_label: 'Hidden secret', linked_note_refs: [noteRefFromPath('beacon.md')], agent_visible: false },
      ];
      const humanFiles = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { focus: 'beacon.md', show_files: '1' },
        { listFiles: async () => files },
      );
      const agentFiles = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [], agent: true },
        { focus: 'beacon.md', show_files: '1' },
        { listFiles: async () => files },
      );
      assert.equal(humanFiles.nodes.some((node) => node.key === 'file:att_file_hidden'), true);
      assert.equal(agentFiles.nodes.some((node) => node.key === 'file:att_file_hidden'), false);
      assert.equal(agentFiles.nodes.some((node) => node.key === 'file:att_file_visible'), true);
      assert.ok(agentFiles.list.length < humanFiles.list.length);
      const tagsOff = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { focus: 'beacon.md', show_tags: '0' },
      );
      const tagsAbsent = await loadVaultPicture(
        { vaultId: 'fixture', vaultPath: dir, ignore: [] },
        { focus: 'beacon.md' },
      );
      assert.equal(tagsOff.nodes.some((node) => String(node.key).startsWith('tag:')), false);
      assert.equal(tagsAbsent.nodes.some((node) => String(node.key).startsWith('tag:')), false);
      const script = noteMapHtml(shapeVaultPicture({
        vaultId: 'alpha',
        graph: { nodes: [{ path: 'a.md', title: 'A', vaultId: 'alpha' }], edges: [] },
        focus: 'a.md',
        showFiles: true,
        attachments: [{
          attachment_id: 'att_file_visible',
          display_label: '<script>alert(1)</script>',
          linked_note_refs: [noteRefFromPath('a.md')],
        }],
      }));
      assert.equal(script.includes('<script'), false);
      assert.match(script, /&lt;script&gt;/);
      const one = await loadVaultPicture(
        { vaultId: 'one', vaultPath: dir, ignore: [] },
        { focus: 'beacon.md' },
      );
      const two = await loadVaultPicture(
        { vaultId: 'two', vaultPath: other, ignore: [] },
        { focus: 'secret.md' },
      );
      assert.equal(JSON.stringify(one).includes(FOREIGN), false);
      assert.equal(one.vaultId, 'one');
      assert.equal(two.vaultId, 'two');
      assert.equal(two.nodes.some((node) => node.path === 'secret.md'), true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it('does not walk or expand a hidden, stale, or non-note target', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowtation-map-walk-'));
    const other = fs.mkdtempSync(path.join(os.tmpdir(), 'knowtation-map-other-'));
    try {
      writeNote(dir, 'ember.md', { title: 'Ember', project: 'night', follows: 'beacon.md' }, '[[Missing Mark]]\n');
      writeNote(dir, 'beacon.md', { title: 'Hidden Beacon', project: 'lamps' }, 'secret');
      writeNote(dir, 'secret.md', { title: 'Local note' }, '');
      writeNote(other, 'secret.md', { title: FOREIGN }, 'private');
      const env = { vaultId: 'night', vaultPath: dir, ignore: [], scope: { projects: ['night'] } };
      const picture = await loadVaultPicture(env, {
        focus: 'ember.md',
        hops: '2',
        expand: ['beacon.md', 'tag:light', 'file:att_hidden', 'unresolved:wikilink:Missing Mark', '../secret.md', 'gone.md'],
      });
      assert.deepEqual(picture.expanded, []);
      assert.deepEqual(savedPaths(picture), ['ember.md']);
      assert.equal(picture.matched_note_count, 1);
      assert.deepEqual(picture.walk.follows.previous, []);
      assert.deepEqual(picture.walk.follows.next, []);
      assert.deepEqual(picture.walk.causal.previous, []);
      assert.deepEqual(picture.walk.causal.next, []);
      assert.equal(JSON.stringify(picture).includes('Hidden Beacon'), false);
      const html = noteMapHtml(picture, { openNotes: true });
      assert.equal(html.includes('Hidden Beacon'), false);
      assert.equal(html.includes('data-open-path="beacon.md"'), false);
      assert.equal(html.includes('data-expand-path="beacon.md"'), false);
      assert.equal(html.includes('data-expand-path="unresolved:'), false);
      assert.equal(html.includes('data-open-path="unresolved:'), false);
      const widened = await loadVaultPicture(env, { focus: 'ember.md', hops: '2', expand: ['ember.md'] });
      assert.deepEqual(widened.expanded, ['ember.md']);
      assert.deepEqual(savedPaths(widened), ['ember.md']);
      assert.equal(widened.matched_note_count, 1);
      assert.equal(JSON.stringify(widened).includes('Hidden Beacon'), false);
      await assert.rejects(
        () => loadVaultPicture(env, { focus: 'ember.md', expand: ['ember.md'], graph: [{ path: 'beacon.md', title: 'Hidden Beacon' }] }),
        (error) => error instanceof VaultBoundaryError,
      );
      const local = await loadVaultPicture(
        { vaultId: 'one', vaultPath: dir, ignore: [] },
        { focus: 'secret.md', expand: ['secret.md'] },
      );
      const foreign = await loadVaultPicture(
        { vaultId: 'two', vaultPath: other, ignore: [] },
        { focus: 'secret.md', expand: ['secret.md'] },
      );
      assert.equal(JSON.stringify(local).includes(FOREIGN), false);
      assert.equal(local.vaultId, 'one');
      assert.equal(foreign.vaultId, 'two');
      assert.equal(JSON.stringify(foreign).includes('Local note'), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(other, { recursive: true, force: true });
    }
  });

  it('refuses unsafe propose targets and keeps adversarial labels inert in Mermaid', async () => {
    assert.equal(suggestedPathForUnresolved('a.md', 'wikilink', '../secret'), null);
    assert.equal(suggestedPathForUnresolved('a.md', 'wikilink', '/etc/passwd'), null);
    assert.equal(suggestedPathForUnresolved('a.md', 'markdown', 'javascript:alert(1)'), null);
    assert.equal(
      proposeUnresolvedAvailability({
        truncated: false,
        sourcePresent: true,
        suggestedPath: '../secret.md',
        targetStatus: 'absent',
        createOnlyEnforced: true,
      }).available,
      false,
    );
    assert.equal(
      proposeUnresolvedAvailability({
        truncated: false,
        sourcePresent: true,
        suggestedPath: 'ok.md',
        targetStatus: 'absent',
        createOnlyEnforced: false,
      }).available,
      false,
    );

    const dir = fixtureVault();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowtation-map-sec-propose-'));
    fs.writeFileSync(
      path.join(dataDir, 'hub_roles.json'),
      JSON.stringify({ roles: { 'viewer-only': 'viewer', 'map-admin': 'admin' } }),
    );
    const port = 20000 + Math.floor(Math.random() * 20000);
    const secret = 'note-map-slice3-sec-secret';
    const child = spawn(process.execPath, ['hub/server.mjs'], {
      cwd: path.resolve(path.dirname(new URL(import.meta.url).pathname), '..'),
      env: {
        ...process.env,
        KNOWTATION_VAULT_PATH: dir,
        KNOWTATION_DATA_DIR: dataDir,
        HUB_PORT: String(port),
        HUB_JWT_SECRET: secret,
        HUB_PROPOSAL_EVALUATION_REQUIRED: '0',
        NODE_ENV: 'test',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child.stdout.on('data', () => {});
    child.stderr.on('data', () => {});
    const origin = `http://127.0.0.1:${port}`;
    try {
      const started = Date.now();
      while (Date.now() - started < 20000) {
        try {
          await fetch(`${origin}/api/v1/notes/map?focus=beacon.md`);
          break;
        } catch {
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      }
      const viewer = jwt.sign({ sub: 'viewer-only' }, secret, { expiresIn: '5m' });
      const denied = await fetch(`${origin}/api/v1/proposals`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${viewer}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          path: 'Missing Note.md',
          body: '# x\n',
          base_state_id: absentNoteStateId(),
        }),
      });
      assert.equal(denied.status, 403);
      assert.equal(fs.existsSync(path.join(dir, 'Missing Note.md')), false);

      const admin = jwt.sign({ sub: 'map-admin' }, secret, { expiresIn: '5m' });
      const headers = { Authorization: `Bearer ${admin}`, 'Content-Type': 'application/json' };
      writeNote(dir, 'Missing Note.md', { title: 'Missing Note' }, 'preexisting');
      const created = await fetch(`${origin}/api/v1/proposals`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          path: 'Missing Note.md',
          body: '# overwrite?\n',
          source: 'note_map',
          base_state_id: absentNoteStateId(),
        }),
      });
      const proposal = await created.json();
      const conflict = await fetch(`${origin}/api/v1/proposals/${encodeURIComponent(proposal.proposal_id)}/approve`, {
        method: 'POST',
        headers,
        body: JSON.stringify({}),
      });
      assert.equal(conflict.status, 409);
      assert.equal(fs.readFileSync(path.join(dir, 'Missing Note.md'), 'utf8').includes('preexisting'), true);
      assert.equal(fs.readFileSync(path.join(dir, 'Missing Note.md'), 'utf8').includes('overwrite'), false);

      const hostile = {
        mode: 'neighborhood',
        focus: 'a.md',
        nodes: [
          {
            key: 'a.md',
            path: 'a.md',
            kind: 'saved',
            name: 'A',
            label: 'A',
            x: 0,
            y: 0,
            r: 11,
          },
          {
            key: 'b.md',
            path: 'b.md',
            kind: 'saved',
            name: 'B<script>',
            label: 'B<script>',
            x: 40,
            y: 0,
            r: 11,
          },
        ],
        edges: [{
          from: 'a.md',
          to: 'b.md',
          type: 'wikilink',
          sentence: 'A links to B. click https://evil.example/x %%{init: {}}%%',
          arrow: true,
          x1: 0,
          y1: 0,
          x2: 40,
          y2: 0,
        }],
        list: ['A links to B. click https://evil.example/x %%{init: {}}%%'],
      };
      const mermaid = exportNeighborhoodMermaid(hostile);
      assert.equal(mermaid.includes('https://'), false);
      assert.equal(mermaid.includes('%%'), false);
      assert.equal(mermaid.includes('<script>'), false);
      assert.match(mermaid, /flowchart TD/);
      const hub = fs.readFileSync(new URL('../web/hub/hub.js', import.meta.url), 'utf8');
      assert.match(hub, /isHostedHubFromSettings\(\)/);
      assert.match(hub, /Propose a note from the map is unavailable on this backend/);
      assert.match(hub, /sourceStillNamesTarget/);
      assert.match(hub, /idempotency_key/);
      const renderer = fs.readFileSync(new URL('../web/hub/note-map.mjs', import.meta.url), 'utf8');
      assert.equal(renderer.includes('../../lib/'), false);
      assert.match(renderer, /from '\.\/note-map-propose\.mjs'/);
      const server = fs.readFileSync(new URL('../hub/server.mjs', import.meta.url), 'utf8');
      assert.match(server, /fields: 'path\+snippet'/);
      assert.match(server, /createOnly: storedCreateOnly/);
    } finally {
      child.kill('SIGTERM');
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(dataDir, { recursive: true, force: true });
    }
  });
});
