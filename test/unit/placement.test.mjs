// U5-U6 (DESIGN §4): placement cases and the insert/strip round-trip property, for both anchor forms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { anchorRaw, blockStart, decode, insertChanges, mask, newId, parse, removeString, serializeNote, strip, threadRemoveChanges } from '../../skill/doc-iterate/ccformat.mjs';
import { place } from '../../plugin/src/placement.ts';
import { DELIMS, FORMS, inForm } from './forms.mjs';

const rng = (seed) => () => ((seed = (seed + 0x6d2b79f5) | 0), (((seed ^ (seed >>> 15)) * (1 | seed)) >>> 0) / 2 ** 32);
const apply = (s, changes) => {
  let out = '', p = 0;
  for (const c of changes) {
    assert.ok(c.from >= p && c.to >= c.from, 'changes sorted and disjoint');
    out += s.slice(p, c.from) + c.insert;
    p = c.to;
  }
  return out + s.slice(p);
};
const span = (doc, s) => {
  const i = doc.indexOf(s);
  assert.ok(i >= 0 && doc.indexOf(s, i + 1) < 0, `unique: ${s}`);
  return [i, i + s.length];
};
const lineEndOf = (doc, s) => span(doc, s)[1];

for (const form of FORMS) test(`U5 placement: each §1.3 row and named case (${form})`, () => {
  const inline = [
    ['trimmed plain text', 'She walked slowly to the door.', ' walked ', 'walked'],
    ['task list prefix clamped', '- [ ] buy milk today', '- [ ] buy milk', 'buy milk'],
    ['callout header clamped', '> [!note] Big idea\n> body', '> [!note] Big idea', 'Big idea'],
    ['footnote definition', 'Text[^1].\n\n[^1]: The source is old.', '[^1]: The source', 'The source'],
    ['trailing ^id excluded', 'A claim worth checking ^claim1\nnext', 'A claim worth checking ^claim1', 'A claim worth checking'],
    ['after a closed user highlight', 'Keep ==this one== and that.', 'that', 'that'],
    ['before a user highlight', 'Keep this ==and== that.', 'this', 'this'],
  ];
  for (const [name, doc, sel, want] of inline) {
    assert.deepEqual(place(doc, ...span(doc, sel), form), { type: 'inline', from: span(doc, want)[0], to: span(doc, want)[1], form }, name);
  }

  const fenced = '- item\n  - child\n    ```js\n    let x = 1;\n    ```\n- next';
  const point = [
    ['heading', '# Title here\n\nBody.', 'Title', '# Title here', ''],
    ['setext', 'Big Title\n=========\n\nBody', 'Title', '=========', ''],
    ['embed line', '![[diagram.png]]\n\nText', 'diagram', '![[diagram.png]]', ''],
    ['two table cells', '| a | b |\n|---|---|\n| one | two |\n\nAfter', 'one | two', '| one | two |', ''],
    ['nested-list fence', fenced, 'let x', fenced.slice(0, fenced.lastIndexOf('```') + 3), '    '],
    ['inside a wikilink', '- see [[Some Note]] here\n- next', 'Note]] he', '- see [[Some Note]] here', '  '],
    ['inside inline code', 'Run `npm test` now.\nSame para.\n\nNext', 'test` now', 'Same para.', ''],
    ['multi-line', 'First line\nsecond line\n\nNext para', 'line\nsecond', 'second line', ''],
    ['frontmatter', '---\ntags: [a]\n---\nBody', 'tags', '---\ntags: [a]\n---', ''],
    ['contains CriticMarkup', 'Keep {++this++} text', 'Keep {++this', 'Keep {++this++} text', ''],
    ['table delimiter row', '| a | b |\n|:---|---:|\n| 1 | 2 |', ':---', '| 1 | 2 |', ''],
  ];
  // Obsidian pairs == runs left to right, so a plain anchor that touches or sits inside the user's highlight would pair
  // its == with the user's: these go after the block instead.
  const highlight = [
    ['inside a user highlight', 'Keep ==this whole part== here.', 'whole', 'Keep ==this whole part== here.', ''],
    ['the text of a user highlight', 'Keep ==this== here.', 'this', 'Keep ==this== here.', ''],
    ['a whole user highlight', 'Keep ==this== here.', '==this==', 'Keep ==this== here.', ''],
    ['touching a user highlight before it', 'Keep ==this==here now.', 'here', 'Keep ==this==here now.', ''],
    ['touching a user highlight after it', 'Keep here==this== now.', 'here', 'Keep here==this== now.', ''],
    ['holding ==', 'Keep a == b here.', 'a == b', 'Keep a == b here.', ''],
    ['after an unclosed == earlier in the paragraph', 'So a == b holds.\nThen more text.', 'more', 'Then more text.', ''],
    ['next to a single =', 'Set x=z now.', 'z', 'Set x=z now.', ''],
  ];
  for (const [name, doc, sel, blockLast, indent] of [...point, ...(form === 'plain' ? highlight : [])]) {
    const p = place(doc, ...span(doc, sel), form);
    assert.deepEqual(p && [p.type, p.afterOffset, p.indent], ['point', lineEndOf(doc, blockLast), indent], name);
  }
  const cells = '| a | b |\n|---|---|\n| one | two |';
  assert.equal(place(cells, ...span(cells, 'one | two'), form).quote, '&#91;on "one &#124; two"&#93; ');

  for (const [name, doc, sel] of [...inline, ...point, ...highlight]) {
    const out = apply(doc, insertChanges(doc, place(doc, ...span(doc, sel), form), 'comment', 'why?', 'ab12'));
    const { threads, malformed } = parse(out);
    assert.deepEqual([malformed, threads.map((t) => t.id)], [[], ['ab12']], name);
    assert.equal(strip(out).text, doc, name);
  }

  const doc = inForm(form, 'She walked ==slowly to the door=={>>cc-k7f3 comment: tenser<<} and ==left=={>>cc-m3n4 question: why?<<}.');
  const [open, close] = DELIMS[form];
  const k7f3 = parse(doc).threads[0];
  assert.deepEqual(place(doc, ...span(doc, `door${close}`), form), { type: 'existing', thread: k7f3 }, 'intersects an anchor');
  assert.equal(place(doc, ...span(doc, `door${close}{>>cc-k7f3 comment: tenser<<} and ${open}left`), form).thread.id, 'k7f3', 'two anchors hit: the first');
  assert.equal(place(doc, doc.indexOf('slowly'), doc.indexOf('slowly'), form).thread.id, 'k7f3', 'no selection, cursor in an anchor');
  assert.equal(place(doc, 2, 2, form), null, 'no selection, cursor outside every anchor');
});

