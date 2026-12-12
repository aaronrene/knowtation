import { posix as path } from 'node:path';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { wikilinkTargetKey } from './wikilink.mjs';

const parser = unified().use(remarkParse);
const wiki = /\[\[([^\[\]\r\n|#]+)(?:#[^\[\]\r\n|]*)?(?:\|[^\[\]\r\n]*)?\]\]/g;

function escaped(text, offset) {
  let start = offset;
  while (start > 0 && text[start - 1] === '\\') start--;
  return (offset - start) % 2 === 1;
}

function isLocalPath(target) {
  return target.length > 0 && !target.startsWith('/') && !/^[a-z][a-z\d+.\-]*:/i.test(target)
    && !/[\\?\x00-\x1f\x7f]/.test(target);
}

function markdownTarget(url, source) {
  let target;
  try {
    target = decodeURIComponent(url.split('#', 1)[0]);
  } catch {
    return null;
  }
  if (!isLocalPath(target) || !/\.md$/i.test(target)) return null;
  return path.join(path.dirname(source), target);
}

function wikiTarget(raw, source, byBasename) {
  const target = raw.trim();
  if (!isLocalPath(target)) return null;
  if (!target.includes('/')) return byBasename.get(wikilinkTargetKey(target));
  const file = /\.md$/i.test(target) ? target : target + '.md';
  return target.startsWith('./') || target.startsWith('../')
    ? path.join(path.dirname(source), file)
    : path.normalize(file);
}

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function compareNoteLinks(a, b) {
  return compare(a.from, b.from) || compare(a.to, b.to) || compare(a.type, b.type);
}

/** Parse literal Markdown and wiki destinations with the graph's existing syntax rules. */
export function noteLinkReferences(body) {
  if (!body.includes('[')) return [];
  const definitions = new Map(), references = [];
  const targets = new Map();
  function add(type, target) {
    targets.set(type + '\0' + target, { type, target });
  }
  const pending = [parser.parse(body)];
  while (pending.length) {
    const node = pending.pop();
    switch (node.type) {
      case 'link':
        add('markdown', node.url);
        break;
      case 'linkReference':
        references.push(node.identifier);
        break;
      case 'definition':
        if (!definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
        break;
      case 'text': {
        const raw = body.slice(node.position.start.offset, node.position.end.offset);
        for (const match of raw.matchAll(wiki)) {
          const offset = match.index;
          if (escaped(raw, offset)) continue;
          if (raw[offset - 1] === '!' && !escaped(raw, offset - 1)) continue;
          add('wikilink', match[1].trim());
        }
        break;
      }
      default:
        if (node.children) {
          for (let i = node.children.length - 1; i >= 0; i--) pending.push(node.children[i]);
        }
    }
  }
  for (const id of references) if (definitions.has(id)) add('markdown', definitions.get(id));
  return [...targets.values()];
}

/** Resolve references only among the explicitly selected logical note paths. */
export function createNoteLinkResolver(selectedPaths) {
  const paths = new Set(selectedPaths);
  const byBasename = new Map();
  for (const file of paths) {
    const key = wikilinkTargetKey(file);
    byBasename.set(key, byBasename.has(key) ? null : file);
  }
  return (from, { type, target }) => {
    const to = type === 'markdown' ? markdownTarget(target, from) : wikiTarget(target, from, byBasename);
    return paths.has(to) && to !== from ? to : null;
  };
}

/** Direct Markdown and wiki links between notes in one selected revision. */
export function buildNoteLinks(notes) {
  const resolve = createNoteLinkResolver(notes.map(note => note.path));
  const edges = [];
  for (const { path: from, body } of notes) {
    const seen = new Set();
    for (const ref of noteLinkReferences(body)) {
      const to = resolve(from, ref);
      const key = ref.type + ':' + to;
      if (to && !seen.has(key)) {
        edges.push({ from, to, type: ref.type });
        seen.add(key);
      }
    }
  }
  return edges.sort(compareNoteLinks);
}

/** Explicit follows/summarizes fields reference selected vault-relative paths. */
export function buildFrontmatterLinks(notes) {
  const edges = [];
  const pathSet = new Set(notes.map(note => note.path.replace(/\\/g, '/')));

  for (const note of notes) {
    const rel = note.path.replace(/\\/g, '/');
    for (const type of ['follows', 'summarizes']) {
      const value = note.frontmatter?.[type];
      const targets = new Set();
      for (const entry of Array.isArray(value) ? value : [value]) {
        if (typeof entry !== 'string' || !entry) continue;
        const target = entry.replace(/\\/g, '/');
        const to = pathSet.has(target) ? target : target + '.md';
        if (pathSet.has(to)) targets.add(to);
      }
      for (const to of targets) edges.push({ from: rel, to, type });
    }
  }
  return edges;
}
