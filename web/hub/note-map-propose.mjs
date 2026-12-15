/**
 * Propose-a-note helpers for unresolved map marks.
 * Served with the Hub page so the browser never fetches a private library path.
 * Pure path and availability checks only — no vault I/O.
 */

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function isSafeRelative(value) {
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (!text || text.length > 512) return false;
  if (text.includes('\0') || text.includes('\\') || text.startsWith('/')) return false;
  if (text.split('/').some((part) => part === '..' || part === '.')) return false;
  return true;
}

/**
 * Basename used to detect two vault notes that answer the same written target.
 * @param {string} target
 * @returns {string}
 */
export function unresolvedBasenameKey(target) {
  const raw = String(target || '').trim().replace(/\\/g, '/');
  const file = raw.split('/').filter(Boolean).pop() || '';
  return file.replace(/\.md$/i, '').toLowerCase();
}

/**
 * Safe vault-relative note path a reviewer may confirm for an unresolved target.
 * A basename that already matches one or more notes is ambiguous: no path is suggested.
 * Truncation, existence, and create-only checks stay outside this helper.
 * @param {string} fromPath
 * @param {string} linkType
 * @param {string} target
 * @param {{ basenameMatches?: number }} [options]
 * @returns {string|null}
 */
export function suggestedPathForUnresolved(fromPath, linkType, target, options = {}) {
  const from = String(fromPath || '').replace(/\\/g, '/').trim();
  const raw = String(target || '').trim();
  const type = String(linkType || '').trim();
  if (!from || !raw || !isSafeRelative(from)) return null;
  if (raw.includes('\0') || raw.includes('\\') || raw.startsWith('/') || raw.includes('..')) return null;
  if (/^[a-z][a-z\d+.\-]*:/i.test(raw)) return null;
  const matches = Number(options.basenameMatches);
  if (Number.isFinite(matches) && matches > 0) return null;
  let candidate = '';
  if (type === 'markdown') {
    if (!/\.md$/i.test(raw)) return null;
    const joined = raw.startsWith('./') || !raw.includes('/')
      ? [from.split('/').slice(0, -1).join('/'), raw.replace(/^\.\//, '')].filter(Boolean).join('/')
      : raw;
    candidate = joined.replace(/\\/g, '/').split('/').filter((part) => part && part !== '.').join('/');
  } else if (type === 'wikilink') {
    if (!raw.includes('/')) {
      candidate = /\.md$/i.test(raw) ? raw : `${raw}.md`;
    } else {
      const file = /\.md$/i.test(raw) ? raw : `${raw}.md`;
      candidate = file.startsWith('./')
        ? [from.split('/').slice(0, -1).join('/'), file.replace(/^\.\//, '')].filter(Boolean).join('/')
        : file.replace(/\\/g, '/');
      candidate = candidate.split('/').filter((part) => part && part !== '.').join('/');
    }
  } else {
    return null;
  }
  if (!candidate || !/\.md$/i.test(candidate) || !isSafeRelative(candidate)) return null;
  return candidate;
}

/**
 * Whether the map may offer “Propose a note” for one unresolved mark.
 * Truncation alone never proves absence. Ambiguous or unverifiable targets stay closed.
 * @param {{
 *   truncated?: boolean,
 *   sourcePresent?: boolean,
 *   suggestedPath?: string|null,
 *   targetStatus?: 'absent'|'saved'|'hidden'|'outside'|'unverifiable'|string,
 *   createOnlyEnforced?: boolean,
 * }} input
 * @returns {{ available: boolean, reason: string }}
 */
/**
 * The source body must still contain this written target, not a longer name that merely starts the same way.
 * @param {string} body
 * @param {string} type
 * @param {string} target
 * @returns {boolean}
 */
/**
 * Path the current picture still offers for this mark. A saved or ambiguous target has none.
 * @param {object} picture
 * @param {{ key?: string }} detail
 * @returns {string|null}
 */
export function freshProposePath(picture, detail) {
  const key = String(detail?.key || '');
  if (!key) return null;
  const nodes = Array.isArray(picture?.nodes) ? picture.nodes : [];
  const mark = nodes.find((node) => node && node.key === key);
  const path = mark && typeof mark.proposePath === 'string' ? mark.proposePath.trim() : '';
  return path || null;
}

export function sourceStillNamesTarget(body, type, target) {
  const text = String(body || '');
  const raw = String(target || '').trim();
  if (!raw) return false;
  if (type === 'wikilink') {
    const needle = `[[${raw}`;
    let at = text.indexOf(needle);
    while (at >= 0) {
      const next = text[at + needle.length];
      if (next === ']' || next === '|' || next === '#') return true;
      at = text.indexOf(needle, at + needle.length);
    }
    return false;
  }
  if (type === 'markdown') {
    return text.includes(`](${raw})`) || text.includes(`](<${raw}>)`);
  }
  return false;
}

export function proposeUnresolvedAvailability(input = {}) {
  if (input.createOnlyEnforced === false) {
    return { available: false, reason: 'create_only_unavailable' };
  }
  if (input.truncated === true && input.absenceConfirmed !== true) {
    return { available: false, reason: 'truncated' };
  }
  if (input.sourcePresent === false) {
    return { available: false, reason: 'source_missing' };
  }
  const path = typeof input.suggestedPath === 'string' ? input.suggestedPath.trim() : '';
  if (!path || !isSafeRelative(path)) {
    return { available: false, reason: 'unsafe_or_ambiguous' };
  }
  const status = String(input.targetStatus || '');
  if (status === 'saved' || status === 'hidden' || status === 'outside') {
    return { available: false, reason: status };
  }
  if (status !== 'absent') {
    return { available: false, reason: 'unverifiable' };
  }
  return { available: true, reason: 'ok' };
}
