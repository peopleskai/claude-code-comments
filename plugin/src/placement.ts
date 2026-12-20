// placement: where a new comment on a selection goes (DESIGN §1.3). Pure: no obsidian import.
import { FORMS, HEADING, ITEM, RUN, blockEnd, blockStart, col, encode, mask, parse, serializeNote } from '../../skill/doc-iterate/ccformat.mjs';
import type { Form, Placement, Thread } from '../../skill/doc-iterate/ccformat.mjs';

/** One container prefix: a quote marker, a callout header, a list marker, a task box or a footnote label. */
const CONTAINER = /^[ \t]*(?:>[ \t]?|\[![^\]]*\][+-]?[ \t]*|(?:[-*+]|\d{1,9}[.)])(?:[ \t]+|(?=\r?$))|\[.\][ \t]+|\[\^[^\]]+\]:[ \t]*)/;
const HR = /^[ \t]*([-*_])(?:[ \t]*\1){2,}[ \t]*\r?$/;
const QUOTES = /^(?:[ \t]*>[ \t]?)*/;
const BLOCK_ID = / \^[A-Za-z0-9-]+[ \t]*\r?$/;
const INLINE = /!?\[\[[^\]\n]*\]\]|!?\[[^\]\n]*\]\([^)\n]*\)|\[\^[^\]\n]+\]|`+[^`\n]*`+|\$[^$\n]+\$|<\/?[A-Za-z][^>\n]*>|(?<!\S)#[^\s#]+|https?:\/\/[^\s)>\]]+/g;
const CRITIC = /\{(?:==|>>|\+\+|--|~~)|(?:==|<<|\+\+|--|~~)\}/;
const USER_CRITIC = () => /\{\+\+[\s\S]*?\+\+\}|\{--[\s\S]*?--\}|\{~~[\s\S]*?~~\}|\{==[\s\S]*?==\}|\{>>[\s\S]*?<<\}/g;
const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*\r?$/;
const EMBED = /^!\[\[[^\]\n]*\]\][ \t]*\r?$/;
const DELIM_ROW = /^(?=.*\|)[ \t|:-]*-[ \t|:-]*\r?$/;
/** A point anchor's quote of its selection: `[on "<text>"] `, with " and \ in the text escaped by a backslash. */
const QUOTE = /^\[on "((?:[^"\\]|\\[\s\S])*)"\] /;

/** The threads a selection hits: a non-empty selection must overlap an anchor, a bare cursor may touch one. */
export const hits = (threads: Thread[], from: number, to: number): Thread[] =>
  threads.filter(({ anchor: x }) => (from === to ? x.from <= from && from <= x.to : from < x.to && x.from < to));

/** The quote at the start of a point anchor's first note body, and the selection text it holds. */
export function splitQuote(body: string): { prefix: string; text: string } | null {
  const m = QUOTE.exec(body);
  return m && { prefix: m[0], text: m[1].replace(/\\([\s\S])/g, '$1') };
}

export function place(doc: string, from: number, to: number, form: Form): Placement | null {
  if (from > to) [from, to] = [to, from];
  const hit = hits(parse(doc).threads, from, to)[0];
  if (hit) return { type: 'existing', thread: hit };
  if (from === to) return null;
  const lines = doc.split('\n');
  const lineOf = (o: number) => doc.slice(0, o).split('\n').length - 1;
  const { text: masked, ranges } = mask(doc);
  let a = from, b = to;
  const trim = () => {
    while (a < b && /\s/.test(doc[a])) a++;
    while (b > a && /\s/.test(doc[b - 1])) b--;
  };
  trim();
  const li = lineOf(a), ls = doc.lastIndexOf('\n', a - 1) + 1, line = lines[li];
  if (b <= ls + line.length) {
    const p = lead(line);
    a = Math.max(a, ls + p.len);
    const id = BLOCK_ID.exec(line);
    if (id) b = Math.min(b, ls + id.index);
    trim();
    if (a < b && !p.hr && inlineOk(doc, masked, ranges, a, b, lines, li, ls, p.rest, form)) return { type: 'inline', from: a, to: b, form };
  }
  // The end of the first block, from the selection's own, that a blank line or EOF follows, so the anchor's paragraph
  // never runs into the next line (a "---" under it would make it a heading, a "2." list or a table would become text).
  const blankAfter = (e: number) => !lines[lineOf(e) + 1]?.trim();
  let afterOffset = blockEnd(doc, a < b ? b - 1 : from, ranges);
  while (afterOffset < doc.length && !blankAfter(afterOffset)) afterOffset = blockEnd(doc, afterOffset + 1, ranges);
  const sel = Array.from(a < b ? doc.slice(a, b) : doc.slice(from, to).trim()).slice(0, 80).join('');
  const quote = `&#91;on "${encode(sel.replace(/["\\]/g, '\\$&'))}"&#93; `;
  return { type: 'point', afterOffset, indent: indentFor(lines, lineOf(afterOffset), lineOf(blockStart(doc, afterOffset, ranges))), quote };
}

/** The line's container prefixes, any number of them in any order, and whether the rest is a thematic break. */
function lead(line: string): { len: number; rest: string; hr: boolean } {
  for (let len = 0; ; ) {
    const rest = line.slice(len);
    if (HR.test(rest)) return { len, rest, hr: true };
    const m = CONTAINER.exec(rest);
    if (!m) {
      const ws = /^[ \t]*/.exec(rest)![0].length;
      return { len: len + ws, rest: rest.slice(ws), hr: false };
    }
    len += m[0].length;
  }
}

