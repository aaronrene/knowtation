/**
 * Open a disposable vault in the real Explore picture.
 * Drag to move, scroll to zoom, rest the pointer on a note.
 * This is a local sample so a screenshot can be taken from the real map.
 * It does not read a private vault and it is not part of the website.
 */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadVaultPicture, withDomainPreview } from '../lib/note-neighborhood.mjs';
import { createExploreSampleVault } from './explore-sample-vault.mjs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.NOTE_MAP_PREVIEW_PORT ?? 8771);

const vault = createExploreSampleVault();
const page = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Knowtation — where the note map sits</title>
  <link rel="stylesheet" href="/hub.css">
  <style>
    body { margin: 0; background: #0a192f; color: #fafafa; font-family: "Helvetica Neue", Helvetica, Arial, sans-serif; }
    .site-bar, .app-bar { display: flex; justify-content: space-between; align-items: center; gap: 1rem; padding: 0.7rem 1.1rem; border-bottom: 1px solid #1e3a5f; }
    .site-bar strong, .app-bar strong { font-size: 1rem; }
    .sign { color: #7eb6ff; font-size: 0.85rem; }
    .frame { max-width: 1080px; margin: 0 auto; padding: 1.25rem 1.1rem 2rem; }
    .place { display: flex; gap: 0.4rem; margin: 0 0 0.8rem; }
    .place button[aria-pressed="true"] { border-color: #7eb6ff; }
    h1 { font-size: clamp(2.2rem, 5vw, 3.2rem); margin: 0 0 0.35rem; font-weight: 650; letter-spacing: -0.02em; }
    .sub { margin: 0 0 0.85rem; color: #d7e3f4; font-size: 1.12rem; }
    .sub span { color: #8ec5ff; }
    .muse-row { display: flex; flex-wrap: wrap; gap: 0.6rem 0.8rem; align-items: center; margin: 0 0 0.75rem; }
    .muse-toggle { display: inline-flex; padding: 0.2rem; border: 1px solid #1e3a5f; border-radius: 999px; background: #10243d; }
    .muse-toggle button { border: 0; background: transparent; color: #d7e3f4; border-radius: 999px; padding: 0.45rem 0.9rem; font-size: 0.95rem; cursor: pointer; }
    .muse-toggle button[aria-pressed="true"] { background: #163556; color: #fafafa; }
    .muse-toggle button[data-muse="1"]:hover,
    .muse-toggle button[data-muse="1"]:focus-visible,
    .muse-toggle button[data-muse="1"][aria-pressed="true"] {
      background: linear-gradient(100deg, #4f8cff 0%, #7c5cff 48%, #c084fc 100%);
      color: #fafafa;
      font-weight: 700;
    }
    .color-key { margin: 0; color: #d7e3f4; }
    .color-key summary { cursor: pointer; color: #8ec5ff; font-size: 0.95rem; }
    .color-key ul { margin: 0.45rem 0 0; padding: 0; list-style: none; display: grid; gap: 0.28rem; }
    .color-key li { display: flex; gap: 0.45rem; align-items: center; }
    .swatch { width: 0.75rem; height: 0.75rem; border-radius: 50%; display: inline-block; }
    .hidden-place { display: none; }
    .note-map-atlas-field, .note-map-path-field, .note-map-controls label:has([data-control="tag"]) { display: none; }
  </style>
</head>
<body>
  <header class="site-bar" data-chrome="site">
    <strong>Knowtation</strong>
    <span class="sign">Sign in with Google · Sign in with GitHub</span>
  </header>
  <header class="app-bar hidden-place" data-chrome="app">
    <strong>Knowtation</strong>
    <span class="sign">Welcome · sign in to open your own vault</span>
  </header>
  <main class="frame">
    <div class="place" role="group" aria-label="Where this picture sits">
      <button type="button" data-place="site" aria-pressed="true">Website</button>
      <button type="button" data-place="app" aria-pressed="false">App homepage</button>
    </div>
    <section data-copy="site">
      <h1>Knowtation</h1>
      <p class="sub"><span>Your notes, become known.</span> One place for you and your agents.</p>
    </section>
    <section data-copy="app" class="hidden-place">
      <h1>Knowtation</h1>
      <p class="sub"><span>Your notes, searchable.</span> One place for you and your agents.</p>
    </section>
    <div class="muse-row">
      <div class="muse-toggle" role="group" aria-label="How deep the connections go">
        <button type="button" data-muse="0" aria-pressed="true">Vault notes</button>
        <button type="button" id="muse" data-muse="1" aria-pressed="false">Muse connections</button>
      </div>
      <details class="color-key">
        <summary>What the lines and colors mean</summary>
        <ul>
          <li>Wiki link — a note links with [[brackets]]</li>
          <li>Markdown link — a note links with a normal link</li>
          <li>Follows — one note follows another</li>
          <li>Summarizes — one note summarizes another</li>
          <li>Causal chain — notes in date order in one chain</li>
          <li><span class="swatch" style="background:#5eb0ff"></span> Charts</li>
          <li><span class="swatch" style="background:#3ddc97"></span> Roads</li>
          <li><span class="swatch" style="background:#c084fc"></span> Rooms</li>
          <li><span class="swatch" style="background:#ff6b4a"></span> Sources — notes other notes point to</li>
          <li><span class="swatch" style="background:#ffb020"></span> History — notes in date order</li>
          <li>Rooms are wiki links. Sources are markdown links. Roads follow. Charts summarize. History is a causal chain.</li>
          <li>Muse connections add two examples of Community, Event, Place, Persona, and Topic.</li>
        </ul>
      </details>
    </div>
    <div id="map"></div>
  </main>
  <script type="module">
    import { renderNoteMap } from '/note-map.mjs';
    const map = document.querySelector('#map');
    const muse = document.querySelector('#muse');
    function museOn() { return muse.getAttribute('aria-pressed') === 'true'; }
    function showPlace(place) {
      document.querySelectorAll('[data-chrome], [data-copy]').forEach((node) => {
        node.classList.toggle('hidden-place', node.dataset.chrome ? node.dataset.chrome !== place : node.dataset.copy !== place);
      });
      document.querySelectorAll('[data-place]').forEach((button) => {
        button.setAttribute('aria-pressed', button.dataset.place === place ? 'true' : 'false');
      });
    }
    document.querySelectorAll('[data-place]').forEach((button) => {
      button.addEventListener('click', () => showPlace(button.dataset.place));
    });
    let requestId = 0;
    async function load(patch) {
      const mine = ++requestId;
      const params = new URLSearchParams({ mode: 'explore', ...(patch || {}) });
      if (museOn()) params.set('domain', '1');
      const response = await fetch('/picture?' + params.toString());
      if (mine !== requestId) return;
      const model = await response.json();
      if (mine !== requestId) return;
      renderNoteMap(map, model, { onChange: load });
    }
    document.querySelectorAll('[data-muse]').forEach((button) => {
      button.addEventListener('click', () => {
        const on = button.dataset.muse === '1';
        document.querySelector('[data-muse="0"]').setAttribute('aria-pressed', on ? 'false' : 'true');
        muse.setAttribute('aria-pressed', on ? 'true' : 'false');
        load();
      });
    });
    load();
  </script>
</body>
</html>`;

function sitePreviewHtml() {
  const source = fs.readFileSync(path.join(root, 'web/index.html'), 'utf8');
  if (source.includes('id="home-note-map"')) return source;
  const marker = 'Your notes, become known.</span> One place for you and your agents.</p>';
  const fold = `${marker}
      <div class="note-map-fold" id="note-map-fold">
        <div class="muse-row">
          <div class="muse-toggle" role="group" aria-label="How deep the connections go">
            <button type="button" data-muse="0" aria-pressed="true">Vault notes</button>
            <button type="button" id="muse" data-muse="1" aria-pressed="false">Muse connections</button>
          </div>
          <details class="color-key">
            <summary>What the lines and colors mean</summary>
            <ul>
              <li>Wiki link, markdown link, follows, summarizes, and causal chain are the lines.</li>
              <li>Color starts on Project. Choose Color by tag to use the first tag in alphabetical order.</li>
              <li>Muse connections draws Community, Event, Persona, Place, and Topic from the domain plan. It is not connected to Muse or MuseHub yet.</li>
            </ul>
          </details>
        </div>
        <div id="map"></div>
      </div>
      <style>
        .note-map-fold { text-align: left; margin: 0.2rem auto 1.5rem; max-width: 1080px; }
        .note-map-fold .muse-row { display: flex; flex-wrap: wrap; gap: 0.6rem 0.8rem; align-items: center; margin: 0 0 0.75rem; }
        .note-map-fold .muse-toggle { display: inline-flex; padding: 0.2rem; border: 1px solid #1e3a5f; border-radius: 999px; background: #10243d; }
        .note-map-fold .muse-toggle button { border: 0; background: transparent; color: #d7e3f4; border-radius: 999px; padding: 0.45rem 0.9rem; font-size: 0.95rem; cursor: pointer; }
        .note-map-fold .muse-toggle button[aria-pressed="true"] { background: #163556; color: #fafafa; }
        .note-map-fold .muse-toggle button[data-muse="1"]:hover,
        .note-map-fold .muse-toggle button[data-muse="1"]:focus-visible,
        .note-map-fold .muse-toggle button[data-muse="1"][aria-pressed="true"] {
          background: linear-gradient(100deg, #4f8cff 0%, #7c5cff 48%, #c084fc 100%);
          color: #fafafa;
          font-weight: 700;
        }
        .note-map-fold .color-key { margin: 0; color: #d7e3f4; }
        .note-map-fold .color-key summary { cursor: pointer; color: #8ec5ff; }
        .note-map-fold .color-key ul { margin: 0.45rem 0 0; padding: 0; list-style: none; display: grid; gap: 0.28rem; }
        .note-map-fold .note-map-atlas-field,
        .note-map-fold .note-map-path-field,
        .note-map-fold .note-map-controls label:has([data-control="tag"]) { display: none; }
      </style>`;
  if (!source.includes(marker)) return source;
  const script = `<script type="module">
    import { renderNoteMap } from '/note-map.mjs';
    const map = document.querySelector('#map');
    const muse = document.querySelector('#muse');
    function museOn() { return muse.getAttribute('aria-pressed') === 'true'; }
    let requestId = 0;
    async function load(patch) {
      const mine = ++requestId;
      const params = new URLSearchParams({ mode: 'explore', ...(patch || {}) });
      if (museOn()) params.set('domain', '1');
      const response = await fetch('/picture?' + params.toString());
      if (mine !== requestId) return;
      const model = await response.json();
      if (mine !== requestId) return;
      renderNoteMap(map, model, { onChange: load });
    }
    document.querySelectorAll('[data-muse]').forEach((button) => {
      button.addEventListener('click', () => {
        const on = button.dataset.muse === '1';
        document.querySelector('[data-muse="0"]').setAttribute('aria-pressed', on ? 'false' : 'true');
        muse.setAttribute('aria-pressed', on ? 'true' : 'false');
        load();
      });
    });
    load();
  </script>`;
  return source
    .replace('<style>', '<link rel="stylesheet" href="/hub.css">\n  <style>')
    .replace(marker, fold)
    .replace('</body>', `${script}\n</body>`);
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  if (url.pathname === '/site') {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.end(sitePreviewHtml());
    return;
  }
  if (url.pathname.startsWith('/assets/')) {
    const assets = path.join(root, 'web', 'assets') + path.sep;
    const file = path.normalize(path.join(root, 'web', url.pathname));
    if (file.startsWith(assets) && fs.existsSync(file) && fs.statSync(file).isFile()) {
      res.end(fs.readFileSync(file));
      return;
    }
    res.statusCode = 404;
    res.end('Not found');
    return;
  }
  if (/^\/(?:hub\/)?note-map(?:-propose)?\.mjs$/.test(url.pathname)) {
    res.setHeader('content-type', 'text/javascript');
    res.end(fs.readFileSync(path.join(root, 'web/hub', path.basename(url.pathname))));
    return;
  }
  if (url.pathname === '/hub/note-map.css') {
    res.setHeader('content-type', 'text/css');
    res.end(fs.readFileSync(path.join(root, 'web/hub/note-map.css')));
    return;
  }
  if (url.pathname === '/hub.css') {
    res.setHeader('content-type', 'text/css');
    res.end(fs.readFileSync(path.join(root, 'web/hub/hub.css')));
    return;
  }
  if (url.pathname === '/picture') {
    const query = Object.fromEntries(url.searchParams.entries());
    let model = await loadVaultPicture({ vaultId: 'sample', vaultPath: vault, ignore: [] }, query, {});
    if (query.domain === '1') model = withDomainPreview(model);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(model));
    return;
  }
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end(page);
});

server.listen(port, '127.0.0.1', () => {
  process.stdout.write(`Explore sample at http://127.0.0.1:${server.address().port}/\n`);
});
