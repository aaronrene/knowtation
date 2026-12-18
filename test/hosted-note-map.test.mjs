/**
 * Seven-tier tests for HOSTED-MAP-b (docs/HOSTED-MAP-FREEZE.md).
 *
 * Uses fixture rows and a mocked canister/bridge fetch. Never opens a live
 * host, reads a private vault, or sets a deploy variable.
 */
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  isHostedNoteMapPath,
  ONE_VAULT_ERROR_BODY,
  pictureFromCanisterNotes,
  UNAVAILABLE_NOTICE,
  UNREADABLE_FOCUS_NOTICE,
  VaultBoundaryError,
} from '../hub/gateway/hosted-note-map.mjs';
import { noteMapHtml, readingRows } from '../web/hub/note-map.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

const SECRET = 'hosted-note-map-test-secret-32-bytes';
const GATEWAY_AUTH_SECRET = 'hosted-note-map-gw-auth-secret';
const FORBIDDEN_VAULT_KEY = ['vault', 'path'].join('_');

function signJwt(payload) {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const data = `${header}.${body}`;
  const sig = crypto.createHmac('sha256', SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function userBearer(sub = 'google:alice', role = 'editor') {
  return signJwt({ sub, role, exp: Math.floor(Date.now() / 1000) + 3600 });
}

function agentBearer(sub = 'google:alice', vaultIds = ['default']) {
  return signJwt({
    sub,
    type: 'agent_access',
    aud: 'knowtation-hub-rest',
    typ: 'kt_agent_access',
    scopes: ['vault:read'],
    vault_ids: vaultIds,
    exp: Math.floor(Date.now() / 1000) + 3600,
  });
}

function responseJson(status, payload) {
  const text = JSON.stringify(payload);
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    text: async () => text,
    json: async () => payload,
  };
}

function responseText(status, text, contentType = 'text/plain') {
  return {
    ok: status >= 200 && status < 300,
    status,
    headers: new Headers({ 'content-type': contentType }),
    text: async () => text,
    json: async () => JSON.parse(text),
  };
}

function httpGetWithBody(urlStr, headers, bodyObj) {
  const u = new URL(urlStr);
  const payload = bodyObj !== undefined ? JSON.stringify(bodyObj) : '';
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method: 'GET',
        headers: {
          ...headers,
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text,
            json: () => JSON.parse(text),
          });
        });
      },
    );
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function seededShuffle(items, seed) {
  const out = [...items];
  let s = seed >>> 0;
  for (let i = out.length - 1; i > 0; i -= 1) {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    const j = s % (i + 1);
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const FOUR_NOTE_FIXTURE = [
  {
    path: 'beacon.md',
    frontmatter: JSON.stringify({ title: 'Beacon', project: 'harbor', tags: ['signal'] }),
    body: 'See [[chart.md]] and [Chart](chart.md) for the full bearing.',
  },
  {
    path: 'chart.md',
    frontmatter: { title: 'Chart', project: 'harbor', tags: ['navigation'] },
    body: 'Soundings along the north channel.',
  },
  {
    path: 'moth.md',
    frontmatter: JSON.stringify({ title: 'Moth', project: 'garden', tags: ['night'] }),
    body: 'Drawn toward [[lamp.md]] after dusk.',
  },
  {
    path: 'lamp.md',
    frontmatter: { title: 'Lamp', project: 'garden', tags: ['night'] },
    body: 'Brass porch lantern.',
  },
];

const ALICE_COLLISION_FIXTURE = [
  {
    path: 'map',
    frontmatter: JSON.stringify({ title: 'Alice Bare Map Note', project: 'atlas' }),
    body: 'Alice bare note linking to [[./map.md]].',
  },
  {
    path: 'map.md',
    frontmatter: JSON.stringify({ title: 'Alice Markdown Map Note', project: 'atlas' }),
    body: 'Alice markdown document body.',
  },
  {
    path: 'folder/map',
    frontmatter: JSON.stringify({ title: 'Alice Nested Map Note', project: 'atlas' }),
    body: 'Alice nested map body.',
  },
  {
    path: 'Map',
    frontmatter: JSON.stringify({ title: 'Alice Capital Map Note', project: 'atlas' }),
    body: 'Alice capital Map document body.',
  },
];

const BOB_COLLISION_FIXTURE = [
  {
    path: 'map',
    frontmatter: JSON.stringify({ title: 'Bob Secret Map Title', project: 'private' }),
    body: 'Bob confidential sentence pointing to [[./bob-other.md]].',
  },
  {
    path: 'bob-other.md',
    frontmatter: JSON.stringify({ title: 'Bob Private Vault Target', project: 'private' }),
    body: 'Bob other note body.',
  },
];

// ---------------------------------------------------------------------------
// 1. Unit tier
// ---------------------------------------------------------------------------
describe('hosted-note-map: unit', () => {
  it('returns distinct wiki and markdown edges between the same pair', () => {
    const pic = pictureFromCanisterNotes('default', FOUR_NOTE_FIXTURE, { mode: 'explore' });
    assert.ok(Array.isArray(pic.nodes));
    assert.ok(Array.isArray(pic.edges));
    assert.ok(Array.isArray(pic.list));
    assert.equal(pic.list.length, pic.edges.length);
    const bcEdges = pic.edges.filter((e) => e.from === 'beacon.md' && e.to === 'chart.md');
    assert.equal(bcEdges.length, 2);
    assert.deepEqual(bcEdges.map((e) => e.type).sort(), ['markdown', 'wikilink']);
    assert.deepEqual(
      pic.list,
      pic.edges.map((e) => e.sentence),
    );
  });

  it('keeps a note stored at path "map" as a saved node, not a note document', () => {
    const pic = pictureFromCanisterNotes('default', ALICE_COLLISION_FIXTURE, { mode: 'explore' });
    assert.equal(pic.body, undefined);
    assert.equal(pic.frontmatter, undefined);
    const mapNode = pic.nodes.find((n) => n.kind === 'saved' && n.path === 'map');
    assert.ok(mapNode, 'path "map" must be a saved node');
    assert.equal(mapNode.title, 'Alice Bare Map Note');
    const edge = pic.edges.find((e) => e.from === 'map' && e.to === 'map.md' && e.type === 'wikilink');
    assert.ok(edge, 'edge from "map" to "map.md" must be preserved');
  });

  it('returns chooser notice for Neighborhood without focus and unreadable notice for unknown/unsafe focus', () => {
    const chooser = pictureFromCanisterNotes('default', FOUR_NOTE_FIXTURE, { mode: 'neighborhood' });
    assert.deepEqual(chooser.nodes, []);
    assert.deepEqual(chooser.edges, []);
    assert.deepEqual(chooser.list, []);
    assert.equal(chooser.notice, 'Choose a note to see what it touches.');
    assert.equal(chooser.choices.length, 4);

    const missing = pictureFromCanisterNotes('default', FOUR_NOTE_FIXTURE, {
      mode: 'neighborhood',
      focus: 'does-not-exist.md',
    });
    assert.deepEqual(missing.nodes, []);
    assert.equal(missing.notice, UNREADABLE_FOCUS_NOTICE);

    const unsafe = pictureFromCanisterNotes('default', FOUR_NOTE_FIXTURE, {
      mode: 'neighborhood',
      focus: '../secret.md',
    });
    assert.deepEqual(unsafe.nodes, []);
    assert.equal(unsafe.notice, UNREADABLE_FOCUS_NOTICE);

    const outOfScope = pictureFromCanisterNotes(
      'default',
      FOUR_NOTE_FIXTURE,
      { mode: 'neighborhood', focus: 'moth.md' },
      { projects: ['harbor'] },
    );
    assert.deepEqual(outOfScope.nodes, []);
    assert.equal(outOfScope.notice, UNREADABLE_FOCUS_NOTICE);
    assert.ok(!JSON.stringify(outOfScope).includes('Moth'));
  });

  it('Explore with no focus draws every visible note and empty vault is 0 notes matched', () => {
    const explore = pictureFromCanisterNotes('default', FOUR_NOTE_FIXTURE, { mode: 'explore' });
    assert.equal(explore.mode, 'explore');
    assert.equal(explore.wide, true);
    assert.equal(explore.nodes.filter((n) => n.kind === 'saved').length, 4);

    const emptyExplore = pictureFromCanisterNotes('default', [], { mode: 'explore' });
    assert.equal(emptyExplore.nodes.length, 0);
    assert.equal(emptyExplore.matched_note_count, 0);
    assert.equal(emptyExplore.matched, '0 notes matched');
    assert.notEqual(emptyExplore.notice, UNAVAILABLE_NOTICE);

    const emptyNeighborhood = pictureFromCanisterNotes('default', [], { mode: 'neighborhood' });
    assert.equal(emptyNeighborhood.notice, 'Choose a note to see what it touches.');
  });

  it('applies scope filter before edges are built', () => {
    const pic = pictureFromCanisterNotes(
      'default',
      FOUR_NOTE_FIXTURE,
      { mode: 'explore' },
      { projects: ['harbor'] },
    );
    const savedPaths = pic.nodes.filter((n) => n.kind === 'saved').map((n) => n.path).sort();
    assert.deepEqual(savedPaths, ['beacon.md', 'chart.md']);
    const serialized = JSON.stringify(pic);
    assert.ok(!serialized.includes('Moth'));
    assert.ok(!serialized.includes('Lamp'));
    assert.ok(!serialized.includes('moth.md'));

    // BV1: a scoped-out note linked from a visible Neighborhood focus must not
    // reappear as an unresolved target or sentence.
    const crossScope = [
      {
        path: 'visible.md',
        frontmatter: { title: 'Visible', project: 'harbor' },
        body: 'Refers to [[hidden-secret.md]] outside scope.',
      },
      {
        path: 'hidden-secret.md',
        frontmatter: { title: 'Hidden Secret', project: 'private' },
        body: 'Top secret.',
      },
    ];
    const scopedNeighborhood = pictureFromCanisterNotes(
      'default',
      crossScope,
      { mode: 'neighborhood', focus: 'visible.md' },
      { projects: ['harbor'] },
    );
    const scopedText = JSON.stringify(scopedNeighborhood);
    assert.ok(!scopedText.includes('hidden-secret.md'), 'scoped-out path leaked as unresolved mark');
    assert.ok(!scopedText.includes('Hidden Secret'), 'scoped-out title leaked');
    assert.equal(scopedNeighborhood.edges.length, 0);
    assert.equal(scopedNeighborhood.list.length, 0);
  });

  it('caps 501 notes at 500 sorted paths with truncation metadata', () => {
    const rows = Array.from({ length: 501 }, (_, i) => ({
      path: `n-${String(i).padStart(3, '0')}.md`,
      frontmatter: { title: `Note ${i}` },
      body: '',
    })).reverse();
    const pic = pictureFromCanisterNotes('default', rows, { mode: 'neighborhood', focus: 'n-000.md' });
    assert.equal(pic.truncated, true);
    assert.equal(pic.node_limit, 500);
    assert.equal(pic.notice, 'Graph truncated to 500 nodes; refine with list/search tools.');
    assert.equal(pic.choices.length, 500);
    assert.ok(!pic.choices.some((c) => c.path === 'n-500.md'));
    assert.ok(pic.choices.some((c) => c.path === 'n-000.md'));
    assert.ok(pic.choices.some((c) => c.path === 'n-499.md'));
  });

  it('show_files adds no file nodes and Atlas keeps filters.project null while preserving tag filter', () => {
    const pic = pictureFromCanisterNotes('default', FOUR_NOTE_FIXTURE, {
      mode: 'explore',
      show_files: '1',
      show_tags: '1',
    });
    assert.equal(pic.filters.showFiles, true);
    assert.equal(pic.nodes.some((n) => n.kind === 'file'), false);

    // BV8: string 'true' values (as parsed from HTTP queries) also enable show_tags & show_files.
    const picStrTrue = pictureFromCanisterNotes('default', FOUR_NOTE_FIXTURE, {
      mode: 'neighborhood',
      focus: 'moth.md',
      show_tags: 'true',
      show_files: 'true',
    });
    assert.equal(picStrTrue.filters.showTags, true);
    assert.equal(picStrTrue.filters.showFiles, true);
    assert.equal(picStrTrue.nodes.some((n) => n.kind === 'tag'), true);
    assert.equal(picStrTrue.nodes.some((n) => n.kind === 'file'), false);

    const atlas = pictureFromCanisterNotes('default', FOUR_NOTE_FIXTURE, {
      mode: 'atlas',
      project: 'harbor',
      tag: 'signal',
    });
    assert.equal(atlas.project, 'harbor');
    assert.equal(atlas.filters.project, null);
    assert.equal(atlas.filters.tag, 'signal');
  });

  it('omits unsafe paths and keeps the earlier row on duplicate paths', () => {
    const rows = [
      { path: '../evil.md', frontmatter: { title: 'Evil1' }, body: '' },
      { path: '/abs.md', frontmatter: { title: 'Evil2' }, body: '' },
      { path: 'a\\b.md', frontmatter: { title: 'Evil3' }, body: '' },
      { path: 'a\0b.md', frontmatter: { title: 'Evil4' }, body: '' },
      { path: './dot.md', frontmatter: { title: 'Evil5' }, body: '' },
      { path: `${'x'.repeat(513)}.md`, frontmatter: { title: 'Evil6' }, body: '' },
      { path: 'dup.md', frontmatter: { title: 'First Duplicate' }, body: '' },
      { path: 'dup.md', frontmatter: { title: 'Second Duplicate' }, body: '' },
    ];
    const pic = pictureFromCanisterNotes('default', rows, { mode: 'explore' });
    assert.equal(pic.nodes.length, 1);
    assert.equal(pic.nodes[0].path, 'dup.md');
    assert.equal(pic.nodes[0].title, 'First Duplicate');

    // BV3: malformed frontmatter or non-string/null/missing body rows are dropped as unreadable.
    const malformed = [
      { path: 'bad-json.md', frontmatter: '{not valid json', body: 'Links to [[good.md]].' },
      { path: 'bad-array.md', frontmatter: '[1, 2, 3]', body: 'Links to [[good.md]].' },
      { path: 'bad-prim.md', frontmatter: '42', body: 'Links to [[good.md]].' },
      { path: 'bad-body-num.md', frontmatter: { title: 'Bad Body Num', follows: 'good.md' }, body: 12345 },
      { path: 'bad-body-null.md', frontmatter: { title: 'Bad Body Null', follows: 'good.md' }, body: null },
      { path: 'bad-body-missing.md', frontmatter: { title: 'Bad Body Missing', follows: 'good.md' } },
      { path: 'good.md', frontmatter: { title: 'Good Note' }, body: 'Clean note.' },
    ];
    const cleaned = pictureFromCanisterNotes('default', malformed, { mode: 'explore' });
    assert.deepEqual(
      cleaned.nodes.map((n) => n.path),
      ['good.md'],
    );
    assert.equal(cleaned.edges.length, 0);
    for (const droppedPath of ['bad-json.md', 'bad-body-null.md', 'bad-body-missing.md']) {
      const focusDropped = pictureFromCanisterNotes('default', malformed, {
        mode: 'neighborhood',
        focus: droppedPath,
      });
      assert.deepEqual(focusDropped.nodes, []);
      assert.equal(focusDropped.notice, UNREADABLE_FOCUS_NOTICE);
    }

    // BV7: a readable note linking to an existing note with malformed
    // frontmatter or missing body must NOT report that target as unsaved.
    const unreadableTargetFixture = [
      {
        path: 'source.md',
        frontmatter: { title: 'Source' },
        body: 'Links to [[target.md]] and [[null-target.md]].',
      },
      {
        path: 'target.md',
        frontmatter: '{broken json',
        body: 'Existing file with broken metadata.',
      },
      {
        path: 'null-target.md',
        frontmatter: { title: 'Null Target' },
        body: null,
      },
    ];
    const withUnreadableTarget = pictureFromCanisterNotes('default', unreadableTargetFixture, {
      mode: 'neighborhood',
      focus: 'source.md',
    });
    assert.equal(withUnreadableTarget.nodes.some((n) => n.unresolved), false);
    assert.equal(withUnreadableTarget.edges.length, 0);
    assert.equal(withUnreadableTarget.list.length, 0);
    assert.ok(!JSON.stringify(withUnreadableTarget).includes('not saved'));

    // BV9: when two rows share a path and the earlier row is unreadable,
    // deduplication keeps the earlier row (which is then dropped) so the later
    // readable row cannot replace it.
    const dupUnreadableFirst = [
      { path: 'a.md', frontmatter: { title: 'Earlier Unreadable' }, body: null },
      { path: 'a.md', frontmatter: { title: 'Later Replacement' }, body: 'Links to [[b.md]].' },
      { path: 'b.md', frontmatter: { title: 'Note B' }, body: 'Links to [[a.md]].' },
    ];
    const dupExplore = pictureFromCanisterNotes('default', dupUnreadableFirst, { mode: 'explore' });
    assert.deepEqual(
      dupExplore.nodes.map((n) => n.path),
      ['b.md'],
    );
    assert.equal(dupExplore.edges.length, 0);
    assert.ok(!JSON.stringify(dupExplore).includes('Later Replacement'));
    const dupFocusB = pictureFromCanisterNotes('default', dupUnreadableFirst, {
      mode: 'neighborhood',
      focus: 'b.md',
    });
    assert.equal(dupFocusB.nodes.some((n) => n.unresolved), false);
    assert.ok(!JSON.stringify(dupFocusB).includes('not saved'));
  });

  it('throws VaultBoundaryError for truthy graph or mismatched vault_id before reading titles', () => {
    assert.throws(
      () => pictureFromCanisterNotes('default', FOUR_NOTE_FIXTURE, { graph: { nodes: [] } }),
      (err) => err instanceof VaultBoundaryError && err.code === 'one_vault',
    );
    assert.throws(
      () => pictureFromCanisterNotes('vault-a', FOUR_NOTE_FIXTURE, { vault_id: 'vault-b' }),
      (err) => err instanceof VaultBoundaryError && err.code === 'one_vault',
    );
    // BV4: explicitly empty/whitespace/null vault_id is also a refusal.
    for (const badVaultId of ['', '   ', null]) {
      assert.throws(
        () => pictureFromCanisterNotes('default', FOUR_NOTE_FIXTURE, { vault_id: badVaultId }),
        (err) => err instanceof VaultBoundaryError && err.code === 'one_vault',
      );
    }
    const sameVault = pictureFromCanisterNotes('vault-a', FOUR_NOTE_FIXTURE, {
      mode: 'explore',
      vault_id: 'vault-a',
    });
    assert.equal(sameVault.vaultId, 'vault-a');

    // BV5: valid focus keeps Atlas and Path prompts instead of unreadable-focus notice.
    const atlasNoScope = pictureFromCanisterNotes('default', FOUR_NOTE_FIXTURE, {
      mode: 'atlas',
      focus: 'beacon.md',
    });
    assert.equal(
      atlasNoScope.notice,
      'Choose one project or one folder. The atlas does not draw the whole vault.',
    );
    const pathNoGoal = pictureFromCanisterNotes('default', FOUR_NOTE_FIXTURE, {
      mode: 'path',
      focus: 'beacon.md',
    });
    assert.equal(pathNoGoal.notice, 'Choose two notes in this vault.');
  });

  it('matches exact map pathname with optional trailing slash and query only', () => {
    assert.equal(isHostedNoteMapPath('/api/v1/notes/map'), true);
    assert.equal(isHostedNoteMapPath('/api/v1/notes/map/'), true);
    assert.equal(isHostedNoteMapPath('/api/v1/notes/map?mode=explore'), true);
    assert.equal(isHostedNoteMapPath('/api/v1/notes/map.md'), false);
    assert.equal(isHostedNoteMapPath('/api/v1/notes/folder/map'), false);
    assert.equal(isHostedNoteMapPath('/api/v1/notes/map/extra'), false);
  });

  it('builds thread-mode chainNotes from kept rows sorted by date then path', () => {
    const rows = [
      {
        path: 'c-later.md',
        frontmatter: { title: 'Later', causal_chain_id: 'Chain One', date: '2026-02-01' },
        body: '',
      },
      {
        path: 'b-same-2.md',
        frontmatter: { title: 'Same 2', causal_chain_id: 'chain-one', date: '2026-01-01' },
        body: '',
      },
      {
        path: 'a-same-1.md',
        frontmatter: { title: 'Same 1', causal_chain_id: 'chain-one', date: '2026-01-01' },
        body: '',
      },
      {
        path: 'other.md',
        frontmatter: { title: 'Other', causal_chain_id: 'chain-two', date: '2026-01-01' },
        body: '',
      },
    ];
    const pic = pictureFromCanisterNotes('default', rows, { mode: 'thread', focus: 'c-later.md' });
    assert.equal(pic.mode, 'thread');
    const paths = pic.nodes.filter((n) => n.kind === 'saved').map((n) => n.path);
    assert.deepEqual(paths, ['a-same-1.md', 'b-same-2.md', 'c-later.md']);
  });
});

// ---------------------------------------------------------------------------
// 2, 4, 7. Integration, Stress (unavailable branch), and Security tiers
// ---------------------------------------------------------------------------
describe('hosted-note-map: gateway integration & security', () => {
  /** @type {import('http').Server} */
  let server;
  /** @type {string} */
  let base;
  /** @type {typeof fetch} */
  let origFetch;
  /** @type {Array<{ url: string, method: string, headers: Record<string, string> }>} */
  let calls;
  /** @type {(u: URL, method: string, headers: Record<string, string>) => Response | Promise<Response>} */
  let canisterOverride = null;
  /** @type {(sub: string) => object} */
  let contextForSub;

  const vaultStore = new Map([
    ['google:alice-owner\0default', ALICE_COLLISION_FIXTURE],
    ['google:alice-owner\0team-v2', FOUR_NOTE_FIXTURE],
    ['google:bob\0default', BOB_COLLISION_FIXTURE],
  ]);

  before(async () => {
    origFetch = globalThis.fetch.bind(globalThis);
    process.env.NETLIFY = '1';
    process.env.CANISTER_URL = 'https://mock-canister.test';
    process.env.BRIDGE_URL = 'https://mock-bridge.test';
    process.env.SESSION_SECRET = SECRET;
    process.env.CANISTER_AUTH_SECRET = GATEWAY_AUTH_SECRET;
    process.env.BILLING_ENFORCE = 'false';
    delete process.env.KNOWTATION_AIR_ENDPOINT;

    calls = [];
    contextForSub = (sub) => {
      if (sub === 'google:alice') {
        return {
          actor_sub: 'google:alice',
          effective_canister_user_id: 'google:alice-owner',
          allowed_vault_ids: ['default', 'team-v2'],
          role: 'editor',
          scope: null,
        };
      }
      if (sub === 'google:alice-scoped') {
        return {
          actor_sub: 'google:alice-scoped',
          effective_canister_user_id: 'google:alice-owner',
          allowed_vault_ids: ['team-v2'],
          role: 'viewer',
          scope: { projects: ['harbor'] },
        };
      }
      return {
        actor_sub: sub,
        effective_canister_user_id: sub,
        allowed_vault_ids: ['default'],
        role: 'editor',
        scope: null,
      };
    };

    globalThis.fetch = async (url, opts = {}) => {
      const method = opts.method || 'GET';
      const u = new URL(String(url));
      const hdrs = Object.fromEntries(
        Object.entries(opts.headers || {}).map(([k, v]) => [k.toLowerCase(), String(v)]),
      );
      calls.push({ url: u.href, method, headers: hdrs });

      if (u.origin === 'https://mock-bridge.test' && u.pathname === '/api/v1/hosted-context') {
        const auth = hdrs.authorization || '';
        const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
        const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
        return responseJson(200, contextForSub(payload.sub));
      }

      if (u.origin === 'https://mock-canister.test') {
        if (canisterOverride) {
          return canisterOverride(u, method, hdrs);
        }
        const key = `${hdrs['x-user-id']}\0${hdrs['x-vault-id'] || 'default'}`;
        const rows = vaultStore.get(key) || [];
        if (u.pathname === '/api/v1/notes' && method === 'GET') {
          return responseJson(200, { notes: rows, total: rows.length });
        }
        if (u.pathname.startsWith('/api/v1/notes/') && method === 'GET') {
          const notePath = decodeURIComponent(u.pathname.slice('/api/v1/notes/'.length));
          const found = rows.find((r) => r.path === notePath);
          if (!found) return responseJson(404, { error: 'Not found', code: 'NOT_FOUND' });
          return responseJson(200, found);
        }
      }

      return responseJson(500, { error: `unexpected ${method} ${u.href}` });
    };

    const gwEntry = pathToFileURL(path.join(projectRoot, 'hub', 'gateway', 'server.mjs')).href;
    const { app } = await import(`${gwEntry}?hostednotemap=${Date.now()}-${Math.random()}`);
    server = http.createServer(app);
    await new Promise((resolve, reject) => {
      server.listen(0, '127.0.0.1', (err) => (err ? reject(err) : resolve()));
    });
    const addr = server.address();
    assert.ok(addr && typeof addr === 'object');
    base = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(() => resolve()));
    globalThis.fetch = origFetch;
  });

  it('serves GET /api/v1/notes/map (and trailing slash) from canister list without hitting note URL', async () => {
    calls.length = 0;
    const res = await origFetch(`${base}/api/v1/notes/map?mode=explore`, {
      headers: { Authorization: `Bearer ${userBearer('google:alice')}` },
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'private, no-store');
    const body = await res.json();
    assert.ok(Array.isArray(body.nodes));
    assert.equal(body.body, undefined);
    assert.ok(body.nodes.some((n) => n.path === 'map' && n.title === 'Alice Bare Map Note'));

    const canisterCalls = calls.filter((c) => c.url.startsWith('https://mock-canister.test'));
    assert.equal(canisterCalls.length, 1);
    assert.equal(canisterCalls[0].url, 'https://mock-canister.test/api/v1/notes');
    assert.equal(canisterCalls[0].headers['x-user-id'], 'google:alice-owner');
    assert.equal(canisterCalls[0].headers['x-actor-id'], 'google:alice');
    assert.equal(canisterCalls[0].headers['x-vault-id'], 'default');
    assert.equal(canisterCalls[0].headers['x-gateway-auth'], GATEWAY_AUTH_SECRET);

    // Trailing slash also resolves to picture
    const resSlash = await origFetch(`${base}/api/v1/notes/map/?mode=explore`, {
      headers: { Authorization: `Bearer ${userBearer('google:alice')}` },
    });
    assert.equal(resSlash.status, 200);
    const bodySlash = await resSlash.json();
    assert.ok(Array.isArray(bodySlash.nodes));
  });

  it('still proxies GET /api/v1/notes/map.md to the single-note reader', async () => {
    calls.length = 0;
    const res = await origFetch(`${base}/api/v1/notes/map.md`, {
      headers: { Authorization: `Bearer ${userBearer('google:alice')}` },
    });
    assert.equal(res.status, 200);
    const doc = await res.json();
    assert.equal(doc.path, 'map.md');
    assert.equal(doc.body, 'Alice markdown document body.');

    const nestedRes = await origFetch(`${base}/api/v1/notes/folder/map`, {
      headers: { Authorization: `Bearer ${userBearer('google:alice')}` },
    });
    assert.equal(nestedRes.status, 200);
    const nestedDoc = await nestedRes.json();
    assert.equal(nestedDoc.path, 'folder/map');
    assert.equal(nestedDoc.body, 'Alice nested map body.');

    // BV2: case-sensitive path (/Map) stays on the single-note proxy, and HEAD
    // does not trigger the canister list read.
    calls.length = 0;
    const capRes = await origFetch(`${base}/api/v1/notes/Map`, {
      headers: { Authorization: `Bearer ${userBearer('google:alice')}` },
    });
    assert.equal(capRes.status, 200);
    const capDoc = await capRes.json();
    assert.equal(capDoc.path, 'Map');
    assert.equal(capDoc.body, 'Alice capital Map document body.');

    calls.length = 0;
    await origFetch(`${base}/api/v1/notes/map`, {
      method: 'HEAD',
      headers: { Authorization: `Bearer ${userBearer('google:alice')}` },
    });
    const listCalls = calls.filter(
      (c) => c.url === 'https://mock-canister.test/api/v1/notes' && c.method === 'GET',
    );
    assert.equal(listCalls.length, 0, 'HEAD /api/v1/notes/map must not trigger canister list read');
  });

  it('selects vault from X-Vault-Id and rejects disagreeing vault_id with 400 before fetch', async () => {
    calls.length = 0;
    const okRes = await origFetch(`${base}/api/v1/notes/map?mode=explore&vault_id=team-v2`, {
      headers: {
        Authorization: `Bearer ${userBearer('google:alice')}`,
        'X-Vault-Id': 'team-v2',
      },
    });
    assert.equal(okRes.status, 200);
    const okBody = await okRes.json();
    assert.equal(okBody.vaultId, 'team-v2');
    assert.ok(okBody.nodes.some((n) => n.title === 'Beacon'));

    // BV8: HTTP query string ?show_tags=true&show_files=true enables tag ring and echoes showFiles.
    const trueQueryRes = await origFetch(
      `${base}/api/v1/notes/map?mode=neighborhood&focus=moth.md&show_tags=true&show_files=true`,
      {
        headers: {
          Authorization: `Bearer ${userBearer('google:alice')}`,
          'X-Vault-Id': 'team-v2',
        },
      },
    );
    assert.equal(trueQueryRes.status, 200);
    const trueQueryBody = await trueQueryRes.json();
    assert.equal(trueQueryBody.filters.showTags, true);
    assert.equal(trueQueryBody.filters.showFiles, true);
    assert.equal(trueQueryBody.nodes.some((n) => n.kind === 'tag'), true);
    assert.equal(trueQueryBody.nodes.some((n) => n.kind === 'file'), false);

    calls.length = 0;
    const badRes = await origFetch(`${base}/api/v1/notes/map?vault_id=other-vault`, {
      headers: {
        Authorization: `Bearer ${userBearer('google:alice')}`,
        'X-Vault-Id': 'team-v2',
      },
    });
    assert.equal(badRes.status, 400);
    const badBody = await badRes.json();
    assert.deepEqual(badBody, ONE_VAULT_ERROR_BODY);
    assert.equal(calls.filter((c) => c.url.startsWith('https://mock-canister.test')).length, 0);

    // BV4: explicitly empty vault_id query is rejected with 400 before fetch.
    calls.length = 0;
    const emptyRes = await origFetch(`${base}/api/v1/notes/map?vault_id=`, {
      headers: { Authorization: `Bearer ${userBearer('google:alice')}` },
    });
    assert.equal(emptyRes.status, 400);
    assert.deepEqual(await emptyRes.json(), ONE_VAULT_ERROR_BODY);
    assert.equal(calls.filter((c) => c.url.startsWith('https://mock-canister.test')).length, 0);
  });

  it('applies hosted context scope before returning the picture', async () => {
    const res = await origFetch(`${base}/api/v1/notes/map?mode=explore`, {
      headers: {
        Authorization: `Bearer ${userBearer('google:alice-scoped')}`,
        'X-Vault-Id': 'team-v2',
      },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(body.nodes.some((n) => n.title === 'Beacon'));
    assert.ok(!JSON.stringify(body).includes('Moth'));
  });

  it('returns 200 unavailable picture without retrying note URL when canister fails', async () => {
    const failureCases = [
      () => responseJson(404, { error: 'Not found', secret: 'CANISTER_404_LEAK' }),
      () => responseJson(500, { error: 'Boom' }),
      () => responseText(200, 'not-json{{{'),
      () => responseJson(200, { notNotes: [] }),
      () => Promise.reject(Object.assign(new Error('conn refused'), { code: 'ECONNREFUSED' })),
    ];
    try {
      for (const fn of failureCases) {
        calls.length = 0;
        canisterOverride = fn;
        const res = await origFetch(`${base}/api/v1/notes/map?mode=explore`, {
          headers: { Authorization: `Bearer ${userBearer('google:alice')}` },
        });
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.deepEqual(body.nodes, []);
        assert.deepEqual(body.edges, []);
        assert.deepEqual(body.list, []);
        assert.deepEqual(body.choices, []);
        assert.deepEqual(body.direct, []);
        assert.deepEqual(body.impact, []);
        assert.equal(body.matched_note_count, 0);
        assert.equal(body.matched, '0 notes matched');
        assert.equal(body.notice, UNAVAILABLE_NOTICE);
        assert.ok(!JSON.stringify(body).includes('CANISTER_404_LEAK'));
        assert.ok(!JSON.stringify(body).includes('Not found'));
        const canisterCalls = calls.filter((c) => c.url.startsWith('https://mock-canister.test'));
        assert.equal(canisterCalls.length, 1);
        assert.equal(canisterCalls[0].url, 'https://mock-canister.test/api/v1/notes');
      }
    } finally {
      canisterOverride = null;
    }
  });

  it('returns 401 with no nodes when unauthenticated', async () => {
    calls.length = 0;
    const res = await origFetch(`${base}/api/v1/notes/map`);
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.deepEqual(body, { error: 'Unauthorized', code: 'UNAUTHORIZED' });
    assert.equal(body.nodes, undefined);
    assert.equal(calls.length, 0);
  });

  it('returns 403 with no note data for wrong allowed_vault_ids and disallowed agent_access vault', async () => {
    calls.length = 0;
    const res1 = await origFetch(`${base}/api/v1/notes/map`, {
      headers: {
        Authorization: `Bearer ${userBearer('google:alice')}`,
        'X-Vault-Id': 'forbidden-vault',
      },
    });
    assert.equal(res1.status, 403);
    assert.deepEqual(await res1.json(), {
      error: 'Access to this vault is not allowed.',
      code: 'FORBIDDEN',
    });
    assert.equal(calls.filter((c) => c.url.startsWith('https://mock-canister.test')).length, 0);

    calls.length = 0;
    const res2 = await origFetch(`${base}/api/v1/notes/map`, {
      headers: {
        Authorization: `Bearer ${agentBearer('google:alice', ['default'])}`,
        'X-Vault-Id': 'team-v2',
      },
    });
    assert.equal(res2.status, 403);
    assert.deepEqual(await res2.json(), {
      error: 'Access to this vault is not allowed.',
      code: 'FORBIDDEN',
    });
    assert.equal(calls.filter((c) => c.url.startsWith('https://mock-canister.test')).length, 0);
  });

  it('isolates two users with the same vault id and same path "map", ignoring client x-user-id header', async () => {
    const resAlice = await origFetch(`${base}/api/v1/notes/map?mode=explore`, {
      headers: {
        Authorization: `Bearer ${userBearer('google:alice')}`,
        'x-user-id': 'google:bob',
      },
    });
    const aliceText = await resAlice.text();
    const aliceJson = JSON.parse(aliceText);
    assert.equal(resAlice.status, 200);
    assert.ok(aliceText.includes('Alice Bare Map Note'));
    assert.ok(
      aliceJson.list.some(
        (s) =>
          s.includes('Alice Bare Map Note') &&
          s.includes('Alice Markdown Map Note') &&
          s.includes('with a wiki link'),
      ),
      'Alice picture must contain her expected wiki-link relationship sentence',
    );
    assert.ok(!aliceText.includes('Bob Secret Map Title'));
    assert.ok(!aliceText.includes('Bob Private Vault Target'));
    assert.ok(!aliceText.includes('bob-other.md'));
    assert.ok(!aliceText.includes('Bob confidential sentence'));

    const resBob = await origFetch(`${base}/api/v1/notes/map?mode=explore`, {
      headers: {
        Authorization: `Bearer ${userBearer('google:bob')}`,
        'x-user-id': 'google:alice-owner',
      },
    });
    const bobText = await resBob.text();
    const bobJson = JSON.parse(bobText);
    assert.equal(resBob.status, 200);
    assert.ok(bobText.includes('Bob Secret Map Title'));
    assert.ok(
      bobJson.list.some(
        (s) =>
          s.includes('Bob Secret Map Title') &&
          s.includes('Bob Private Vault Target') &&
          s.includes('with a wiki link'),
      ),
      'Bob picture must contain his expected wiki-link relationship sentence',
    );
    assert.ok(!bobText.includes('Alice Bare Map Note'));
    assert.ok(!bobText.includes('Alice Markdown Map Note'));
    assert.ok(!bobText.includes('map.md'));
    assert.ok(!bobText.includes('folder/map'));
  });

  it('rejects refused query and JSON body keys with 400 before canister fetch', async () => {
    const refusedQueryKeys = [
      `${FORBIDDEN_VAULT_KEY}=/tmp/v`,
      'vaultPath=/tmp/v',
      'vault_root=/tmp',
      'vaultRoot=/tmp',
      'second_vault=v2',
      'secondVault=v2',
      'other_vault=v2',
      'otherVault=v2',
      'graph=1',
      'nodes=1',
      'edges=1',
      'user_id=google:bob',
      'uid=google:bob',
      'x-user-id=google:bob',
      'x_user_id=google:bob',
    ];
    for (const qs of refusedQueryKeys) {
      calls.length = 0;
      const res = await origFetch(`${base}/api/v1/notes/map?${qs}`, {
        headers: { Authorization: `Bearer ${userBearer('google:alice')}` },
      });
      assert.equal(res.status, 400, `expected 400 for query ${qs}`);
      assert.deepEqual(await res.json(), ONE_VAULT_ERROR_BODY);
      assert.equal(calls.filter((c) => c.url.startsWith('https://mock-canister.test')).length, 0);
    }

    const refusedBodies = [
      { graph: {} },
      { nodes: [] },
      { edges: [] },
      { [FORBIDDEN_VAULT_KEY]: '/etc' },
      { vault_root: '/etc' },
      { second_vault: 'other' },
      { user_id: '' },
    ];
    for (const bodyObj of refusedBodies) {
      calls.length = 0;
      const res = await httpGetWithBody(
        `${base}/api/v1/notes/map`,
        { Authorization: `Bearer ${userBearer('google:alice')}` },
        bodyObj,
      );
      assert.equal(res.status, 400, `expected 400 for body ${JSON.stringify(bodyObj)}`);
      assert.deepEqual(res.json(), ONE_VAULT_ERROR_BODY);
      assert.equal(calls.filter((c) => c.url.startsWith('https://mock-canister.test')).length, 0);
    }
  });

  it('source scan: hosted-note-map.mjs avoids local vault path and loadVaultPicture; handler calls pictureFromCanisterNotes', () => {
    const helperSrc = fs.readFileSync(
      path.join(projectRoot, 'hub', 'gateway', 'hosted-note-map.mjs'),
      'utf8',
    );
    assert.ok(!helperSrc.includes(FORBIDDEN_VAULT_KEY), 'hosted-note-map.mjs must not contain forbidden key literal');
    assert.ok(
      !/['"]vault['"]\s*[+,]|['"]vault_['"]\s*\+|\.join\(\s*['"]_['"]\s*\)/.test(helperSrc),
      'hosted-note-map.mjs must not assemble the forbidden key via string concatenation or join',
    );
    assert.ok(helperSrc.includes('rejectClientVaultOverride'), 'hosted-note-map.mjs must reuse rejectClientVaultOverride');
    assert.ok(!helperSrc.includes('loadVaultPicture'), 'hosted-note-map.mjs must not reference loadVaultPicture');

    const serverSrc = fs.readFileSync(
      path.join(projectRoot, 'hub', 'gateway', 'server.mjs'),
      'utf8',
    );
    const start = serverSrc.indexOf('async function handleHostedNoteMap(');
    const end = serverSrc.indexOf("app.get('/api/v1/notes/map',", start);
    assert.ok(start !== -1 && end > start, 'handleHostedNoteMap handler must exist');
    const handlerBody = serverSrc.slice(start, end);
    assert.ok(handlerBody.includes('pictureFromCanisterNotes'));
    assert.ok(handlerBody.includes('/api/v1/notes'));
    assert.ok(!handlerBody.includes('loadVaultPicture'));
  });
});

// ---------------------------------------------------------------------------
// 2b. Integration: CANISTER_URL unset
// ---------------------------------------------------------------------------
describe('hosted-note-map: unset CANISTER_URL', () => {
  let server;
  let base;
  let origFetch;
  let prevCanister;

  before(async () => {
    origFetch = globalThis.fetch.bind(globalThis);
    prevCanister = process.env.CANISTER_URL;
    process.env.NETLIFY = '1';
    delete process.env.CANISTER_URL;
    delete process.env.BRIDGE_URL;
    process.env.SESSION_SECRET = SECRET;
    process.env.BILLING_ENFORCE = 'false';

    const gwEntry = pathToFileURL(path.join(projectRoot, 'hub', 'gateway', 'server.mjs')).href;
    const { app } = await import(`${gwEntry}?hostednotemap-nocanister=${Date.now()}-${Math.random()}`);
    server = http.createServer(app);
    await new Promise((resolve, reject) => {
      server.listen(0, '127.0.0.1', (err) => (err ? reject(err) : resolve()));
    });
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(() => resolve()));
    if (prevCanister !== undefined) process.env.CANISTER_URL = prevCanister;
    globalThis.fetch = origFetch;
  });

  it('returns 200 unavailable picture when CANISTER_URL is unset', async () => {
    const res = await origFetch(`${base}/api/v1/notes/map?mode=explore`, {
      headers: { Authorization: `Bearer ${userBearer('google:alice')}` },
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.nodes, []);
    assert.equal(body.notice, UNAVAILABLE_NOTICE);
    assert.equal(body.matched, '0 notes matched');
  });
});

// ---------------------------------------------------------------------------
// 3. End-to-end tier
// ---------------------------------------------------------------------------
describe('hosted-note-map: end-to-end', () => {
  it('renders Explore segments and connection filter for Beacon, Chart, Moth, Lamp', () => {
    const pic = pictureFromCanisterNotes('default', FOUR_NOTE_FIXTURE, { mode: 'explore' });
    const { rows } = readingRows(pic);
    const html = noteMapHtml(pic, { openNotes: true });

    const segmentLabels = [...html.matchAll(/class="note-map-segment"[^>]*aria-label="([^"]+)"/g)].map(
      (m) => m[1],
    );
    assert.equal(segmentLabels.length, 2);
    assert.ok(segmentLabels.some((l) => l.startsWith('Beacon–Chart')), `got: ${segmentLabels.join('; ')}`);
    assert.ok(segmentLabels.some((l) => l.startsWith('Moth–Lamp')), `got: ${segmentLabels.join('; ')}`);

    assert.ok(html.includes('Show connections for'));
    assert.ok(html.includes('>All connections</option>'));
    for (const title of ['Beacon', 'Chart', 'Moth', 'Lamp']) {
      assert.ok(html.includes(`>${title}</option>`), `missing filter option ${title}`);
    }

    const bcRows = rows.filter(
      (r) =>
        (r.from === 'beacon.md' && r.to === 'chart.md') ||
        (r.from === 'chart.md' && r.to === 'beacon.md'),
    );
    assert.equal(bcRows.length, 2);
    assert.ok(bcRows.some((r) => r.sentence.includes('with a wiki link')));
    assert.ok(bcRows.some((r) => r.sentence.includes('with a markdown link')));
  });
});

// ---------------------------------------------------------------------------
// 4. Stress tier
// ---------------------------------------------------------------------------
describe('hosted-note-map: stress', () => {
  it('stays within 500-node cap with a hub linked from all 500 and repeated expand', () => {
    const rows = Array.from({ length: 500 }, (_, i) => ({
      path: `s-${String(i).padStart(3, '0')}.md`,
      frontmatter: { title: `Node ${i}` },
      body: i === 0 ? 'Hub note.' : 'Links to [[s-000.md]].',
    }));
    const expand = ['s-000.md', 's-001.md', 's-000.md', 's-001.md', 's-002.md'];
    const first = pictureFromCanisterNotes('default', rows, {
      mode: 'neighborhood',
      focus: 's-000.md',
      expand,
    });
    const second = pictureFromCanisterNotes('default', rows, {
      mode: 'neighborhood',
      focus: 's-000.md',
      expand,
    });
    assert.ok(first.nodes.length <= 500);
    assert.equal(second.nodes.length, first.nodes.length);
  });
});

// ---------------------------------------------------------------------------
// 5. Data integrity tier
// ---------------------------------------------------------------------------
describe('hosted-note-map: data integrity', () => {
  it('shuffled rows produce identical nodes, edges, list, and coordinates, and preserve scope & map path', () => {
    const combined = [...FOUR_NOTE_FIXTURE, ...ALICE_COLLISION_FIXTURE];
    const shuffled = seededShuffle(combined, 42);
    const scope = { projects: ['harbor', 'atlas'] };

    const a = pictureFromCanisterNotes('default', combined, { mode: 'explore' }, scope);
    const b = pictureFromCanisterNotes('default', shuffled, { mode: 'explore' }, scope);

    assert.deepEqual(a.nodes, b.nodes);
    assert.deepEqual(a.edges, b.edges);
    assert.deepEqual(a.list, b.list);

    assert.ok(!JSON.stringify(b).includes('Moth'));
    const mapNode = b.nodes.find((n) => n.path === 'map');
    assert.ok(mapNode);
    assert.equal(mapNode.title, 'Alice Bare Map Note');
    assert.ok(b.edges.some((e) => e.from === 'map' && e.to === 'map.md'));
  });
});

// ---------------------------------------------------------------------------
// 6. Performance tier
// ---------------------------------------------------------------------------
describe('hosted-note-map: performance', () => {
  it('shapes Neighborhood (1 focus, 1 hop, 500 notes of 1 link each) in under 250 ms with no network call', () => {
    const origFetch = globalThis.fetch;
    globalThis.fetch = () => {
      throw new Error('network call forbidden in performance tier');
    };
    try {
      const rows = Array.from({ length: 500 }, (_, i) => ({
        path: `p-${String(i).padStart(3, '0')}.md`,
        frontmatter: { title: `Perf ${i}` },
        body: `See [[p-${String((i + 1) % 500).padStart(3, '0')}.md]].`,
      }));
      // Warm up remark parser once outside measured call
      pictureFromCanisterNotes('default', rows.slice(0, 2), {
        mode: 'neighborhood',
        focus: 'p-000.md',
        hops: '1',
      });
      const t0 = performance.now();
      const pic = pictureFromCanisterNotes('default', rows, {
        mode: 'neighborhood',
        focus: 'p-000.md',
        hops: '1',
      });
      const elapsed = performance.now() - t0;
      assert.equal(pic.focus, 'p-000.md');
      assert.ok(elapsed < 250, `expected < 250 ms, got ${elapsed.toFixed(1)} ms`);
    } finally {
      globalThis.fetch = origFetch;
    }
  });
});
