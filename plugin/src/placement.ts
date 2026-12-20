// placement: where a new comment on a selection goes (DESIGN §1.3). Pure: no obsidian import.
import { FORMS, HEADING, ITEM, RUN, blockEnd, blockStart, col, encode, mask, parse, serializeNote } from '../../skill/doc-iterate/ccformat.mjs';
import type { Form, Placement } from '../../skill/doc-iterate/ccformat.mjs';

const PREFIX = /^[ \t]*(?:>[ \t]?)*(?:\[![^\]]*\][+-]?[ \t]*)?(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?(?:\[.\][ \t]+)?(?:\[\^[^\]]+\]:[ \t]*)?/;
const BLOCK_ID = / \^[A-Za-z0-9-]+[ \t]*$/;
const INLINE = /!?\[\[[^\]\n]*\]\]|!?\[[^\]\n]*\]\([^)\n]*\)|\[\^[^\]\n]+\]|`+[^`\n]*`+|\$[^$\n]+\$|<\/?[A-Za-z][^>\n]*>|(?<!\S)#[^\s#]+|https?:\/\/[^\s)>\]]+/g;
const CRITIC = /\{(?:==|>>|\+\+|--|~~)|(?:==|<<|\+\+|--|~~)\}/;
const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/;
const EMBED_LINE = /^[ \t]*(?:>[ \t]?)*!\[\[[^\]\n]*\]\][ \t]*$/;
const DELIM_ROW = /^(?=.*\|)[ \t|:-]*-[ \t|:-]*$/;

export function place(doc: string, from: number, to: number, form: Form): Placement | null {
  if (from > to) [from, to] = [to, from];
  const hit = parse(doc).threads.find((t) => from <= t.anchor.to && to >= t.anchor.from);
  if (hit) return { type: 'existing', thread: hit };
  if (from === to) return null;
  const lines = doc.split('\n');
  const lineOf = (o: number) => doc.slice(0, o).split('\n').length - 1;
  let a = from, b = to;
  const trim = () => {
    while (a < b && /\s/.test(doc[a])) a++;
    while (b > a && /\s/.test(doc[b - 1])) b--;
  };
  trim();
  const li = lineOf(a), ls = doc.lastIndexOf('\n', a - 1) + 1, line = lines[li];
  if (b <= ls + line.length) {
    a = Math.max(a, ls + PREFIX.exec(line)![0].length);
    const id = BLOCK_ID.exec(line);
    if (id) b = Math.min(b, ls + id.index);
    trim();
    if (a < b && inlineOk(doc, a, b, lines, li, ls, form)) return { type: 'inline', from: a, to: b, form };
  }
  const afterOffset = blockEnd(doc, a < b ? b - 1 : from);
  const sel = a < b ? doc.slice(a, b) : doc.slice(from, to).trim();
  const quote = `&#91;on "${encode(Array.from(sel).slice(0, 80).join(''))}"&#93; `;
  return { type: 'point', afterOffset, indent: indentFor(lines, lineOf(afterOffset)), quote };
}

function inlineOk(doc: string, a: number, b: number, lines: string[], li: number, ls: number, form: Form): boolean {
  const text = doc.slice(a, b), line = lines[li];
  const { text: masked, ranges } = mask(doc);
  if (ranges.some(([x, y]) => x < b && y > a)) return false;
  if (HEADING.test(line) || EMBED_LINE.test(line) || DELIM_ROW.test(line) || setext(lines, li)) return false;
  if (text.includes('|') || CRITIC.test(text)) return false;
  if (form === 'plain' && clashesWithHighlights(doc, masked, ranges, a, b)) return false;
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
 * Obsidian pairs == runs left to right, so a plain anchor's == must not touch an "=" (or the user's highlight would take
 * ours as its own end), the selection must hold no "==", and it must not sit inside the user's open ==highlight: an odd
 * number of == from the start of its block.
 */
function clashesWithHighlights(doc: string, masked: string, ranges: [number, number][], a: number, b: number): boolean {
  if (/^=|=$|==/.test(doc.slice(a, b)) || doc[a - 1] === '=' || doc[b] === '=') return true;
  return (masked.slice(blockStart(doc, a, ranges), a).match(/==/g)?.length ?? 0) % 2 === 1;
}

function setext(lines: string[], i: number): boolean {
  if (UNDERLINE.test(lines[i]) && i > 0 && lines[i - 1].trim()) return true;
  for (let j = i + 1; j < lines.length && lines[j].trim(); j++) if (UNDERLINE.test(lines[j])) return true;
  return false;
}

function indentFor(lines: string[], e: number): string {
  if (/^[ \t]*>/.test(lines[e])) return '';
  const own = ITEM.exec(lines[e]);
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
