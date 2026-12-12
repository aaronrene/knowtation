/**
 * Disposable Explore sample. Titles are sample project names, not a private vault.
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
      const name = `${project}-${String(i).padStart(2, '0')}.md`;
      let body = `[[${project}-hub]]\n`;
      if (i % 4 === 0) body += `[[${project}-${String(i - 1).padStart(2, '0')}]]\n`;
      const front = { title: `${title} ${i}`, project, tags: [project] };
      if (project === 'history') {
        front.date = `2020-0${(i % 9) + 1}-01`;
        front.causal_chain_id = 'dawn';
      }
      if (project === 'charts' && i === 1) front.summarizes = 'sources-hub.md';
      if (project === 'roads' && i === 1) front.follows = 'sources-hub.md';
      if (project === 'sources' && i === 2) body += '[Charts](charts-hub.md#Glow)\n';
      writeNote(dir, name, front, body);
    }
  }
  writeNote(dir, 'charts-hub.md', { title: 'Charts', project: 'charts', tags: ['charts'], summarizes: 'sources-hub.md' }, '[[sources-hub]]\n');
  writeNote(dir, 'roads-hub.md', { title: 'Roads', project: 'roads', tags: ['roads'], follows: 'history-hub.md' }, '[[history-hub]]\n');
  return dir;
}
