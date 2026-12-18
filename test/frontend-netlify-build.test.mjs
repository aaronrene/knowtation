/**
 * The public homepage and the API are two Netlify sites in one repository.
 * knowtation-frontend must publish web/ and must not run the gateway build.
 * Its content security policy must allow every inline script on the homepage,
 * including the note-map module, and must keep same-origin fetches on that page.
 */

import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { parseHTML } from 'linkedom';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * @param {string} html
 * @param {'script' | 'style'} tag
 * @returns {string[]}
 */
function contentHashes(html, tag) {
  const pattern = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, 'g');
  const hashes = [];
  for (const match of html.matchAll(pattern)) {
    if (!match[1].trim()) continue;
    const digest = crypto.createHash('sha256').update(match[1]).digest('base64');
    hashes.push(`sha256-${digest}`);
  }
  return hashes;
}

/**
 * @param {string} headers
 * @param {string} blockPath
 * @returns {string}
 */
function headerBlock(headers, blockPath) {
  const marker = `\n${blockPath}\n`;
  const start = headers.indexOf(marker);
  assert.notEqual(start, -1, `missing header block ${blockPath}`);
  const rest = headers.slice(start + marker.length);
  const next = rest.search(/\n\/[^\n]*\n/);
  return next === -1 ? rest : rest.slice(0, next);
}

test('homepage Netlify config publishes web and does not build the API', () => {
  const file = fs.readFileSync(path.join(repoRoot, 'deploy/frontend/netlify.toml'), 'utf8');
  assert.match(file, /publish\s*=\s*"web"/);
  assert.doesNotMatch(file, /hub\/gateway|npm ci|netlify\/functions|publish\s*=\s*"public"/);
  const root = fs.readFileSync(path.join(repoRoot, 'netlify.toml'), 'utf8');
  assert.match(root, /publish\s*=\s*"public"/);
  assert.match(root, /functions\s*=\s*"netlify\/functions"/);
});

test('homepage login buttons start on the callback host and preserve self-hosted login', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'web/index.html'), 'utf8');
  for (const [origin, gateway] of [
    ['https://knowtation.store', 'https://api.knowtation.store'],
    ['https://www.knowtation.store', 'https://api.knowtation.store'],
    ['http://localhost:3333', 'http://localhost:3333'],
  ]) {
    const { document } = parseHTML(html);
    for (const script of document.querySelectorAll('script:not([src]):not([type])')) {
      runInNewContext(script.textContent, { document, location: new URL(origin), setInterval() {} });
    }
    for (const provider of ['google', 'github']) {
      assert.equal(document.getElementById('main-signin-' + provider).href, gateway + '/auth/login?provider=' + provider);
    }
  }
});

test('homepage security headers allow the current inline scripts and same-origin fetches', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'web/index.html'), 'utf8');
  const headers = fs.readFileSync(path.join(repoRoot, 'web/_headers'), 'utf8');
  const home = headerBlock(headers, '/');
  const index = headerBlock(headers, '/index.html');
  for (const block of [home, index]) {
    assert.match(block, /script-src-attr 'none'/);
    assert.match(block, /connect-src 'self'/);
    assert.doesNotMatch(block, /connect-src 'none'|connect-src https:/);
    for (const hash of contentHashes(html, 'script')) {
      assert.ok(block.includes(hash), `homepage policy missing ${hash}`);
    }
    for (const hash of contentHashes(html, 'style')) {
      assert.ok(block.includes(hash), `homepage policy missing ${hash}`);
    }
  }
  const hub = headerBlock(headers, '/hub/*');
  assert.match(hub, /https:\/\/api\.knowtation\.store/);
  assert.match(hub, /frame-src 'none'/);
  assert.match(headers, /X-Frame-Options: DENY/);
  assert.match(headers, /X-Content-Type-Options: nosniff/);
});

test('both hosted Hub routes allow their current inline module to load', () => {
  const html = fs.readFileSync(path.join(repoRoot, 'web/hub/index.html'), 'utf8');
  const headers = fs.readFileSync(path.join(repoRoot, 'web/_headers'), 'utf8');
  for (const route of ['/hub', '/hub/*']) {
    const scriptSources = headerBlock(headers, route).match(/\bscript-src ([^;]+)/)?.[1].split(/\s+/) ?? [];
    for (const hash of contentHashes(html, 'script')) {
      assert.ok(scriptSources.includes(`'${hash}'`), `${route} script policy missing ${hash}`);
    }
  }
});
