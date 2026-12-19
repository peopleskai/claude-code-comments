// U8 (DESIGN §4): the finish guard on hand-built before/after pairs, plus its speed on a large note.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guard, userEdits } from '../../skill/doc-iterate/guard.mjs';
import { parse, threadRemoveChanges } from '../../skill/doc-iterate/ccformat.mjs';

const codes = (r) => r.problems.map((p) => p.code);
const outcomes = (r) => Object.fromEntries(r.threads.map((t) => [t.id, t.outcome]));
const passes = (before, after, edits) => {
  const r = guard(before, after, edits);
  assert.deepEqual(r.problems, []);
  return r;
};
const lost = (r) => r.problems.map(({ code, thread, kind, text, line }) => ({ code, thread, kind, text, line }));
const why = 'Why {==three phases==}{>>cc-a1b2 question: why not two?<<} here.\n';
const vivid = 'Teh cat {==sat on the mat==}{>>cc-k1k1 comment: more vivid<<} today, adn left.\n';
const dayTrips = [
  '## Food',
  '',
  'Pastéis de nata are a must.',
  '',
  '{==Day trips==}{>>cc-c2a1 comment: Change this to the other option we talked about.<<}{>>cc-c2a1 reply: Which option do you mean?<<}{>>cc-c2a1 comment: Swap Cascais for Óbidos.<<}: {==Sintra==}{>>cc-q2b2 question: Roughly how long is the train from Lisbon to Sintra?<<}, Cascais.',
  '',
  'Budget: $1,500 per person.',
  '',
].join('\n');
const tripsWith = (line) => dayTrips.replace(/^\{==Day trips[^\n]*/m, () => line);

test('U8 pass: a resolved comment whose rewrite reuses words from the paragraphs around its block', () => {
  const before = 'The door was open.\n\nShe walked {==slowly to the door==}{>>cc-k7f3 comment: make this tenser<<}.\n\nThe door creaked.\n';
  const after = 'The door was open.\n\nShe walked to the door. The door was open. The door creaked.\n\nThe door creaked.\n';
  assert.deepEqual(outcomes(passes(before, after)), { k7f3: 'resolved' });
});

test('U8 pass: a comment changes text after (and before) its highlight in the same paragraph', () => {
  for (const after of ['Teh cat sprawled across the mat today, and left.\n', 'The cat sprawled across the mat today, and left.\n']) {
    assert.deepEqual(outcomes(passes(vivid, after)), { k1k1: 'resolved' });
  }
});

test('U8 pass: the Day trips follow-up rewrites its line and the question in it keeps its text', () => {
  assert.deepEqual(outcomes(passes(dayTrips, tripsWith('Day trips: Sintra, Óbidos.'))), { c2a1: 'resolved', q2b2: 'resolved' });
});

test('U8 pass: two comments share a block; one rewrites it, the other keeps its anchor and gets a reply', () => {
  const before = 'Start {==alpha==}{>>cc-aaaa comment: shorter<<} middle {==beta==}{>>cc-bbbb comment: which?<<} end.\n\nNext.\n';
  const after = 'Begin A then {==beta==}{>>cc-bbbb comment: which?<<}{>>cc-bbbb reply: Which beta?<<} finish.\n\nNext.\n';
  assert.deepEqual(outcomes(passes(before, after)), { aaaa: 'resolved', bbbb: 'replied' });
});

test('U8 pass: a rewritten block keeps the user\'s own CriticMarkup; changing its markers is MISMATCH', () => {
  const before = 'She said {==hello==}{>>a user note<<} and walked {==slowly==}{>>cc-k7f3 comment: tenser<<} out.\n';
  assert.deepEqual(outcomes(passes(before, 'She said {==hello==}{>>a user note<<} and bolted out.\n')), { k7f3: 'resolved' });
  assert.deepEqual(codes(guard(before, 'She said hello and bolted out.\n')), ['MISMATCH']);
});

test('U8 pass: a point comment rewrites the whole block above it, keeping a question\'s text inside', () => {
  const before = 'Intro.\n\nThe plan has {==three phases==}{>>cc-q3q3 question: why three?<<} and a gate.\n\n{>>cc-p4p4 comment: &#91;on "The plan"&#93; tighten<<}\n\nNext.\n';
  assert.deepEqual(outcomes(passes(before, 'Intro.\n\nPlan: three phases, one gate.\n\nNext.\n')), { q3q3: 'resolved', p4p4: 'resolved' });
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

test('U8 MISMATCH: a comment changes text in the next paragraph', () => {
  const before = 'Teh cat {==sat on the mat==}{>>cc-k1k1 comment: more vivid<<} today.\n\nShe left, adn slept.\n';
  const r = guard(before, 'Teh cat sprawled across the mat today.\n\nShe left, and slept.\n');
  assert.deepEqual(codes(r), ['MISMATCH']);
  assert.equal(r.problems[0].line, 3);
  assert.match(r.problems[0].expected, /^dn slept/);
  assert.match(r.problems[0].actual, /^nd slept/);
});

test('U8 MISMATCH: the Day trips rewrite alters the question text', () => {
  const r = guard(dayTrips, tripsWith('Day trips: Cintra, Óbidos.'));
  assert.deepEqual(codes(r), ['MISMATCH']);
  assert.equal(r.problems[0].line, 5);
});

test('U8 MISMATCH: a replied comment whose block free text changed', () => {
  const r = guard(vivid, 'Teh cat {==sat on the mat==}{>>cc-k1k1 comment: more vivid<<}{>>cc-k1k1 reply: Which part?<<} today, and left.\n');
  assert.deepEqual(codes(r), ['MISMATCH']);
  assert.match(r.problems[0].expected, /^dn left/);
  assert.match(r.problems[0].actual, /^nd left/);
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

// Claude's last pass left c2a1 waiting. Since then the user added a sentence to its line, a follow-up and a question.
const lastPass = tripsWith('{==Day trips==}{>>cc-c2a1 comment: Change this to the other option we talked about.<<}{>>cc-c2a1 reply: Which option do you mean?<<}: Sintra, Cascais.');
const booked = dayTrips.replace('Cascais.', 'Cascais. Book trains a day ahead.');
const bookedEdits = userEdits(lastPass, booked);

test('U8 pass: a rewrite keeps the user\'s new sentence in its block', () => {
  assert.deepEqual(outcomes(passes(booked, tripsWith('Day trips: Sintra, Óbidos. Book trains a day ahead.'), bookedEdits)), { c2a1: 'resolved', q2b2: 'resolved' });
});

test('U8 USER_EDIT_LOST: a rewrite drops or rewords the user\'s new sentence in its block', () => {
  for (const line of ['Day trips: Sintra, Óbidos.', 'Day trips: Sintra, Óbidos. Book your trains a day ahead.']) {
    assert.deepEqual(lost(guard(booked, tripsWith(line), bookedEdits)), [{ code: 'USER_EDIT_LOST', thread: 'c2a1', kind: 'insert', text: 'Book trains a day ahead', line: 5 }], line);
  }
});

test('U8 USER_EDIT_LOST: a rewrite puts back words the user deleted from its block', () => {
  const last = 'The cat sat on the mat today, then left very quietly.\n\nNext.\n';
  const before = 'The cat {==sat on the mat==}{>>cc-k1k1 comment: more vivid<<} today, then left.\n\nNext.\n';
  const edits = userEdits(last, before);
  assert.deepEqual(lost(guard(before, 'The cat sprawled across the mat today, then left very quietly.\n\nNext.\n', edits)), [{ code: 'USER_EDIT_LOST', thread: 'k1k1', kind: 'delete', text: 'very quietly', line: 1 }]);
  passes(before, 'The cat sprawled across the mat today, then left.\n\nNext.\n', edits);
});

test('U8 pass: a rewrite changes the user\'s edits inside its own highlight', () => {
  const before = 'She walked {==slowly toward the door==}{>>cc-c0c0 comment: tighten<<}.\n\nNext.\n';
  const edits = userEdits('She walked slowly and quietly to the door.\n\nNext.\n', before);
  assert.deepEqual(outcomes(passes(before, 'She crept slowly and quietly to the door.\n\nNext.\n', edits)), { c0c0: 'resolved' });
});

test('U8 pass: with no baseline (first pass) a rewrite may drop any text in its block', () => {
  assert.deepEqual(outcomes(passes(booked, tripsWith('Day trips: Sintra, Óbidos.'))), { c2a1: 'resolved', q2b2: 'resolved' });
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

test('U8 guard stays under 200 ms on one 990-line paragraph whose 80 anchors are all on "the"', () => {
  const lines = [];
  for (let i = 0; i < 990; i++) {
    const id = String(i).padStart(3, '0');
    lines.push(i % 25 === 5 ? `the {==the==}{>>cc-q${id} question: the?<<} line ${i} {==the==}{>>cc-c${id} comment: the<<} the` : `the the the line ${i} the the the`);
  }
  const before = `${lines.join('\n')}\n\nThe end, the last line.\n`;
  const after = before.replace(/\{==the==\}\{>>cc-q\d{3} question: the\?<<\}/g, 'the').replace(/\{==the==\}\{>>cc-c\d{3} comment: the<<\}/g, 'the rewritten');
  assert.equal(parse(before).threads.length, 80);
  for (const [name, text, expect] of [['resolved', after, []], ['typo after the block', after.replace('the last line', 'teh last line'), ['MISMATCH']]]) {
    const t0 = performance.now();
    const r = guard(before, text);
    const ms = performance.now() - t0;
    assert.deepEqual(codes(r), expect, name);
    assert.ok(ms < 200, `${name}: ${ms.toFixed(1)} ms`);
  }
});
