// U8 (DESIGN §4): the finish guard on hand-built before/after pairs, plus its speed on a large note.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guard } from '../../skill/doc-iterate/guard.mjs';
import { parse, threadRemoveChanges } from '../../skill/doc-iterate/ccformat.mjs';

const codes = (r) => r.problems.map((p) => p.code);
const outcomes = (r) => Object.fromEntries(r.threads.map((t) => [t.id, t.outcome]));
const passes = (before, after) => {
  const r = guard(before, after);
  assert.deepEqual(r.problems, []);
  return r;
};
const why = 'Why {==three phases==}{>>cc-a1b2 question: why not two?<<} here.\n';

test('U8 pass: a resolved comment whose rewrite reuses words right outside the anchor', () => {
  const before = 'The door was open. She walked {==slowly to the door==}{>>cc-k7f3 comment: make this tenser<<}. The door creaked.\n';
  const after = 'The door was open. She walked to the door. The door was open. The door creaked.\n';
  assert.deepEqual(outcomes(passes(before, after)), { k7f3: 'resolved' });
});

test('U8 pass: two adjacent anchors both resolved', () => {
  const before = 'Start {==alpha==}{>>cc-aaaa comment: shorter<<}{==beta==}{>>cc-bbbb comment: louder<<} end.\n';
  assert.deepEqual(outcomes(passes(before, 'Start A BETA end.\n')), { aaaa: 'resolved', bbbb: 'resolved' });
  const mixed = 'Start {==alpha==}{>>cc-aaaa question: why?<<}{==beta==}{>>cc-bbbb comment: louder<<} end.\n';
  assert.deepEqual(outcomes(passes(mixed, 'Start alphaBETA! end.\n')), { aaaa: 'resolved', bbbb: 'resolved' });
});

test('U8 pass: a point question removed mid-doc and at EOF', () => {
  const before = 'Para one.\n\n{>>cc-q111 question: &#91;on "Para one."&#93; why?<<}\n\nPara two.\n\n{>>cc-q222 question: and this?<<}\n';
  assert.deepEqual(outcomes(passes(before, 'Para one.\n\nPara two.\n')), { q111: 'resolved', q222: 'resolved' });
  passes('Para one.\n\n{>>cc-q333 question: last?<<}', 'Para one.');
});

test('U8 pass: a research callout inserted before an existing similar callout', () => {
  const before = 'Prices rose {==12% in 2024==}{>>cc-r1r1 research: verify this<<} last year.\n\n> [!info] Research: prices\n> Older findings.\n\nNext para.\n';
  const callout = '\n\n> [!info] Research: prices\n> CPI data shows 11.8%.\n> Sources: [BLS](https://www.bls.gov)';
  const after = `Prices rose 12% in 2024 last year.${callout}\n\n> [!info] Research: prices\n> Older findings.\n\nNext para.\n`;
  const r = passes(before, after);
  assert.deepEqual(outcomes(r), { r1r1: 'resolved' });
  assert.equal(r.callouts, 1);
  const misplaced = `Prices rose 12% in 2024 last year.\n\n> [!info] Research: prices\n> Older findings.${callout}\n\nNext para.\n`;
  assert.deepEqual(codes(guard(before, misplaced)), ['MISMATCH']);
});

test('U8 pass: a reply appended', () => {
  const after = 'Why {==three phases==}{>>cc-a1b2 question: why not two?<<}{>>cc-a1b2 reply: Phase 2 has a gate. Which one do you mean?<<} here.\n';
  assert.deepEqual(outcomes(passes(why, after)), { a1b2: 'replied' });
});

test('U8 MISMATCH: a typo fixed outside the highlight on the same line', () => {
  const before = 'Teh cat {==sat on the mat==}{>>cc-k1k1 comment: more vivid<<} today, adn left.\n';
  for (const after of ['The cat sprawled across the mat today, adn left.\n', 'Teh cat sprawled across the mat today, and left.\n']) {
    const r = guard(before, after);
    assert.deepEqual(codes(r), ['MISMATCH']);
    assert.equal(r.problems[0].line, 1);
    assert.notEqual(r.problems[0].expected, r.problems[0].actual);
  }
});

