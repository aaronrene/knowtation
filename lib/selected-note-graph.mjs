export class GraphSelectionError extends Error {}

function dependentDistances(target, inbound) {
  const distance = new Map([[target, 0]]);
  const queue = [target];
  for (let i = 0; i < queue.length; i++) {
    const file = queue[i];
    for (const dependent of inbound.get(file) ?? []) {
      if (distance.has(dependent)) continue;
      distance.set(dependent, distance.get(file) + 1);
      queue.push(dependent);
    }
  }
  distance.delete(target);
  return distance;
}

function comparePaths(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function queryNoteGraph(mode, target, { edges, idByPath }) {
  if (mode !== 'gravity' && !idByPath.has(target)) throw new GraphSelectionError('target_unavailable');
  if (mode === 'links') {
    return {
      path: target,
      inbound: edges.filter(edge => edge.to === target),
      outbound: edges.filter(edge => edge.from === target),
    };
  }
  const inbound = new Map();
  const outbound = new Set();
  for (const { from, to } of edges) {
    if (from === to) continue; // Explicit self-links are visible, but the note is not its own dependent.
    if (!inbound.has(to)) inbound.set(to, new Set());
    inbound.get(to).add(from);
    if (from === target) outbound.add(to);
  }
  if (mode === 'deps') {
    return { path: target, outbound: [...outbound].sort(), inbound: [...(inbound.get(target) ?? [])].sort() };
  }
  if (mode === 'gravity') {
    const ranked = Array.from(idByPath.keys(), path => ({
      path,
      inbound_count: inbound.get(path)?.size ?? 0,
      dependent_count: dependentDistances(path, inbound).size,
    }));
    ranked.sort((a, b) => b.dependent_count - a.dependent_count ||
      b.inbound_count - a.inbound_count || comparePaths(a.path, b.path));
    return { notes: ranked };
  }
  if (mode !== 'impact') throw new GraphSelectionError('unknown_query');
  const affected = Array.from(dependentDistances(target, inbound), ([path, distance]) => ({ path, distance }));
  affected.sort((a, b) => a.distance - b.distance || comparePaths(a.path, b.path));
  return { path: target, affected };
}

function edgesById(snapshot) {
  const result = new Map();
  for (const edge of snapshot.edges) {
    const from = snapshot.idByPath.get(edge.from);
    const to = snapshot.idByPath.get(edge.to);
    // Valid note IDs and link types contain no NUL. Sorting these keys orders
    // edges by source, destination and type, including IDs with shared prefixes.
    const key = [from, to, edge.type].join('\0');
    result.set(key, { from, to, type: edge.type });
  }
  return result;
}

function difference(edges, other) {
  return [...edges.keys()].filter(key => !other.has(key)).sort().map(key => edges.get(key));
}

export function compareNoteGraphs(before, after) {
  const oldEdges = edgesById(before);
  const newEdges = edgesById(after);
  const renamed = [];
  for (const id of [...before.pathById.keys()].sort()) {
    const previous = before.pathById.get(id);
    const current = after.pathById.get(id);
    if (current !== undefined && previous !== current) {
      renamed.push({ id, before: previous, after: current });
    }
  }
  return { added: difference(newEdges, oldEdges), removed: difference(oldEdges, newEdges), renamed };
}
