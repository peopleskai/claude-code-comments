// U1-U4 (DESIGN §4): encoding, parsing, malformed input and masking in ccformat, for both anchor forms.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { blockEnd, blockStart, decode, encode, mask, parse, serializeNote, strip } from '../../skill/doc-iterate/ccformat.mjs';
import { DELIMS, FORMS, inForm } from './forms.mjs';

const rng = (seed) => () => ((seed = (seed + 0x6d2b79f5) | 0), (((seed ^ (seed >>> 15)) * (1 | seed)) >>> 0) / 2 ** 32);

test('U1 encode/decode round-trip losslessly and decode is single-pass', () => {
  const rand = rng(1);
  const units = ['&', '<', '>', '%', '$', '[', ']', '=', '~', '|', '`', '\n', '<<}', '<br>', '&amp;', '&lt;', '&#37;', '&#99999999;', 'é', '日本', '🎉', 'a', ' ', ';', '#', '}'];
  for (let i = 0; i < 1000; i++) {
    let s = '';
    for (let n = Math.floor(rand() * 20); n > 0; n--) s += units[Math.floor(rand() * units.length)];
    const e = encode(s);
    assert.equal(decode(e), s);
    assert.doesNotMatch(e, /<<\}|[\n%$[\]=~|`]/);
    const note = serializeNote('ab12', 'comment', s);
    for (const doc of [`x ${note} y`, ...FORMS.map((f) => `x ${DELIMS[f][0]}t${DELIMS[f][1]}${note} y`)]) {
      const { threads, malformed } = parse(doc);
      assert.deepEqual(malformed, [], doc);
      assert.equal(threads[0].anchor.notes[0].body, s, doc);
    }
  }
  assert.equal(decode('&amp;lt;'), '&lt;');
  assert.equal(decode('a&lt;&lt;}b<br>c&#36;5&#124;'), 'a<<}b\nc$5|');
});

for (const form of FORMS) {
  const f = (s) => inForm(form, s);
  const [open] = DELIMS[form];

  test(`U2 parse handles every §1.1 example exactly (${form})`, () => {
    const l1 = f('She walked ==slowly to the door=={>>cc-k7f3 comment: make this tenser<<}.');
    const l2 = f('Why ==three phases=={>>cc-a1b2 question: why not two?<<}{>>cc-a1b2 reply: Phase 2 has a gate.<<}{>>cc-a1b2 question: which gate?<<}');
    const l4 = '{>>cc-p0p1 comment: &#91;on "npm run build --prod"&#93; explain the flags<<}';
    const doc = `${l1}\n${l2}\n\n${l4}\n`;
    const { threads, malformed } = parse(doc);
    assert.deepEqual(malformed, []);
    assert.deepEqual(threads.map((t) => [t.id, t.kind, t.status]), [['k7f3', 'comment', 'open'], ['a1b2', 'question', 'open'], ['p0p1', 'comment', 'open']]);

    const [k, a, p] = threads.map((t) => t.anchor);
    assert.equal(k.from, doc.indexOf(`${open}slowly`));
    assert.equal(k.to, doc.indexOf('<<}.') + 3);
    assert.equal(k.text, 'slowly to the door');
    assert.equal(doc.slice(k.textFrom, k.textTo), 'slowly to the door');
    assert.equal(k.line, 1);
    assert.equal(k.point, false);
    assert.deepEqual(k.notes.map((n) => [n.kind, n.body, doc.slice(n.from, n.to)]), [['comment', 'make this tenser', '{>>cc-k7f3 comment: make this tenser<<}']]);

    assert.equal(a.text, 'three phases');
    assert.equal(a.line, 2);
    assert.equal(doc.slice(a.from, a.to), l2.slice(4));
    assert.deepEqual(a.notes.map((n) => [n.kind, n.body]), [['question', 'why not two?'], ['reply', 'Phase 2 has a gate.'], ['question', 'which gate?']]);

    assert.equal(p.point, true);
    assert.equal(p.text, null);
    assert.equal(p.line, 4);
    assert.equal(p.pointFrom, l1.length + 1 + l2.length);
    assert.equal(doc.slice(p.from, p.to), l4);
    assert.deepEqual(p.notes.map((n) => [n.kind, n.body]), [['comment', '[on "npm run build --prod"] explain the flags']]);

    const waiting = parse(f('x ==y=={>>cc-zz99 research: check<<}{>>cc-zz99 reply: which source?<<}')).threads[0];
    assert.deepEqual([waiting.kind, waiting.status], ['research', 'waiting']);
    assert.equal(strip(doc).text, 'She walked slowly to the door.\nWhy three phases\n');
  });

  test(`U2 a user ==highlight== before or after an anchor stays the user's text (${form})`, () => {
    const cases = [
      ['before, a space apart', '==mine== ==text=={>>cc-ab12 comment: x<<} end.', '==mine== text end.'],
      ['before, in the same sentence', 'A ==bold claim==, then ==text=={>>cc-ab12 question: x<<}.', 'A ==bold claim==, then text.'],
      ['right after the notes', 'Start ==text=={>>cc-ab12 comment: x<<}==mine== end.', 'Start text==mine== end.'],
      ['after, a space apart', '==text=={>>cc-ab12 comment: x<<}{>>cc-ab12 reply: y<<} and ==mine==.', 'text and ==mine==.'],
      ['on both sides, and an unclosed ==', 'a == b ==one== ==text=={>>cc-ab12 research: x<<} ==two==', 'a == b ==one== text ==two=='],
    ];
    for (const [name, raw, stripped] of cases) {
      const doc = f(raw);
      const { threads, malformed } = parse(doc);
      assert.deepEqual(malformed, [], name);
      assert.deepEqual(threads.map((t) => [t.id, t.anchor.text, doc.slice(t.anchor.from, t.anchor.textFrom)]), [['ab12', 'text', open]], name);
      assert.equal(strip(doc).text, stripped, name);
    }
    assert.deepEqual(parse('Only ==my own== highlights ==here==.\n'), { threads: [], malformed: [] });
  });

  test(`U3 malformed input is reported, never thrown (${form})`, () => {
    const two = f('==a=={>>cc-abcd comment: x<<} and ==b=={>>cc-abcd comment: y<<}');
    const cases = [
      ['mixed ids', f('a ==b=={>>cc-aaaa comment: x<<}{>>cc-bbbb reply: y<<}'), 1, 3],
      ['unknown kind', 'a {>>cc-abcd todo: x<<}', 1, 3],
      ['unterminated', 'a\n  {>>cc-abcd comment: no end', 2, 3],
      ['bad id', '{>>cc-ABCD comment: x<<}', 1, 1],
      ['body across lines', 'ok\n{>>cc-abcd comment: a\nb<<}', 2, 1],
      ['thread opened by a reply', f('x ==y=={>>cc-abcd reply: hi<<}'), 1, 3],
      ['two anchors with one id', two, 1, two.indexOf(`${open}b`) + 1],
    ];
    for (const [name, doc, line, col] of cases) {
      const { malformed } = parse(doc);
      assert.equal(malformed.length, 1, name);
      assert.deepEqual([malformed[0].line, malformed[0].col], [line, col], name);
      assert.equal(typeof malformed[0].reason, 'string', name);
    }
    assert.equal(parse('{>>cc-abcd comment: &#99999999999;<<}').threads[0].anchor.notes[0].body, '&#99999999999;');

    const rand = rng(3);
    const bits = ['{>>cc-', '<<}', open, DELIMS[form][1], '==', '=', '{', '}', 'abcd', 'ab1 ', ' comment: ', ' reply: ', ' todo: ', '\n', '`', '```\n', '%%', '$$', 'x', '&#91;', '---\n'];
    for (let i = 0; i < 500; i++) {
      let doc = '';
      for (let n = Math.floor(rand() * 30); n > 0; n--) doc += bits[Math.floor(rand() * bits.length)];
      const { malformed } = parse(doc);
      for (const m of malformed) assert.ok(m.line >= 1 && m.col >= 1, JSON.stringify(doc));
      strip(doc);
    }
  });

  test(`U4 masked regions yield no threads and no malformed (${form})`, () => {
    const note = f('==text=={>>cc-k7f3 comment: body<<}');
    const masked = [
      `---\ntitle: ${note}\n---\n`,
      '```md\n' + note + '\n{>>cc-broken\n```',
      '~~~~\n' + note + '\n~~~~',
      '- item\n  - child\n    ```\n    ' + note + '\n    ```',
      'Para.\n\n    ' + note + '\n    {>>cc-broken',
      'Write `' + note + '` to add one, or ``{>>cc-x`` by hand.',
      '$$\n' + note + '\n$$',
      '%%\n' + note + '\n%%',
    ];
    for (const doc of masked) assert.deepEqual(parse(doc), { threads: [], malformed: [] }, doc);
    const live = masked.join('\n\n') + f('\n\nReal ==one=={>>cc-real question: why?<<}');
    const { threads, malformed } = parse(live);
    assert.deepEqual(malformed, []);
    assert.deepEqual(threads.map((t) => t.id), ['real']);
  });
}

test('F mask returns disjoint ranges, so a fence inside %% or an indented line inside $$ keeps every offset', () => {
  const p17 = 'Intro paragraph.\n\n%% TODO later, keep this snippet:\n```js\nconst x = 1;\n```\n%%\n\nWhy ==three phases=={>>cc-a1b2 question: why not two?<<} here.\n\nSecond ==para=={>>cc-c3d4 comment: tighten<<} here too.\n';
  const min2 = '$$\n\n    w\n{>>cc-a1b2 question: <<}$$';
  for (const doc of [p17, min2, 'a $$\n    x\n```\ny\n```\n$$ b ==c=={>>cc-e5f6 comment: d<<}']) {
    const { text, ranges } = mask(doc);
    assert.equal(text.length, doc.length, JSON.stringify(doc));
    for (let i = 1; i < ranges.length; i++) assert.ok(ranges[i - 1][1] <= ranges[i][0], `overlap in ${JSON.stringify(ranges)}`);
    const s = strip(doc);
    assert.equal(s.map.length, s.text.length + 1, JSON.stringify(doc));
  }
  const { threads } = parse(p17);
  assert.deepEqual(threads.map((t) => [t.id, p17.slice(t.anchor.from, t.anchor.to)]), [['a1b2', '==three phases=={>>cc-a1b2 question: why not two?<<}'], ['c3d4', '==para=={>>cc-c3d4 comment: tighten<<}']]);
});

test('N a CRLF note masks its fences and frontmatter like the LF note', () => {
  for (const lf of [
    '```js\nlet a = 1;\n```\n\nSee ==this=={>>cc-ab12 comment: fix<<} now.\n',
    '---\ntitle: x\n---\nSee ==this=={>>cc-ab12 comment: fix<<} now.\n',
    '---\ntitle: ==x=={>>cc-ab12 comment: fix<<}\n---\n',
    '~~~\n==x=={>>cc-ab12 comment: fix<<}\n~~~ \nAfter.\n',
  ]) {
    const crlf = lf.replace(/\n/g, '\r\n');
    assert.deepEqual(parse(crlf).threads.map((t) => t.id), parse(lf).threads.map((t) => t.id), JSON.stringify(crlf));
    assert.equal(strip(crlf).text, strip(lf).text.replace(/\n/g, '\r\n'), JSON.stringify(crlf));
  }
});

test('Q a fence opened after a list marker or > is masked, and ends with its container', () => {
  const note = '==text=={>>cc-k7f3 comment: body<<}';
  for (const doc of [`- \`\`\`js\n  ${note}\n  \`\`\``, `1. ~~~\n   ${note}\n   ~~~`, `> \`\`\`\n> ${note}\n> \`\`\``, `> [!note]\n> \`\`\`\n> ${note}\n> \`\`\``, `- > \`\`\`\n  > ${note}\n  > \`\`\``]) {
    assert.deepEqual(parse(doc), { threads: [], malformed: [] }, doc);
  }
  // A quote or list item that ends closes its fence: the note after it is live.
  for (const doc of [`> \`\`\`\n> code\n\nReal ${note}`, `- \`\`\`\n  code\nReal ${note}`]) {
    assert.deepEqual(parse(doc).threads.map((t) => t.id), ['k7f3'], doc);
  }
  // A "> ```" line inside a top-level fence is code, not its close.
  assert.deepEqual(parse(`\`\`\`md\n> \`\`\`\n${note}\n\`\`\``), { threads: [], malformed: [] });
  // The list item a fence opens on stays open: its 4-space paragraph after a blank line is text, not indented code.
  assert.deepEqual(parse(`- \`\`\`\n  code\n  \`\`\`\n\n    Real ${note}`).threads.map((t) => t.id), ['k7f3']);
});

test('D blockEnd and blockStart stop where a quote or callout meets a paragraph', () => {
  const doc = 'We leave ==early=={>>cc-k7f3 comment: say what time<<}.\n> [!warning] My note\n> Never book the 7:10 train.\n\nNext paragraph.\n';
  const first = doc.indexOf('\n');
  assert.equal(blockEnd(doc, doc.indexOf('early')), first);
  assert.equal(blockStart(doc, doc.indexOf('Never')), first + 1);
  assert.equal(blockEnd(doc, doc.indexOf('Never')), doc.indexOf('\n\nNext'));
  const lazy = '> quoted line\nplain line\n\nNext';
  assert.equal(blockEnd(lazy, 2), lazy.indexOf('\nplain'));
  assert.equal(blockStart(lazy, lazy.indexOf('plain')), lazy.indexOf('plain'));
  assert.equal(blockEnd(lazy, lazy.indexOf('plain')), lazy.indexOf('\n\nNext'));
});

test('U2 one note can hold both forms', () => {
  const doc = 'A ==plain=={>>cc-aaaa comment: x<<} and {==critic==}{>>cc-bbbb question: y<<} and {==theirs==}{>>a user note<<}.';
  const { threads, malformed } = parse(doc);
  assert.deepEqual(malformed, []);
  assert.deepEqual(threads.map((t) => [t.id, t.anchor.text, doc.slice(t.anchor.from, t.anchor.textFrom), doc.slice(t.anchor.textTo, t.anchor.notes[0].from)]), [['aaaa', 'plain', '==', '=='], ['bbbb', 'critic', '{==', '==}']]);
  assert.equal(strip(doc).text, 'A plain and critic and {==theirs==}{>>a user note<<}.');
});
