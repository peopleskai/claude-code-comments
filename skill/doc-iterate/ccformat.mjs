// ccformat: parse, strip, encode and insert cc review comments in a Markdown note. Pure ESM, no deps.
//
// Grammar (every marker on one line):
//   note   = "{>>cc-" id " " kind ": " body "<<}"     id = [a-z0-9]{4}; body is encoded, never holds "<<}" or "\n"
//   kind   = question | comment | research | reply
//   anchor = [ "{==" text "==}" ] note+               all notes of an anchor share one id
//   point  = an anchor with no text, inserted as "\n\n" indent note+ at the end of a block's last line

/** @typedef {'question'|'comment'|'research'} UserKind */
/** @typedef {UserKind|'reply'} Kind */
/** @typedef {{id: string, kind: Kind, body: string, from: number, to: number}} Note */
/** @typedef {{from: number, to: number, text: string|null, textFrom: number, textTo: number, notes: Note[], line: number, point: boolean, pointFrom?: number}} Anchor */
/** @typedef {{id: string, kind: UserKind, anchor: Anchor, status: 'open'|'waiting'}} Thread */
/** @typedef {{line: number, col: number, reason: string}} Malformed */
/** @typedef {{threads: Thread[], malformed: Malformed[]}} Parsed */
/** @typedef {{type: 'inline', from: number, to: number} | {type: 'point', afterOffset: number, indent: string, quote: string} | {type: 'existing', thread: Thread}} Placement */
/** @typedef {{from: number, to: number, insert: string}} Change */

export const NOTE = () => /\{>>cc-([a-z0-9]{4}) (question|comment|research|reply): ((?:(?!<<\})[^\n])*)<<\}/g;
export const RUN = () => /(?:\{==((?:(?!\{==|==\})[^\n])+)==\})?((?:\{>>cc-[a-z0-9]{4} [a-z]+: (?:(?!<<\})[^\n])*<<\})+)/g;
export const LOOSE = () => /\{>>cc-/g;
export const ITEM = /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+|$)/;
export const HEADING = /^ {0,3}#{1,6}(?:[ \t]|$)/;
const STARTER = /^[ \t]*(?:(?:[-*+]|\d{1,9}[.)])(?:[ \t]|$)|`{3,}|~{3,})|^ {0,3}#{1,6}(?:[ \t]|$)/;

/** @type {Record<string, string>} */
const ENC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '%': '&#37;', $: '&#36;', '[': '&#91;', ']': '&#93;', '=': '&#61;', '~': '&#126;', '|': '&#124;', '`': '&#96;', '\n': '<br>' };
/** @type {Record<string, string>} */
const NAMED = { amp: '&', lt: '<', gt: '>' };