const pick = (r, a) => a[Math.floor(r() * a.length)];
const WORDS = ['alpha', 'beta', 'café', 'naïve', '日本語', 'Ωmega', '🎉', 'x2', 'end.', 'well,', 'it’s', 'a', 'the', 'is'];
const INL = ['[[Some Note]]', '[[Note|alias]]', '[link](https://ex.com/a_b)', '`code x`', '$x^2$', '#tag', '[^1]', '**bold**', '==hl==', '==hl two==', 'x=y', 'a == b', '<span>s</span>', 'https://ex.com/p', '![[img.png]]'];
const FAKE = '{>>cc-zz11 comment: not a thread<<}';

function genDoc(r) {
  const text = (n, plain) => Array.from({ length: n }, () => (plain || r() < 0.6 ? pick(r, WORDS) : pick(r, INL))).join(' ');
  const list = () => {
    const unit = pick(r, ['  ', '    ', '\t']);
    const out = [];
    for (let n = 2 + Math.floor(r() * 3), depth = 0; n > 0; n--) {
      depth = Math.max(0, Math.min(depth + Math.floor(r() * 3) - 1, out.length ? 2 : 0));
      const ind = unit.repeat(depth), marker = pick(r, ['- ', '* ', '1. ', '- [ ] ', '- [x] ']);
      out.push(ind + marker + text(3));
      const cw = ind + ' '.repeat(marker.startsWith('1') ? 3 : 2);
      if (r() < 0.3) out.push(`${cw}\`\`\`js`, `${cw}let ${pick(r, WORDS)} = 1; ${r() < 0.5 ? FAKE : ''}`, `${cw}\`\`\``);
    }
    return out.join('\n');
  };
  const table = () => {
    const cols = 2 + Math.floor(r() * 2), row = (f) => '| ' + Array.from({ length: cols }, f).join(' | ') + ' |';
    return [row(() => text(1, true)), row(() => '---'), ...Array.from({ length: 1 + Math.floor(r() * 3) }, () => row(() => text(1 + Math.floor(r() * 2), r() < 0.5)))].join('\n').replace(/\[\[Note\|alias\]\]/g, '[[Note]]');
  };
  const gens = [
    () => '#'.repeat(1 + Math.floor(r() * 3)) + ' ' + text(3),
    () => text(2) + '\n' + pick(r, ['===', '---']),
    () => Array.from({ length: 1 + Math.floor(r() * 3) }, () => text(4)).join('\n') + (r() < 0.3 ? ' ^blk1' : ''),
    list,
    () => { const f = pick(r, ['```', '~~~']); return `${f}${pick(r, ['', 'js'])}\n${text(3, true)}\n${r() < 0.5 ? FAKE : 'x = 1'}\n${f}`; },
    table,
    () => `<div class="note">\n${text(3)}\n</div>`,
    () => `[^1]: ${text(4)}`,
    () => `> [!note] ${text(2)}\n> ${text(4)}`,
    () => `> ${text(3)}`,
    () => `    code ${pick(r, WORDS)}\n    more code`,
    () => '$$\nx^2 + y\n$$',
    () => `${text(2)} %% hidden ${FAKE} %% ${text(2)}`,
    () => `Use \`${FAKE}\` to ${text(2)}.`,
  ];
  const blocks = r() < 0.3 ? [`---\ntitle: ${text(2, true)}\ntags: [a, b]\n---`] : [];
  for (let n = 2 + Math.floor(r() * 6); n > 0; n--) blocks.push(pick(r, gens)());
  return blocks.join('\n\n') + (r() < 0.5 ? '\n' : '');
}

