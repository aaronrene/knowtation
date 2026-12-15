import { describe, it } from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const indexHtml = readFileSync(join(root, 'web', 'index.html'), 'utf8');

const hubPath = 'href="/hub/"';
const selfHostAnchor =
  'href="https://github.com/aaronrene/knowtation/blob/main/docs/TWO-PATHS-HOSTED-AND-SELF-HOSTED.md#quick-start-self-hosted"';
const aiAssistedSetup =
  'href="https://github.com/aaronrene/knowtation/blob/main/docs/AI-ASSISTED-SETUP.md"';

describe('landing Band B (Phase 2 easy start)', () => {
  it('places Band B after the GitHub badge and before deploy headlines', () => {
    const badge = indexHtml.indexOf('class="badge-wrap"');
    const bandB = indexHtml.indexOf('class="band-b-path wide"');
    const deploy = indexHtml.indexOf('class="deploy-headlines wide"');
    assert.ok(badge !== -1 && bandB !== -1 && deploy !== -1);
    assert.ok(badge < bandB && bandB < deploy);
  });

  it('includes hero-equivalent Hub and self-host quick start links inside Band B', () => {
    const bandB = indexHtml.indexOf('class="band-b-path wide"');
    const deploy = indexHtml.indexOf('class="deploy-headlines wide"');
    const slice = indexHtml.slice(bandB, deploy);
    const hubInBand = slice.indexOf(hubPath);
    const selfHostInBand = slice.indexOf(selfHostAnchor);
    const aiSetupInBand = slice.indexOf(aiAssistedSetup);
    assert.ok(hubInBand !== -1, 'Hosted Hub link missing in Band B');
    assert.ok(selfHostInBand !== -1, 'Self-host quick start link missing in Band B');
    assert.ok(aiSetupInBand !== -1, 'AI-assisted setup link missing in Band B');
    assert.ok(
      hubInBand < selfHostInBand,
      'Hosted Hub should appear before self-host quick start in Band B'
    );
  });

  it('exposes section landmark, number beside title, and three step titles', () => {
    assert.match(
      indexHtml,
      /class="band-b-path wide" aria-label="Three steps: note or import, add agents, ask your AI"/
    );
    assert.match(indexHtml, /class="band-b-step-head"/);
    assert.match(indexHtml, /class="band-b-step-title">Note \/ import</);
    assert.match(indexHtml, /class="band-b-step-title">Add agents \(desktop MCP\)</);
    assert.match(indexHtml, /class="band-b-step-title">Ask your AI</);
    assert.match(indexHtml, /\.band-b-step-marker\s*\{[^}]*font-size:\s*clamp\(/s);
  });

  it('places the note map under the title and leaves the rest of the page in order', () => {
    const title = indexHtml.indexOf('<h1 class="hero-title-main-only">');
    const map = indexHtml.indexOf('id="home-note-map"');
    const messages = indexHtml.indexOf('<div class="hero-messages">');
    const rings = indexHtml.indexOf('<div class="landing-ecosystem"');
    const bandB = indexHtml.indexOf('class="band-b-path wide"');
    assert.ok(title !== -1 && map !== -1 && messages !== -1 && rings !== -1 && bandB !== -1);
    assert.ok(title < map && map < messages && messages < rings && rings < bandB);
    assert.match(indexHtml, /href="\/hub\/note-map\.css(?:\?v=[^"]+)?"/);
    assert.match(indexHtml, /from '\/hub\/note-map\.mjs'/);
    const sample = JSON.parse(readFileSync(join(root, 'web', 'assets', 'note-map-sample.json'), 'utf8'));
    const domain = JSON.parse(readFileSync(join(root, 'web', 'assets', 'note-map-sample-domain.json'), 'utf8'));
    assert.equal(sample.mode, 'explore');
    assert.ok(sample.nodes.length > 10 && sample.edges.length > 10);
    assert.equal(domain.nodes.filter((node) => node.preview).length, 10);
    const counts = {};
    for (const edge of sample.edges) counts[edge.type] = (counts[edge.type] || 0) + 1;
    for (const type of ['wikilink', 'markdown', 'follows', 'summarizes', 'causal_chain']) {
      assert.ok(counts[type] >= 4, `${type} has ${counts[type] || 0}`);
    }
    assert.ok(counts.wikilink / sample.edges.length < 0.5);
    assert.ok(domain.list.some((sentence) => sentence.includes('Book circle')));
    assert.equal(JSON.stringify(sample).includes('/Users/'), false);
    assert.equal(JSON.stringify(domain).includes('/tmp/'), false);
  });

  it('meta description mentions proposals and human approval', () => {
    assert.match(
      indexHtml,
      /<meta name="description" content="[^"]*proposals need human approval[^"]*">/
    );
  });
});