test('U8 MISMATCH: question text changed', () => {
  const r = guard(why, 'Why three stages here.\n');
  assert.deepEqual(codes(r), ['MISMATCH']);
  assert.match(r.problems[0].actual, /^stages/);
});

test('U8 MISMATCH: a point-anchor removal that leaves \\n\\n', () => {
  assert.deepEqual(codes(guard('Para one.\n\n{>>cc-q111 question: why?<<}\n\nPara two.\n', 'Para one.\n\n\n\nPara two.\n')), ['MISMATCH']);
  assert.deepEqual(codes(guard('Para one.\n\n{>>cc-c111 comment: tighten<<}\n\nPara two.\n', 'Para tight.\n\n\n\nPara two.\n')), ['MISMATCH']);
});

test('U8 MISMATCH: typing after a reply', () => {
  const after = 'Why {==three phases==}{>>cc-a1b2 question: why not two?<<}{>>cc-a1b2 reply: Which phase?<<} typed here.\n';
  const r = guard(why, after);
  assert.deepEqual(codes(r), ['MISMATCH']);
  assert.equal(r.problems[0].expected, 'here.\n');
  assert.match(r.problems[0].actual, /^typed here/);
});

test('U8 UNADDRESSED: an open thread left as is', () => {
  const before = `${why}She walked {==slowly==}{>>cc-k7f3 comment: tenser<<} out.\n`;
  const r = guard(before, `Why three phases here.\n${before.split('\n')[1]}\n`);
  assert.deepEqual(r.problems.map((p) => [p.code, p.id]), [['UNADDRESSED', 'k7f3']]);
});

test('U8 BADREPLY: a raw | in a reply', () => {
  const r = guard(why, 'Why {==three phases==}{>>cc-a1b2 question: why not two?<<}{>>cc-a1b2 reply: a | b<<} here.\n');
  assert.deepEqual(r.problems.map((p) => [p.code, p.id]), [['BADREPLY', 'a1b2']]);
});

test('U8 MALFORMED: a leftover ==}', () => {
  const r = guard('She walked {==slowly==}{>>cc-k7f3 comment: tenser<<} in.\n', 'She walked fast==} in.\n');
  assert.deepEqual(codes(r), ['MALFORMED']);
});

test('U8 guard stays under 200 ms on a 2,000-line note with 30 threads', () => {
  const kinds = ['comment', 'question', 'research'];
  const lines = [];
  for (let i = 0; i < 2000; i++) {
    if (i % 66 === 10) {
      const n = lines.filter((l) => l.includes('{>>cc-')).length;
      const id = `t${String(n).padStart(3, '0')}`;
      const kind = kinds[n % 3];
      lines.push(n % 5 === 4 ? `the end of the para.\n\n{>>cc-${id} ${kind}: point the the<<}` : `the the {==the word ${i}==}{>>cc-${id} ${kind}: the<<}{==x==}{>>cc-z${String(n).padStart(3, '0')} comment: the<<} the.`);
    } else lines.push(i % 7 === 0 ? '' : `the the the line ${i} the the the`);
  }
  const before = lines.join('\n') + '\n';
  const { threads } = parse(before);
  assert.ok(threads.length >= 30, `${threads.length} threads`);
  let after = before;
  for (const t of [...threads].reverse()) {
    const c = threadRemoveChanges(after, parse(after).threads.find((x) => x.id === t.id))[0];
    after = after.slice(0, c.from) + (t.kind === 'comment' && !t.anchor.point ? 'the the rewritten the' : c.insert) + after.slice(c.to);
  }
  const typoLast = after.replace(/line 1999 the/, 'line 1999 teh');
  const typoFirst = after.replace('line 1 the', 'line 1 teh');
  for (const [name, text, expect] of [['resolved', after, []], ['typo at the end', typoLast, ['MISMATCH']], ['typo at the start', typoFirst, ['MISMATCH']], ['untouched', before, threads.map(() => 'UNADDRESSED')]]) {
    const t0 = performance.now();
    const r = guard(before, text);
    const ms = performance.now() - t0;
    assert.deepEqual(codes(r), expect, name);
    assert.ok(ms < 200, `${name}: ${ms.toFixed(1)} ms`);
  }
});
