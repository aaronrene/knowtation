import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseHTML } from 'linkedom';
import { noteMapHtml } from '../web/hub/note-map.mjs';

const web = new URL('../web/', import.meta.url);
const sample = JSON.parse(await readFile(new URL('assets/note-map-sample.json', web)));

test('the Hub lands on Map with an expanded Explore color key and folded filters', async () => {
  const { document: hub } = parseHTML(await readFile(new URL('hub/index.html', web), 'utf8'));
  assert.equal(hub.querySelector('.view-tab.active').dataset.view, 'map');
  assert.equal(hub.querySelector('#notes-view-map').classList.contains('hidden'), false);
  const { document } = parseHTML(noteMapHtml(sample, { openNotes: true }));
  const key = document.querySelector('.note-map-key');
  assert.ok(key.querySelectorAll('[data-color-key] li').length > 1);
  assert.equal(key.closest('details'), null);
  assert.ok(key.querySelector('[data-control="color"]'));
  assert.equal(document.querySelector('[data-control="filter"]').closest('details').hasAttribute('open'), false);
});

test('Chrome fits Explore on login and restores list tools when switching views', {
  skip: !process.env.KNOWTATION_BROWSER_DEPS,
}, async () => {
  const deps = process.env.KNOWTATION_BROWSER_DEPS;
  const { chromium } = await import(pathToFileURL(join(deps, 'node_modules/playwright-core/index.mjs')));
  const browser = await chromium.launch({ channel: 'chrome' });
  try {
    for (const [width, height] of [[1496, 836], [1366, 768], [390, 844]]) {
      const page = await browser.newPage({ viewport: { width, height }, reducedMotion: 'reduce' });
      const modes = [];
      await page.route('**/*', async route => {
        const url = new URL(route.request().url());
        if (url.origin !== 'http://localhost') return route.abort();
        if (url.pathname.startsWith('/api/')) {
          let json = {};
          if (url.pathname.endsWith('/settings')) json = { vault_path_display: 'canister', allowed_vault_ids: ['sample'] };
          if (url.pathname.endsWith('/notes')) json = { notes: [{ path: 'a.md' }], total: 1 };
          if (url.pathname.endsWith('/notes/map')) {
            modes.push(url.searchParams.get('mode'));
            json = sample;
          }
          return route.fulfill({ json });
        }
        const file = url.pathname === '/hub/' ? 'hub/index.html' : url.pathname.slice(1);
        return route.fulfill({ path: new URL(file, web).pathname,
          contentType: file.endsWith('.mjs') ? 'application/javascript' : undefined }).catch(() => route.abort());
      });
      await page.addInitScript(() => {
        const iat = Math.floor(Date.now() / 1000);
        const claims = { sub: 'fixture', role: 'member', type: 'session', iat, exp: iat + 3600 };
        localStorage.setItem('hub_token', 'fixture.' + btoa(JSON.stringify(claims)) + '.fixture');
      });
      await page.goto('http://localhost/hub/');
      const key = page.locator('[data-color-key]');
      await key.waitFor();
      assert.deepEqual(modes, ['explore']);
      const bounds = await page.evaluate(() => {
        const bottomNav = document.querySelector('#hub-bottom-nav').getBoundingClientRect();
        const bottom = bottomNav.height ? bottomNav.top : innerHeight;
        const rect = s => document.querySelector(s).getBoundingClientRect();
        return {
          bottom, graphTop: rect('.note-map-stage').top, graphBottom: rect('.note-map-stage').bottom,
          keyBottom: rect('[data-color-key]').bottom, guideBottom: rect('.note-map-guide').bottom,
          documentWidth: document.documentElement.scrollWidth,
        };
      });
      assert.ok(bounds.keyBottom <= bounds.graphTop && bounds.graphBottom <= bounds.bottom + 1, JSON.stringify(bounds));
      assert.ok(bounds.guideBottom <= bounds.bottom + 1 && bounds.documentWidth <= width, JSON.stringify(bounds));
      await page.locator('[data-control="color"]').selectOption('tag');
      assert.match(await key.innerText(), /#|No tag/);
      await page.locator('.note-map-filters summary').click();
      assert.equal(await page.locator('[data-control="filter"]').isVisible(), true);
      const redraw = page.waitForResponse(response => new URL(response.url()).pathname.endsWith('/notes/map'));
      await page.locator('[data-control="filter"]').selectOption('hubs');
      await redraw;
      assert.equal(await page.locator('[data-control="color"]').inputValue(), 'tag');
      await page.locator('#map-search-vault').click();
      assert.equal(await page.locator('#search-query').evaluate(input => input === document.activeElement), true);
      assert.equal(await page.locator('#search-query').isVisible(), true);
      assert.equal(await page.locator('#hub-list-sort').isVisible(), true);
      await page.locator('[data-view="map"]').click();
      await key.waitFor();
      assert.equal(modes.at(-1), 'explore');
      await page.close();
    }
  } finally {
    await browser.close();
  }
});
