/**
 * Break a long PDF text extract into paragraphs for reading.
 * A line under 100 characters stays as it is, so a note that already has
 * short lines is unchanged. The result is plain text. It does not add HTML.
 */

const ABBREVIATIONS = new Set(['Mr', 'Mrs', 'Ms', 'Dr', 'Jr', 'Sr', 'St', 'Vs', 'Inc', 'Ltd', 'Fig', 'No']);

/**
 * @param {string} text
 * @returns {string}
 */
export function reflowExtractedText(text) {
  const raw = String(text || '').replace(/\r\n/g, '\n').replace(/\u00a0/g, ' ');
  if (!raw.trim()) return '';
  const next = raw.split('\n').map((line) => (line.length >= 100 ? reflowLongLine(line) : line));
  return next.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

/**
 * Walk one long line once. Word checks use only the letters just written.
 * @param {string} line
 * @returns {string}
 */
function isUpper(ch) {
  return ch >= 'A' && ch <= 'Z';
}

function isLower(ch) {
  return ch >= 'a' && ch <= 'z';
}

function isDigit(ch) {
  return ch >= '0' && ch <= '9';
}

function reflowLongLine(line) {
  const text = line.replace(/[ \t]{2,}/g, ' ').trim();
  const parts = [];
  let word = '';
  let prev = '';
  let before = '';
  const push = (value) => {
    parts.push(value);
    before = prev;
    prev = value.at(-1) || prev;
  };
  const breakBefore = (ch) => {
    push(`\n\n${ch}`);
    word = isUpper(ch) || isLower(ch) ? ch : '';
  };
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    const next = text[i + 1] || '';
    const after = text[i + 2] || '';
    if (ch === '•' || ch === '●') {
      push('\n\n• ');
      word = '';
      if (next === ' ') i += 1;
      continue;
    }
    if ((ch === '.' || ch === '!' || ch === '?') && isUpper(next)) {
      if (!(word.length <= 2 || ABBREVIATIONS.has(word))) {
        push(`${ch}\n\n`);
        word = '';
        continue;
      }
    }
    if ((ch === '.' || ch === '!' || ch === '?') && next === ' ' && isUpper(after)) {
      if (!(word.length <= 2 || ABBREVIATIONS.has(word))) {
        push(`${ch}\n\n${after}`);
        word = after;
        i += 2;
        continue;
      }
    }
    if (isLower(before) && isLower(prev) && isUpper(ch)) {
      breakBefore(ch);
      continue;
    }
    if (isUpper(before) && isUpper(prev) && isUpper(ch) && isLower(next)) {
      breakBefore(ch);
      continue;
    }
    if (prev === ' ' && isUpper(ch) && isUpper(next) && isLower(after)) {
      push(`${ch}\n\n`);
      word = '';
      continue;
    }
    if (isLower(prev) && isDigit(ch) && text.startsWith('%', i + 1)) {
      breakBefore(ch);
      continue;
    }
    if (ch === ' ' && word.length >= 4 && isLower(word.at(-1)) && isLower(word.at(-2)) && text.startsWith('The ', i + 1)) {
      push('\n\n');
      word = '';
      continue;
    }
    push(ch);
    if (isUpper(ch) || isLower(ch)) word += ch;
    else word = '';
  }
  return parts.join('').replace(/[ ]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}