function inlineOk(doc: string, masked: string, ranges: [number, number][], a: number, b: number, lines: string[], li: number, ls: number, rest: string, form: Form): boolean {
  const text = doc.slice(a, b), line = lines[li];
  if (ranges.some(([x, y]) => x < b && y > a)) return false;
  if (HEADING.test(rest) || EMBED.test(rest) || setext(lines, li)) return false;
  const start = blockStart(doc, a, ranges), end = blockEnd(doc, a, ranges);
  // Obsidian's table editor pads a column when a cell changes, so no comment goes inside a table.
  if (doc.slice(start, end).split('\n').some((l) => DELIM_ROW.test(lead(l).rest))) return false;
  if (text.includes('|') || CRITIC.test(text)) return false;
  for (const m of masked.slice(start, end).matchAll(USER_CRITIC())) if (start + m.index < b && a < start + m.index + m[0].length) return false;
  if (!pairs(doc, masked, ranges, start, a, b, form)) return false;
  for (const s of line.matchAll(INLINE)) {
    const x = ls + s.index, y = x + s[0].length;
    if ((x < a && a < y) || (x < b && b < y)) return false;
  }
  const [open, close] = FORMS[form];
  const probe = `${open}${text}${close}${serializeNote('0000', 'comment', 'x')}`;
  const m = RUN().exec(probe);
  return !!m && m.index === 0 && m[0].length === probe.length && (m[1] ?? m[2]) === text;
}

/**
 * Obsidian pairs == runs left to right, and a backslash escapes the character after it. Both forms put == around the
 * text, so the anchor's two == must pair with each other and leave every pair of the user's highlights alone. That holds
 * when the text has no "==" and no unbalanced marker that reorders the pairing, neither == is escaped or touches an "=",
 * and an even number of == comes before the anchor in its paragraph.
 */
function pairs(doc: string, masked: string, ranges: [number, number][], start: number, a: number, b: number, form: Form): boolean {
  if (/^=|=$|==/.test(doc.slice(a, b)) || escaped(doc, b) || unbalanced(doc, a, b)) return false;
  if (form === 'plain' && (doc[a - 1] === '=' || doc[b] === '=' || escaped(doc, a))) return false;
  // A line right after a quote may be a lazy continuation of the quote's paragraph, so count from both starts.
  const prev = doc.slice(doc.lastIndexOf('\n', start - 2) + 1, Math.max(start - 1, 0));
  const starts = start > 0 && /^[ \t]*>/.test(prev) ? [start, blockStart(doc, start - 1, ranges)] : [start];
  return starts.every((s) => delimsBefore(masked, s, a) % 2 === 0);
}

/** Whether an odd run of backslashes ends at i, escaping the character there. */
function escaped(doc: string, i: number): boolean {
  let n = 0;
  while (i - n > 0 && doc[i - n - 1] === '\\') n++;
  return n % 2 === 1;
}

/** The == delimiters Obsidian sees in masked[s, a): escaped characters and code are skipped. */
function delimsBefore(masked: string, s: number, a: number): number {
  let n = 0;
  for (let i = s; i < a - 1; i++) {
    if (masked[i] === '\\') i++;
    else if (masked[i] === '=' && masked[i + 1] === '=') { n++; i++; }
  }
  return n;
}

/**
 * Whether doc[a, b) holds an emphasis, strikethrough or code marker run (*, _, ~, `) without a partner of the same
 * length, or an unbalanced [[ or ]]: Obsidian would pair it with a marker outside the selection and drop our == there.
 * A run with whitespace on both sides, or an _ inside a word, can't open or close, so it doesn't count.
 */
function unbalanced(doc: string, a: number, b: number): boolean {
  const runs = new Map<string, number>();
  let links = 0;
  for (let i = a; i < b; i++) {
    const c = doc[i];
    if (c === '\\') { i++; continue; }
    if ((c === '[' || c === ']') && doc[i + 1] === c && i + 1 < b) {
      links += c === '[' ? 1 : -1;
      if (links < 0) return true;
      i++;
      continue;
    }
    if (!'*_~`'.includes(c)) continue;
    let j = i;
    while (j < b && doc[j] === c) j++;
    const before = doc[i - 1] ?? ' ', after = doc[j] ?? ' ';
    const inert = (/\s/.test(before) && /\s/.test(after)) || (c === '_' && /[\p{L}\p{N}]/u.test(before) && /[\p{L}\p{N}]/u.test(after));
    if (!inert) runs.set(c + (j - i), (runs.get(c + (j - i)) ?? 0) + 1);
    i = j - 1;
  }
  return links !== 0 || [...runs.values()].some((n) => n % 2 === 1);
}

function setext(lines: string[], i: number): boolean {
  const under = (l: string) => UNDERLINE.test(l.slice(QUOTES.exec(l)![0].length));
  if (under(lines[i]) && i > 0 && lines[i - 1].trim()) return true;
  for (let j = i + 1; j < lines.length && lines[j].trim(); j++) if (under(lines[j])) return true;
  return false;
}

/** The point anchor's indent: the content indent of the list item holding the block's last line e, or "". */
function indentFor(lines: string[], e: number, head: number): string {
  // A quote line or a rule ("- - -" too) is no list item, but it may sit inside one: then its leading spaces find the item.
  // A lazy line belongs to the list item its block starts with.
  const own = /^[ \t]*>/.test(lines[e]) || HR.test(lines[e]) ? null : ITEM.exec(lines[e]) ?? ITEM.exec(lines[head]);
  if (own) return own[0].replace(/\S/g, ' ');
  const w = col(/^[ \t]*/.exec(lines[e])![0]);
  for (let i = e - 1; i >= 0 && w > 0; i--) {
    if (!lines[i].trim()) continue;
    const it = ITEM.exec(lines[i]);
    if (it && col(it[0]) <= w) return it[0].replace(/\S/g, ' ');
    if (!it && !/^[ \t]/.test(lines[i])) return '';
  }
  return '';
}
