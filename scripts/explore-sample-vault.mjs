/**
 * Disposable Explore sample. Titles are sample project names, not a private vault.
 * Each project is written with a different saved connection, so the picture is
 * not a field of wiki links. The graph still comes from the existing link rules.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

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

/**
 * @param {number} index
 * @returns {string}
 */
function numbered(project, index) {
  return `${project}-${String(index).padStart(2, '0')}.md`;
}

/**
 * @returns {string} temporary vault directory
 */
export function createExploreSampleVault() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knowtation-explore-'));
  const projects = [
    ['sources', 'Sources'],
    ['charts', 'Charts'],
    ['history', 'History'],
    ['rooms', 'Rooms'],
    ['roads', 'Roads'],
  ];
  for (const [project, title] of projects) {
    writeNote(dir, `${project}-hub.md`, { title, project, tags: [project] }, '');
    for (let i = 1; i <= 12; i++) {
      const front = { title: `${title} ${i}`, project, tags: [project] };
      let body = '';
      if (project === 'sources') {
        body = `[${title}](${project}-hub.md)\n`;
      } else if (project === 'rooms') {
        body = `[[${project}-hub]]\n`;
        if (i % 4 === 0) body += `[[${numbered(project, i - 1)}]]\n`;
      } else if ((project === 'charts' || project === 'roads') && i >= 7) {
        body = `[[${project}-hub]]\n`;
      }
      if (project === 'history') {
        front.date = `2020-${String(i).padStart(2, '0')}-01`;
        front.causal_chain_id = 'dawn';
      }
      if (project === 'charts' && i <= 6) front.summarizes = numbered('sources', i);
      if (project === 'roads' && i === 1) front.follows = 'roads-hub.md';
      if (project === 'roads' && i > 1 && i <= 6) front.follows = numbered('roads', i - 1);
      writeNote(dir, numbered(project, i), front, body);
    }
  }
  writeNote(dir, 'charts-hub.md', {
    title: 'Charts', project: 'charts', tags: ['charts'], summarizes: 'sources-hub.md',
  }, '');
  writeNote(dir, 'roads-hub.md', {
    title: 'Roads', project: 'roads', tags: ['roads'], follows: 'history-hub.md',
  }, '');
  writeNote(dir, 'history-hub.md', {
    title: 'History', project: 'history', tags: ['history'],
  }, '[History 1](history-01.md)\n');
  writeNote(dir, 'sources-03.md', {
    title: 'Sources 3', project: 'sources', tags: ['sources'],
  }, '[Sources](sources-hub.md)\n[Charts](charts-hub.md#Glow)\n');
  writeNote(dir, 'rooms-03.md', {
    title: 'Rooms 3', project: 'rooms', tags: ['rooms'],
  }, '[[rooms-hub]]\n[Roads](roads-hub.md)\n');
  return dir;
}