/** @param {string} s */
export const encode = (s) => s.replace(/[&<>%$[\]=~|`\n]/g, (c) => ENC[c]);

/** @param {string} s */
export const decode = (s) =>
  s.replace(/&(amp|lt|gt|#\d+);|<br>/g, (m, e) => {
    if (!e) return '\n';
    if (NAMED[e]) return NAMED[e];
    const n = Number(e.slice(1));
    return n <= 0x10ffff ? String.fromCodePoint(n) : m;
  });

/** Column of the end of a leading whitespace string, tabs to multiples of 4. @param {string} ws */
export const col = (ws) => {
  let c = 0;
  for (const ch of ws) c = ch === '\t' ? c + 4 - (c % 4) : c + 1;
  return c;
};

/**
 * Masks frontmatter, fenced code (any indent), indented code, inline code, $$ and %% blocks.
 * @param {string} doc
 * @returns {{text: string, ranges: [number, number][]}} text has every masked char except "\n" replaced by a space
 */
export function mask(doc) {
  /** @type {[number, number][]} */
  const ranges = [];
  const lines = doc.split('\n');
  const starts = [];
  for (let i = 0, o = 0; i < lines.length; o += lines[i].length + 1, i++) starts.push(o);
  const end = (/** @type {number} */ j) => starts[j] + lines[j].length;
  let i = 0;
  if (/^---[ \t]*$/.test(lines[0])) {
    for (let j = 1; j < lines.length; j++) {
      if (/^(---|\.\.\.)[ \t]*$/.test(lines[j])) { ranges.push([0, end(j)]); i = j + 1; break; }
    }
  }
  /** @type {number[]} content columns of the open list items */
  const stack = [];
  let prevBlank = true, prevCode = false;
  for (; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) { prevBlank = true; continue; }
    const w = col(/^[ \t]*/.exec(line)?.[0] ?? '');
    const item = ITEM.exec(line);
    if (item || prevBlank) while (stack.length && stack[stack.length - 1] > w) stack.pop();
    const base = stack.length ? stack[stack.length - 1] : 0;
    const fence = /^[ \t]*(`{3,}|~{3,})/.exec(line);
    if (fence && !(fence[1][0] === '`' && line.slice(fence[0].length).includes('`'))) {
      const close = new RegExp(`^[ \\t]*${fence[1][0]}{${fence[1].length},}[ \\t]*$`);
      let j = i + 1;
      while (j < lines.length && !close.test(lines[j])) j++;
      j = Math.min(j, lines.length - 1);
      ranges.push([starts[i], end(j)]);
      i = j;
      prevBlank = prevCode = false;
      continue;
    }
    if ((prevBlank || prevCode) && w >= base + 4) {
      if (prevCode) ranges[ranges.length - 1][1] = end(i);
      else ranges.push([starts[i], end(i)]);
      prevCode = true;
      prevBlank = false;
      continue;
    }
    if (item) stack.push(col(item[0]));
    prevBlank = prevCode = false;
  }
  const blocked = blank(doc, ranges);
  const re = /`+|\$\$|%%/g;
  for (let m; (m = re.exec(blocked)); ) {
    const tok = m[0];
    let close = -1;
    if (tok[0] === '`') {
      const bt = /`+/g;
      bt.lastIndex = m.index + tok.length;
      for (let n; (n = bt.exec(blocked)); ) if (n[0].length === tok.length) { close = n.index + tok.length; break; }
      if (close > 0 && /\n[ \t]*\n/.test(blocked.slice(m.index, close))) close = -1;
    } else {
      const k = blocked.indexOf(tok, m.index + 2);
      if (k >= 0) close = k + 2;
    }
    if (close > 0) { ranges.push([m.index, close]); re.lastIndex = close; }
  }
  ranges.sort((a, b) => a[0] - b[0]);
  return { text: blank(doc, ranges), ranges };
}

/** @param {string} doc @param {[number, number][]} ranges disjoint */
function blank(doc, ranges) {
  let out = '', p = 0;
  for (const [a, b] of [...ranges].sort((x, y) => x[0] - y[0])) {
    out += doc.slice(p, a) + doc.slice(a, b).replace(/[^\n]/g, ' ');
    p = b;
  }
  return out + doc.slice(p);
}

/** @param {string} doc */
function lineCol(doc) {
  const nl = [];
  for (let i = doc.indexOf('\n'); i >= 0; i = doc.indexOf('\n', i + 1)) nl.push(i);
  return (/** @type {number} */ o) => {
    let lo = 0, hi = nl.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (nl[mid] < o) lo = mid + 1; else hi = mid; }
    return { line: lo + 1, col: o - (lo ? nl[lo - 1] + 1 : 0) + 1 };
  };
}

/** @param {string} doc @returns {Parsed} */
export function parse(doc) {
  const m = mask(doc).text;
  const at = lineCol(doc);
  /** @type {Malformed[]} */
  const malformed = [];
  const bad = (/** @type {number} */ o, /** @type {string} */ reason) => malformed.push({ ...at(o), reason });
  const noteStarts = new Set([...m.matchAll(NOTE())].map((n) => n.index));
  for (const h of m.matchAll(LOOSE())) if (!noteStarts.has(h.index)) bad(h.index, 'unparsable {>>cc- note');
  /** @type {Thread[]} */
  const threads = [];
  const seen = new Set();
  for (const r of m.matchAll(RUN())) {
    const from = r.index, to = from + r[0].length, notesFrom = to - r[2].length;
    /** @type {Note[]} */
    const notes = [];
    const re = new RegExp(NOTE().source, 'y');
    let p = 0;
    for (let n; (n = re.exec(r[2])); p = re.lastIndex) {
      const bodyFrom = notesFrom + n.index + n[0].length - 3 - n[3].length;
      notes.push({ id: n[1], kind: /** @type {Kind} */ (n[2]), body: decode(doc.slice(bodyFrom, bodyFrom + n[3].length)), from: notesFrom + n.index, to: notesFrom + re.lastIndex });
    }
    if (p !== r[2].length) continue;
    const id = notes[0].id;
    if (notes.some((n) => n.id !== id)) { bad(from, 'notes with different ids in one anchor'); continue; }
    if (notes[0].kind === 'reply') { bad(from, `cc-${id} starts with a reply`); continue; }
    if (seen.has(id)) { bad(from, `cc-${id} has more than one anchor`); continue; }
    seen.add(id);
    const point = r[1] === undefined;
    const textTo = point ? from : from + 3 + r[1].length;
    /** @type {Anchor} */
    const anchor = { from, to, text: point ? null : doc.slice(from + 3, textTo), textFrom: point ? from : from + 3, textTo, notes, line: at(from).line, point };
    const ls = doc.lastIndexOf('\n', from - 1) + 1;
    if (point && ls >= 2 && doc[ls - 2] === '\n' && /^[ \t]*$/.test(doc.slice(ls, from)) && (to === doc.length || doc[to] === '\n')) anchor.pointFrom = ls - 2;
    threads.push({ id, kind: /** @type {UserKind} */ (notes[0].kind), anchor, status: notes[notes.length - 1].kind === 'reply' ? 'waiting' : 'open' });
  }
  malformed.sort((a, b) => a.line - b.line || a.col - b.col);
  return { threads, malformed };
}

/**
 * The raw span that resolving a thread replaces, and the highlight it keeps (the §1.2 strip rules).
 * @param {string} doc @param {Anchor} a
 * @returns {{from: number, to: number, keep?: [number, number]}}
 */
function removal(doc, a) {
  if (!a.point) return { from: a.from, to: a.to, keep: [a.textFrom, a.textTo] };
  if (a.pointFrom !== undefined) return { from: a.pointFrom, to: a.to };
  const ls = doc.lastIndexOf('\n', a.from - 1) + 1, le = doc.indexOf('\n', a.to);
  const e = le < 0 ? doc.length : le;
  if (/^[ \t]*$/.test(doc.slice(ls, a.from) + doc.slice(a.to, e))) return le >= 0 ? { from: ls, to: le + 1 } : { from: Math.max(ls - 1, 0), to: e };
  return { from: a.from, to: a.to };
}

/** @param {string} doc @returns {{text: string, map: number[]}} map[i] is the raw offset of text[i]; map[text.length] = doc.length */
export function strip(doc) {
  let text = '', p = 0;
  /** @type {number[]} */
  const map = [];
  const copy = (/** @type {number} */ a, /** @type {number} */ b) => {
    text += doc.slice(a, b);
    for (let i = a; i < b; i++) map.push(i);
  };
  for (const t of parse(doc).threads) {
    const s = removal(doc, t.anchor);
    copy(p, Math.max(s.from, p));
    if (s.keep) copy(s.keep[0], s.keep[1]);
    p = Math.max(p, s.to);
  }
  copy(p, doc.length);
  map.push(doc.length);
  return { text, map };
}

/** @param {string} id @param {Kind} kind @param {string} body decoded */
export const serializeNote = (id, kind, body) => `{>>cc-${id} ${kind}: ${encode(body)}<<}`;

/** @param {string} doc @param {() => number} [rand] uniform in [0, 1) */
export function newId(doc, rand = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32) {
  const abc = 'abcdefghijklmnopqrstuvwxyz0123456789';
  for (;;) {
    let id = '';
    for (let i = 0; i < 4; i++) id += abc[Math.floor(rand() * 36)];
    if (!doc.includes(`cc-${id}`)) return id;
  }
}

/**
 * Changes, in original-doc offsets, that add a note: a new inline or point anchor, or a follow-up on an existing thread.
 * @param {string} doc @param {Placement} p @param {Kind} kind @param {string} body decoded @param {string} [id]
 * @returns {Change[]}
 */
export function insertChanges(doc, p, kind, body, id = newId(doc)) {
  if (p.type === 'inline') return [{ from: p.from, to: p.from, insert: '{==' }, { from: p.to, to: p.to, insert: '==}' + serializeNote(id, kind, body) }];
  if (p.type === 'point') return [{ from: p.afterOffset, to: p.afterOffset, insert: '\n\n' + p.indent + serializeNote(id, kind, decode(p.quote) + body) }];
  return [{ from: p.thread.anchor.to, to: p.thread.anchor.to, insert: serializeNote(p.thread.id, kind, body) }];
}

/** The exact raw anchor: from "{==" (or the "\n\n" of a point anchor) to the end of its last note. @param {string} doc @param {Thread} t */
export const anchorRaw = (doc, t) => doc.slice(t.anchor.pointFrom ?? t.anchor.from, t.anchor.to);

/** The raw string that resolving the thread replaces with its highlight text ("" for a point anchor). @param {string} doc @param {Thread} t */
export function removeString(doc, t) {
  const s = removal(doc, t.anchor);
  return doc.slice(s.from, s.to);
}

/** @param {string} doc @param {Thread} t @returns {Change[]} */
export function threadRemoveChanges(doc, t) {
  const s = removal(doc, t.anchor);
  return [{ from: s.from, to: s.to, insert: t.anchor.text ?? '' }];
}

/**
 * Offset of the end of the last line of the block (paragraph, list item, table, fence or other masked block, heading line) holding offset.
 * @param {string} doc @param {number} offset @param {[number, number][]} [ranges] mask(doc).ranges, when the caller has them
 */
export function blockEnd(doc, offset, ranges = mask(doc).ranges) {
  const lineEnd = (/** @type {number} */ o) => { const e = doc.indexOf('\n', o); return e < 0 ? doc.length : e; };
  const multi = (/** @type {number} */ s, /** @type {number} */ e) => ranges.find(([a, b]) => a <= e && b >= s && doc.slice(a, b).includes('\n'));
  let ls = doc.lastIndexOf('\n', offset - 1) + 1, le = lineEnd(offset);
  const r = multi(ls, le);
  if (r) return lineEnd(r[1]);
  if (!doc.slice(ls, le).trim()) return le;
  while (le < doc.length) {
    const ns = le + 1, ne = lineEnd(ns), next = doc.slice(ns, ne);
    if (!next.trim() || HEADING.test(doc.slice(ls, le)) || STARTER.test(next) || multi(ns, ne)) break;
    ls = ns;
    le = ne;
  }
  return le;
}

/**
 * Offset of the start of the first line of the block holding offset: the inverse of blockEnd.
 * @param {string} doc @param {number} offset @param {[number, number][]} [ranges] mask(doc).ranges, when the caller has them
 */
export function blockStart(doc, offset, ranges = mask(doc).ranges) {
  const lineStart = (/** @type {number} */ o) => doc.lastIndexOf('\n', o - 1) + 1;
  const lineEnd = (/** @type {number} */ o) => { const e = doc.indexOf('\n', o); return e < 0 ? doc.length : e; };
  const multi = (/** @type {number} */ s, /** @type {number} */ e) => ranges.find(([a, b]) => a <= e && b >= s && doc.slice(a, b).includes('\n'));
  let ls = lineStart(offset), le = lineEnd(offset);
  const r = multi(ls, le);
  if (r) return lineStart(r[0]);
  if (!doc.slice(ls, le).trim()) return ls;
  while (ls > 0 && !STARTER.test(doc.slice(ls, le))) {
    const pe = ls - 1, ps = lineStart(pe), prev = doc.slice(ps, pe);
    if (!prev.trim() || HEADING.test(prev) || multi(ps, pe)) break;
    ls = ps;
    le = pe;
  }
  return ls;
}