function select(doc, r) {
  const fix = (o) => (o > 0 && o < doc.length && /[\udc00-\udfff]/.test(doc[o]) ? o - 1 : o);
  let a, b;
  if (r() < 0.8) {
    const lines = doc.split('\n'), li = Math.floor(r() * lines.length);
    const ls = lines.slice(0, li).join('\n').length + (li ? 1 : 0), len = lines[li].length;
    a = ls + Math.floor(r() * (len + 1));
    b = ls + Math.floor(r() * (len + 1));
    if (r() < 0.5) {
      if (a > b) [a, b] = [b, a];
      while (a > ls && /\S/.test(doc[a - 1])) a--;
      while (b < ls + len && /\S/.test(doc[b])) b++;
    }
  } else {
    a = Math.floor(r() * (doc.length + 1));
    b = Math.min(doc.length, a + 1 + Math.floor(r() * 120));
  }
  return [fix(a), fix(b)];
}

const tables = (s) => {
  const out = [];
  let cur = null;
  for (const l of s.split('\n')) {
    if (/^\s*\|/.test(l)) (cur ??= (out.push([]), out[out.length - 1])).push(l.split(/(?<!\\)\|/).length);
    else cur = null;
  }
  return out;
};

for (const mode of [...FORMS, 'mixed']) test(`U6 property: 300 random notes x random selections round-trip through strip (${mode})`, () => {
  const r = rng(20261219);
  const units = ['&', '<', '>', '%', '$', '[', ']', '=', '~', '|', '`', '\n', '<<}', 'é', '🎉', 'a', ' ', 'word'];
  const count = { inline: 0, point: 0 };
  for (let d = 0; d < 300; d++) {
    const doc = genDoc(r);
    assert.deepEqual(parse(doc), { threads: [], malformed: [] }, `generated doc has no threads: ${JSON.stringify(doc)}`);
    let cur = doc;
    for (let k = 0; k < 3; k++) {
      const [from, to] = select(cur, r);
      const form = mode === 'mixed' ? pick(r, FORMS) : mode;
      const p = place(cur, from, to, form);
      if (!p || p.type === 'existing') continue;
      count[p.type]++;
      const kind = pick(r, ['question', 'comment', 'research']);
      const body = Array.from({ length: 1 + Math.floor(r() * 8) }, () => pick(r, units)).join('');
      const id = newId(cur, r);
      const out = apply(cur, insertChanges(cur, p, kind, body, id));
      const ctx = JSON.stringify({ doc: cur, from, to, p });

      const { threads, malformed } = parse(out);
      assert.deepEqual(malformed, [], ctx);
      const t = threads.find((x) => x.id === id);
      assert.ok(t, ctx);
      assert.deepEqual([t.kind, t.status, t.anchor.point], [kind, 'open', p.type === 'point'], ctx);
      assert.equal(t.anchor.notes[0].body, p.type === 'point' ? decode(p.quote) + body : body, ctx);
      const note = serializeNote(id, kind, p.type === 'point' ? decode(p.quote) + body : body);
      assert.equal(anchorRaw(out, t), p.type === 'point' ? '\n\n' + p.indent + note : `${DELIMS[form][0]}${cur.slice(p.from, p.to)}${DELIMS[form][1]}${note}`, ctx);
      // Obsidian pairs == left to right: an even number of them before a plain anchor in its block leaves its own == a pair.
      if (p.type === 'inline' && form === 'plain') assert.equal((mask(out).text.slice(blockStart(out, t.anchor.from), t.anchor.from).match(/==/g)?.length ?? 0) % 2, 0, ctx);

      const s = strip(out);
      assert.equal(s.text, doc, ctx);
      assert.equal(s.map.length, s.text.length + 1, ctx);
      assert.equal(s.map[s.text.length], out.length, ctx);
      for (let i = 0; i < s.text.length; i++) assert.ok(out[s.map[i]] === s.text[i] && (i === 0 || s.map[i] > s.map[i - 1]), ctx);
      assert.deepEqual(tables(out), tables(doc), ctx);

      assert.equal(apply(out, threadRemoveChanges(out, t)), cur, ctx);
      const rm = removeString(out, t), at = out.indexOf(rm);
      assert.equal(out.slice(0, at) + (t.anchor.text ?? '') + out.slice(at + rm.length), cur, ctx);
      cur = out;
    }
  }
  assert.ok(count.inline > 50 && count.point > 50, JSON.stringify(count));
});
