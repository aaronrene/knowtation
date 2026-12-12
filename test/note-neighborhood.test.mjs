/**
 * Note map: one vault, hop limit, gravity, edge types, impact, scope, truncation.
 * The fixture vault is disposable and is not a private vault.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildKnowledgeGraph } from '../mcp/resources/graph.mjs';
import { queryNoteGraph } from '../lib/selected-note-graph.mjs';
import {
  EDGE_STYLES,
  VaultBoundaryError,
  connectionSentence,
  gravityRadius,
  headingRecordedOnReference,
  loadVaultPicture,
  pathBetween,
  shapeVaultChange,
  shapeVaultPicture,
  withDomainPreview,
} from '../lib/note-neighborhood.mjs';
import {
  nextSelectionIndex,
  noteMapHtml,
  zoomCamera,
  panCamera,
  cameraTransform,
  dragExceeded,
  pinchFactor,
  CAMERA_MAX_SCALE,
  colorForProject,
  colorsForProjects,
  projectOrbit,
  orbitStep,
  defaultOrbit,
  openingOrbit,
  claimPicture,
} from '../web/hub/note-map.mjs';

const FOREIGN = 'Foreign Quiet Title';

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

describe('note map unit', () => {
  it('sizes quiet notes below notes the vault relies on', () => {
    assert.ok(gravityRadius(0) < gravityRadius(1));
    assert.ok(gravityRadius(1) < gravityRadius(4));
    assert.equal(gravityRadius(0), gravityRadius(-1));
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
    assert.equal(preview.nodes.filter((node) => node.preview).length, 5);
    assert.ok(preview.list.some((sentence) => sentence.includes('hosts Dawn gathering') && sentence.includes('domain preview')));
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
    assert.match(css, /\.note-map\[data-mode="explore"\] \.note-map-stage svg \{[^}]*min-height: 70vh/);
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
});

describe('note map integration', () => {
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
      assert.equal(beacon.r, gravityRadius(beaconGravity.dependent_count));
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
});

describe('note map end to end', () => {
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
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('note map stress', () => {
  it('does not draw past the graph truncation', () => {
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
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('note map data integrity', () => {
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
});

describe('note map performance', () => {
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
});

describe('note map security', () => {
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
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(outside, { recursive: true, force: true });
      fs.rmSync(other, { recursive: true, force: true });
    }
  });
});
