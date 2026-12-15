/**
 * PDF preview reflow: turn one long extract into paragraphs without adding HTML.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, it } from 'node:test';
import { reflowExtractedText } from '../web/hub/pdf-text.mjs';

const WALL = 'I N V E S T O R P I T C H S U M M A R YStrength In Numbersbornfree The ProblemThree broken industries. One platform.Property Access is Extractive7% CAGR growth• Hidden fees Dr. Smith stayed.';

describe('pdf text unit', () => {
  it('splits a smashed extract into paragraphs and leaves a short note alone', () => {
    const text = reflowExtractedText(WALL);
    assert.match(text, /I N V E S T O R P I T C H S U M M A R Y/);
    assert.match(text, /\n\nStrength In Numbers/);
    assert.match(text, /\n\nThe Problem/);
    assert.match(text, /\n\nThree broken industries\./);
    assert.match(text, /\n\nOne platform\./);
    assert.match(text, /\n\nProperty Access/);
    assert.match(text, /\n\n7%/);
    assert.match(text, /\n\n• Hidden fees/);
    assert.match(text, /Dr\. Smith stayed\./);
    const note = '# Title\n\nA sentence that is already a paragraph. Dr. Smith stayed.\n\nAnother paragraph.\n';
    assert.equal(reflowExtractedText(note), note.trim());
  });
});

describe('pdf text integration', () => {
  it('is what the importer stores and what the preview calls', () => {
    const importer = fs.readFileSync(new URL('../lib/importers/pdf.mjs', import.meta.url), 'utf8');
    const hub = fs.readFileSync(new URL('../web/hub/hub.js', import.meta.url), 'utf8');
    const page = fs.readFileSync(new URL('../web/hub/index.html', import.meta.url), 'utf8');
    assert.match(importer, /reflowExtractedText/);
    assert.match(hub, /source === 'pdf-import'/);
    assert.match(hub, /globalThis\.reflowExtractedText/);
    assert.match(page, /reflowExtractedText/);
    assert.match(page, /globalThis\.reflowExtractedText = reflowExtractedText/);
  });
});

describe('pdf text end to end', () => {
  it('keeps the open button at the top of the writing and opens a circle from the pointer', async () => {
    const { noteMapHtml, renderNoteMap } = await import('../web/hub/note-map.mjs');
    const html = noteMapHtml({
      focus: 'pitch.md',
      choices: [{ path: 'pitch.md', title: 'PITCH DECK COMBINED' }],
      nodes: [{ key: 'pitch.md', path: 'pitch.md', kind: 'saved', label: 'PITCH DECK COMBINED', x: 0, y: 0, r: 12 }],
      edges: [],
      legend: [],
      list: [],
    }, { openNotes: true });
    const buttonAt = html.indexOf('note-map-open-primary');
    const readAt = html.indexOf('note-map-read');
    assert.ok(buttonAt > 0 && buttonAt < readAt);
    assert.match(html, /class="btn-primary"[^>]*>Open PITCH DECK COMBINED/);
    if (typeof globalThis.CSS === 'undefined' || typeof globalThis.CSS.escape !== 'function') {
      globalThis.CSS = {
        escape(value) {
          return String(value).replace(/[^a-zA-Z0-9_-]/g, (char) => `\\${char}`);
        },
      };
    }
    const { parseHTML } = await import('linkedom');
    const opened = [];
    const { document } = parseHTML('<div id="map"></div>');
    const root = document.querySelector('#map');
    renderNoteMap(root, {
      focus: 'pitch.md',
      mode: 'neighborhood',
      nodes: [{ key: 'pitch.md', path: 'pitch.md', kind: 'saved', label: 'Pitch', name: 'Pitch', x: 0, y: 0, z: 0, r: 12 }],
      edges: [],
      list: [],
      legend: [],
    }, { onOpen(path) { opened.push(path); } });
    const node = root.querySelector('[data-path="pitch.md"]');
    const view = root.ownerDocument.defaultView;
    const pointer = (type) => {
      const event = new view.Event(type, { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'button', { value: 0 });
      Object.defineProperty(event, 'pointerId', { value: 1 });
      Object.defineProperty(event, 'clientX', { value: 4 });
      Object.defineProperty(event, 'clientY', { value: 4 });
      return event;
    };
    node.dispatchEvent(pointer('pointerdown'));
    node.dispatchEvent(pointer('pointerup'));
    node.dispatchEvent(new view.Event('click', { bubbles: true }));
    assert.deepEqual(opened, ['pitch.md']);
  });
});

describe('pdf text stress', () => {
  it('reflows a long extract without growing without bound', () => {
    const chunk = 'ProblemThree broken industries. One platform.Property Access is Extractive7% growth• Hidden fees ';
    const wall = chunk.repeat(80);
    const text = reflowExtractedText(wall);
    assert.ok(text.length < wall.length * 2);
    assert.ok(text.split('\n').length > 40);
    assert.equal(text.includes('<'), false);
  });
});

describe('pdf text data integrity', () => {
  it('repeats the same paragraphs for the same extract', () => {
    const once = reflowExtractedText(WALL);
    const twice = reflowExtractedText(once);
    assert.equal(twice, once);
    assert.equal(reflowExtractedText(WALL), once);
  });
});

describe('pdf text performance', () => {
  it('reflows a large extract quickly', () => {
    const wall = 'ProblemThree broken industries. One platform. '.repeat(4000);
    const started = Date.now();
    const text = reflowExtractedText(wall);
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 250, `reflow took ${elapsed}ms`);
    assert.match(text, /\n\nThree broken industries\./);
  });
});

describe('pdf text security', () => {
  it('does not turn note text into HTML', () => {
    const hostile = `${'<script>alert(1)</script>ProblemThree '.repeat(20)}javascript:alert(1)`;
    const text = reflowExtractedText(hostile);
    assert.equal(text.includes('<script>'), true);
    assert.equal(text.includes('\n\nThree'), true);
    assert.equal(text.split('<').length, hostile.split('<').length);
    const hub = fs.readFileSync(new URL('../web/hub/hub.js', import.meta.url), 'utf8');
    assert.match(hub, /DOMPurify\.sanitize/);
  });
});
