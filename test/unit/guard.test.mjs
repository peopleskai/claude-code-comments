import { test } from 'node:test';
import assert from 'node:assert/strict';
import { guard, userEdits } from '../../skill/doc-iterate/guard.mjs';
import { parse, threadRemoveChanges } from '../../skill/doc-iterate/ccformat.mjs';
import { FORMS, inForm } from './forms.mjs';

const codes = (r) => r.problems.map((p) => p.code);
const outcomes = (r) => Object.fromEntries(r.threads.map((t) => [t.id, t.outcome]));
const passes = (before, after, edits) => {
  const r = guard(before, after, edits);
  assert.deepEqual(r.problems, []);
  return r;
};
const lost = (r) => r.problems.map(({ code, thread, kind, text, line }) => ({ code, thread, kind, text, line }));
const malformed = (r) => r.problems.map(({ code, line }) => [code, line]);

for (const form of FORMS) {
  const f = (s) => inForm(form, s);
  const t = (name, fn) => test(`${name} (${form})`, fn);
  const why = f('Why ==three phases=={>>cc-a1b2 question: why not two?<<} here.\n');
  const vivid = f('Teh cat ==sat on the mat=={>>cc-k1k1 comment: more vivid<<} today, adn left.\n');
  const dayTrips = f([
    '## Food',
    '',
    'Pastéis de nata are a must.',
    '',
    '==Day trips=={>>cc-c2a1 comment: Change this to the other option we talked about.<<}{>>cc-c2a1 reply: Which option do you mean?<<}{>>cc-c2a1 comment: Swap Cascais for Óbidos.<<}: ==Sintra=={>>cc-q2b2 question: Roughly how long is the train from Lisbon to Sintra?<<}, Cascais.',
    '',
    'Budget: $1,500 per person.',
    '',
  ].join('\n'));
  const tripsWith = (line) => dayTrips.replace(/^(?:\{==|==)Day trips[^\n]*/m, () => line);

  t('U8 pass: a resolved comment whose rewrite reuses words from the paragraphs around its block', () => {
    const before = f('The door was open.\n\nShe walked ==slowly to the door=={>>cc-k7f3 comment: make this tenser<<}.\n\nThe door creaked.\n');
    const after = 'The door was open.\n\nShe walked to the door. The door was open. The door creaked.\n\nThe door creaked.\n';
    assert.deepEqual(outcomes(passes(before, after)), { k7f3: 'resolved' });
  });

  t('U8 pass: a comment changes text after (and before) its highlight in the same paragraph', () => {
    for (const after of ['Teh cat sprawled across the mat today, and left.\n', 'The cat sprawled across the mat today, and left.\n']) {
      assert.deepEqual(outcomes(passes(vivid, after)), { k1k1: 'resolved' });
    }
  });

  t('U8 pass: the Day trips follow-up rewrites its line and the question in it keeps its text', () => {
    assert.deepEqual(outcomes(passes(dayTrips, tripsWith('Day trips: Sintra, Óbidos.'))), { c2a1: 'resolved', q2b2: 'resolved' });
  });

  t('U8 pass: two comments share a block; one rewrites it, the other keeps its anchor and gets a reply', () => {
    const before = f('Start ==alpha=={>>cc-aaaa comment: shorter<<} middle ==beta=={>>cc-bbbb comment: which?<<} end.\n\nNext.\n');
    const after = f('Begin A then ==beta=={>>cc-bbbb comment: which?<<}{>>cc-bbbb reply: Which beta?<<} finish.\n\nNext.\n');
    assert.deepEqual(outcomes(passes(before, after)), { aaaa: 'resolved', bbbb: 'replied' });
  });

  t('U8 pass: a rewritten block keeps the user\'s own CriticMarkup; dropping its markers is MISMATCH', () => {
    const before = f('She said {==hello==}{>>a user note<<} and walked ==slowly=={>>cc-k7f3 comment: tenser<<} out.\n');
    assert.deepEqual(outcomes(passes(before, 'She said {==hello==}{>>a user note<<} and bolted out.\n')), { k7f3: 'resolved' });
    assert.deepEqual(codes(guard(before, 'She said hello and bolted out.\n')), ['MISMATCH']);
  });

  t('U8 pass: the user\'s ==highlights== right before and after a resolved anchor stay as they are', () => {
    const before = f('Keep ==mine== ==three phases=={>>cc-a1b2 question: why?<<}==yours== and ==slowly=={>>cc-k7f3 comment: tenser<<} ==theirs==.\n');
    const after = 'Keep ==mine== three phases==yours== and fast ==theirs==.\n';
    assert.deepEqual(outcomes(passes(before, after)), { a1b2: 'resolved', k7f3: 'resolved' });
    const question = f('Keep ==mine== ==three phases=={>>cc-a1b2 question: why?<<}==yours== here.\n\nNext.\n');
    assert.deepEqual(outcomes(passes(question, 'Keep ==mine== three phases==yours== here.\n\nNext.\n')), { a1b2: 'resolved' });
  });

  t('U8 pass: a rewrite may keep or move a user highlight inside its block', () => {
    const before = f('The ==key fact== is that she walked ==slowly=={>>cc-k7f3 comment: tenser<<} out.\n\nNext.\n');
    assert.deepEqual(outcomes(passes(before, 'The ==key fact== is that she bolted out.\n\nNext.\n')), { k7f3: 'resolved' });
    assert.deepEqual(outcomes(passes(before, 'She bolted out, and the ==key fact== stands.\n\nNext.\n')), { k7f3: 'resolved' });
  });

  t('U8 pass: a point comment rewrites the whole block above it, keeping a question\'s text inside', () => {
    const before = f('Intro.\n\nThe plan has ==three phases=={>>cc-q3q3 question: why three?<<} and a gate.\n\n{>>cc-p4p4 comment: &#91;on "The plan"&#93; tighten<<}\n\nNext.\n');
    assert.deepEqual(outcomes(passes(before, 'Intro.\n\nPlan: three phases, one gate.\n\nNext.\n')), { q3q3: 'resolved', p4p4: 'resolved' });
  });

  t('U8 pass: two adjacent anchors both resolved', () => {
    const before = f('Start ==alpha=={>>cc-aaaa comment: shorter<<}==beta=={>>cc-bbbb comment: louder<<} end.\n');
    assert.deepEqual(outcomes(passes(before, 'Start A BETA end.\n')), { aaaa: 'resolved', bbbb: 'resolved' });
    const mixed = f('Start ==alpha=={>>cc-aaaa question: why?<<}==beta=={>>cc-bbbb comment: louder<<} end.\n');
    assert.deepEqual(outcomes(passes(mixed, 'Start alphaBETA! end.\n')), { aaaa: 'resolved', bbbb: 'resolved' });
  });

  t('U8 pass: a point question removed mid-doc and at EOF', () => {
    const before = 'Para one.\n\n{>>cc-q111 question: &#91;on "Para one."&#93; why?<<}\n\nPara two.\n\n{>>cc-q222 question: and this?<<}\n';
    assert.deepEqual(outcomes(passes(before, 'Para one.\n\nPara two.\n')), { q111: 'resolved', q222: 'resolved' });
    passes('Para one.\n\n{>>cc-q333 question: last?<<}', 'Para one.');
  });

  t('U8 pass: a research callout inserted before an existing similar callout', () => {
    const before = f('Prices rose ==12% in 2024=={>>cc-r1r1 research: verify this<<} last year.\n\n> [!info] Research: prices\n> Older findings.\n\nNext para.\n');
    const callout = '\n\n> [!info] Research: prices\n> CPI data shows 11.8%.\n> Sources: [BLS](https://www.bls.gov)';
    const after = `Prices rose 12% in 2024 last year.${callout}\n\n> [!info] Research: prices\n> Older findings.\n\nNext para.\n`;
    assert.deepEqual(outcomes(passes(before, after)), { r1r1: 'resolved' });
    const misplaced = `Prices rose 12% in 2024 last year.\n\n> [!info] Research: prices\n> Older findings.${callout}\n\nNext para.\n`;
    assert.deepEqual(codes(guard(before, misplaced)), ['MISMATCH']);
  });

  t('U8 MISMATCH: a comment changes text in the next paragraph', () => {
    const before = f('Teh cat ==sat on the mat=={>>cc-k1k1 comment: more vivid<<} today.\n\nShe left, adn slept.\n');
    const r = guard(before, 'Teh cat sprawled across the mat today.\n\nShe left, and slept.\n');
    assert.deepEqual(codes(r), ['MISMATCH']);
    assert.equal(r.problems[0].line, 3);
    assert.match(r.problems[0].expected, /^dn slept/);
    assert.match(r.problems[0].actual, /^nd slept/);
  });

  t('U8 MISMATCH: a replied comment whose block free text changed', () => {
    const r = guard(vivid, f('Teh cat ==sat on the mat=={>>cc-k1k1 comment: more vivid<<}{>>cc-k1k1 reply: Which part?<<} today, and left.\n'));
    assert.deepEqual(codes(r), ['MISMATCH']);
    assert.match(r.problems[0].expected, /^dn left/);
    assert.match(r.problems[0].actual, /^nd left/);
  });

  t('U8 MISMATCH: question text changed', () => {
    const r = guard(why, 'Why three stages here.\n');
    assert.deepEqual(codes(r), ['MISMATCH']);
    assert.match(r.problems[0].actual, /^stages/);
  });

  t('U8 MISMATCH: a point-anchor removal that leaves \\n\\n', () => {
    assert.deepEqual(codes(guard('Para one.\n\n{>>cc-q111 question: why?<<}\n\nPara two.\n', 'Para one.\n\n\n\nPara two.\n')), ['MISMATCH']);
    assert.deepEqual(codes(guard('Para one.\n\n{>>cc-c111 comment: tighten<<}\n\nPara two.\n', 'Para tight.\n\n\n\nPara two.\n')), ['MISMATCH']);
  });

  t('U8 MISMATCH: typing after a reply', () => {
    const after = f('Why ==three phases=={>>cc-a1b2 question: why not two?<<}{>>cc-a1b2 reply: Which phase?<<} typed here.\n');
    const r = guard(why, after);
    assert.deepEqual(codes(r), ['MISMATCH']);
    assert.equal(r.problems[0].expected, 'here.\n');
    assert.match(r.problems[0].actual, /^typed here/);
  });

  // Claude's last pass left c2a1 waiting. Since then the user added a sentence to its line, a follow-up and a question.
  const lastPass = tripsWith(f('==Day trips=={>>cc-c2a1 comment: Change this to the other option we talked about.<<}{>>cc-c2a1 reply: Which option do you mean?<<}: Sintra, Cascais.'));
  const booked = dayTrips.replace('Cascais.', 'Cascais. Book trains a day ahead.');
  const bookedEdits = userEdits(lastPass, booked);

  t('U8 pass: a rewrite keeps the user\'s new sentence in its block', () => {
    assert.deepEqual(outcomes(passes(booked, tripsWith('Day trips: Sintra, Óbidos. Book trains a day ahead.'), bookedEdits)), { c2a1: 'resolved', q2b2: 'resolved' });
  });

  t('U8 USER_EDIT_LOST: a rewrite drops or rewords the user\'s new sentence in its block', () => {
    for (const line of ['Day trips: Sintra, Óbidos.', 'Day trips: Sintra, Óbidos. Book your trains a day ahead.']) {
      assert.deepEqual(lost(guard(booked, tripsWith(line), bookedEdits)), [{ code: 'USER_EDIT_LOST', thread: 'c2a1', kind: 'insert', text: 'Book trains a day ahead', line: 5 }], line);
    }
  });

  t('U8 USER_EDIT_LOST: a rewrite puts back words the user deleted from its block', () => {
    const last = 'The cat sat on the mat today, then left very quietly.\n\nNext.\n';
    const before = f('The cat ==sat on the mat=={>>cc-k1k1 comment: more vivid<<} today, then left.\n\nNext.\n');
    const edits = userEdits(last, before);
    assert.deepEqual(lost(guard(before, 'The cat sprawled across the mat today, then left very quietly.\n\nNext.\n', edits)), [{ code: 'USER_EDIT_LOST', thread: 'k1k1', kind: 'delete', text: 'very quietly', line: 1 }]);
    passes(before, 'The cat sprawled across the mat today, then left.\n\nNext.\n', edits);
  });

  t('U8 pass: a rewrite changes the user\'s edits inside its own highlight', () => {
    const before = f('She walked ==slowly toward the door=={>>cc-c0c0 comment: tighten<<}.\n\nNext.\n');
    const edits = userEdits('She walked slowly and quietly to the door.\n\nNext.\n', before);
    assert.deepEqual(outcomes(passes(before, 'She crept slowly and quietly to the door.\n\nNext.\n', edits)), { c0c0: 'resolved' });
  });

  t('U8 pass: with no baseline (first pass) a rewrite may drop any text in its block', () => {
    assert.deepEqual(outcomes(passes(booked, tripsWith('Day trips: Sintra, Óbidos.'))), { c2a1: 'resolved', q2b2: 'resolved' });
  });

  // USER_EDIT_LOST compares tokens, never substrings.
  const lostOf = (last, before, after) => guard(before, after, userEdits(last, before)).problems.map(({ code, kind, text }) => `${code} ${kind} ${text}`);

  t('U8 USER_EDIT_LOST B: an inserted short word is a whole token, so "nothing" does not keep "not"', () => {
    const last = 'The bridge is safe for bikes.\n';
    const before = f('The bridge is not safe for ==bikes=={>>cc-k7f3 comment: friendlier<<}.\n');
    assert.deepEqual(lostOf(last, before, 'The bridge is safe for cyclists; nothing to worry about.\n'), ['USER_EDIT_LOST insert not']);
    assert.deepEqual(lostOf(last, before, 'The bridge is not safe for cyclists.\n'), []);
  });

  t('U8 USER_EDIT_LOST B: an anchor exempts only its own highlight, so the rest of the user\'s insertion is checked', () => {
    const last = 'Day trips: Sintra, Cascais.\n';
    const own = f('Day trips: Sintra, Cascais. Book trains a day ahead because ==seats sell out=={>>cc-k7f3 comment: tighten<<}.\n');
    assert.deepEqual(lostOf(last, own, 'Day trips: Sintra, Cascais. Seats go fast.\n'), ['USER_EDIT_LOST insert Book trains a day ahead because']);
    assert.deepEqual(lostOf(last, own, 'Day trips: Sintra, Cascais. Book trains a day ahead because seats go fast.\n'), []);
    const other = f('==Day trips=={>>cc-k7f3 comment: swap Cascais for Obidos<<}: Sintra, Cascais. Book trains a day ahead, seats ==sell=={>>cc-a1b2 question: how fast?<<} out.\n');
    assert.deepEqual(lostOf(last, other, 'Day trips: Sintra, Obidos. sell\n'), ['USER_EDIT_LOST insert Book trains a day ahead, seats', 'USER_EDIT_LOST insert out']);
    assert.deepEqual(lostOf(last, other, 'Day trips: Sintra, Obidos. Book trains a day ahead, seats sell out.\n'), []);
  });

  t('U8 USER_EDIT_LOST B: each deleted sentence counts on its own, so a partial restore is caught', () => {
    const last = 'Lisbon in May. Cascais is crowded. Cascais has beaches. Sintra is cool.\n';
    const before = f('==Lisbon in May=={>>cc-k7f3 comment: add a short intro<<}. Sintra is cool.\n');
    assert.deepEqual(lostOf(last, before, 'Lisbon in May is warm. Cascais has beaches. Sintra is cool.\n'), ['USER_EDIT_LOST delete Cascais has beaches']);
    assert.deepEqual(lostOf(last, before, 'Lisbon in May is warm. Sintra is cool.\n'), []);
  });

  t('U8 USER_EDIT_LOST B: a deleted short word counts when it comes back next to an old neighbour, not elsewhere', () => {
    const before = f('Prices are ==low=={>>cc-c002 comment: tighten<<}; nothing else changes.\n');
    assert.deepEqual(lostOf('Prices are not low; nothing else changes.\n', before, 'Prices are not low; nothing else changes.\n'), ['USER_EDIT_LOST delete not']);
    const last = 'We go to the store at noon.\n';
    const store = f('We go to store at ==noon=={>>cc-c1c1 comment: earlier<<}.\n');
    assert.deepEqual(lostOf(last, store, 'We go to store at nine; the bus is late.\n'), []);
    assert.deepEqual(lostOf(last, store, 'We go to the store at nine.\n'), ['USER_EDIT_LOST delete the']);
  });

  t('U8 USER_EDIT_LOST B: markup-only edits count, so a wikilink or bold the user added must survive', () => {
    const last = 'Visit Sintra on day two. See the palace.\n';
    for (const [open, close] of [['[[', ']]'], ['**', '**']]) {
      const before = f(`Visit ${open}Sintra${close} on day two. See the ==palace=={>>cc-c002 comment: shorter<<}.\n`);
      assert.deepEqual(lostOf(last, before, 'Visit Sintra on day two. See it.\n'), [`USER_EDIT_LOST insert ${open}`, `USER_EDIT_LOST insert ${close}`], open);
      assert.deepEqual(lostOf(last, before, `Visit ${open}Sintra${close} on day two. See it.\n`), [], open);
    }
  });

  t('U8 MISMATCH C: a resolved question keeps its text as whole tokens inside a rewritten block', () => {
    const before = f('==Day trips=={>>cc-k7f3 comment: tighten<<}: the bridge is ==safe=={>>cc-a1b2 question: really?<<} and costs ==$30=={>>cc-b2c3 question: per person?<<}.\n');
    for (const after of ['Day trips: the bridge is unsafe and costs $300.\n', 'Day trips: bridge safety is fine and costs $30.\n', 'Day trips: the bridge is safe and costs $30.50.\n', 'Day trips: the bridge is safe and costs $30,000.\n']) {
      assert.deepEqual(codes(guard(before, after)), ['MISMATCH'], after);
    }
    assert.deepEqual(outcomes(passes(before, 'Trips: the bridge is safe, and costs $30.\n')), { k7f3: 'resolved', a1b2: 'resolved', b2c3: 'resolved' });
    passes(f('An un==safe=={>>cc-a1b2 question: really?<<} bridge, ==they say=={>>cc-k7f3 comment: cite<<}.\n'), 'An unsafe bridge, per the city.\n');
  });

  t('U8 MISMATCH D: a block typed next to a resolved comment\'s block, or a rewrite that adds a block, is MISMATCH', () => {
    const before = f('Intro paragraph.\n\nWe leave ==early=={>>cc-k7f3 comment: say what time<<}.\n\nClosing paragraph.\n');
    const claude = 'Intro paragraph.\n\nWe leave at 7 am.\n\nClosing paragraph.\n';
    passes(before, claude);
    for (const after of [claude.replace('7 am.', '7 am.\n\nUser typed this.'), claude.replace('Intro paragraph.\n\n', 'Intro paragraph.\n\nUser typed this.\n\n'), claude.replace('7 am.', '7 am.\n- a typed list item')]) {
      assert.deepEqual(codes(guard(before, after)), ['MISMATCH'], after);
    }
    const item = f('- one ==item=={>>cc-k7f3 comment: say which<<}\n- two\n');
    passes(item, '- one thing\n- two\n');
    assert.deepEqual(codes(guard(item, '- one thing\n- typed\n- two\n')), ['MISMATCH']);
  });

  t('U8 MISMATCH E: a rewrite keeps the user\'s CriticMarkup delimiters and {>> <<} notes verbatim', () => {
    const before = f('She ==walked=={>>cc-k7f3 comment: tenser<<} {++very ++}slowly {~~to~>toward~~} the door{>>check with Ana<<}.\n');
    passes(before, 'She crept {++very ++}slowly {~~to~>toward~~} the door{>>check with Ana<<}.\n');
    for (const after of ['She crept slowly toward the door{>>check with Ana<<}.\n', 'She crept {++very ++}slowly {~~to~>toward~~} the door{>>Ana agreed<<}.\n', 'She crept {++very ++}slowly {~~to~>toward~~} the door.\n']) {
      assert.deepEqual(codes(guard(before, after)), ['MISMATCH'], after);
    }
  });

  t('U8 UNADDRESSED: an open thread left as is', () => {
    const before = why + f('She walked ==slowly=={>>cc-k7f3 comment: tenser<<} out.\n');
    const r = guard(before, `Why three phases here.\n${before.split('\n')[1]}\n`);
    assert.deepEqual(r.problems.map((p) => [p.code, p.id]), [['UNADDRESSED', 'k7f3']]);
  });

  t('U8 BADREPLY: a raw | in a reply', () => {
    const r = guard(why, f('Why ==three phases=={>>cc-a1b2 question: why not two?<<}{>>cc-a1b2 reply: a | b<<} here.\n'));
    assert.deepEqual(r.problems.map((p) => [p.code, p.id]), [['BADREPLY', 'a1b2']]);
  });

  t('U8 the check takes under a second on a 2,000-line note with 30 threads', () => {
    const kinds = ['comment', 'question', 'research'];
    const lines = [];
    for (let i = 0; i < 2000; i++) {
      if (i % 66 === 10) {
        const n = lines.filter((l) => l.includes('{>>cc-')).length;
        const id = `t${String(n).padStart(3, '0')}`;
        const kind = kinds[n % 3];
        lines.push(n % 5 === 4 ? `the end of the para.\n\n{>>cc-${id} ${kind}: point the the<<}` : f(`the the ==the word ${i}=={>>cc-${id} ${kind}: the<<}==x=={>>cc-z${String(n).padStart(3, '0')} comment: the<<} the.`));
      } else lines.push(i % 7 === 0 ? '' : `the the the line ${i} the the the`);
    }
    const before = lines.join('\n') + '\n';
    const { threads } = parse(before);
    assert.ok(threads.length >= 30, `${threads.length} threads`);
    let after = before;
    for (const th of [...threads].reverse()) {
      const c = threadRemoveChanges(after, parse(after).threads.find((x) => x.id === th.id))[0];
      after = after.slice(0, c.from) + (th.kind === 'comment' && !th.anchor.point ? 'the the rewritten the' : c.insert) + after.slice(c.to);
    }
    const typoLast = after.replace(/line 1999 the/, 'line 1999 teh');
    const typoFirst = after.replace('line 1 the', 'line 1 teh');
    for (const [name, text, expect] of [['resolved', after, []], ['typo at the end', typoLast, ['MISMATCH']], ['typo at the start', typoFirst, ['MISMATCH']], ['untouched', before, threads.map(() => 'UNADDRESSED')]]) {
      const t0 = performance.now();
      const r = guard(before, text);
      const ms = performance.now() - t0;
      assert.deepEqual(codes(r), expect, name);
      assert.ok(ms < 1000, `${name}: ${ms.toFixed(1)} ms`);
    }
  });

  t('U8 the check takes under a second on one 990-line paragraph whose 80 anchors are all on "the"', () => {
    const lines = [];
    for (let i = 0; i < 990; i++) {
      const id = String(i).padStart(3, '0');
      lines.push(i % 25 === 5 ? f(`the ==the=={>>cc-q${id} question: the?<<} line ${i} ==the=={>>cc-c${id} comment: the<<} the`) : `the the the line ${i} the the the`);
    }
    const before = `${lines.join('\n')}\n\nThe end, the last line.\n`;
    const after = before.replace(/(?:\{==|==)the(?:==\}|==)\{>>cc-q\d{3} question: the\?<<\}/g, 'the').replace(/(?:\{==|==)the(?:==\}|==)\{>>cc-c\d{3} comment: the<<\}/g, 'the rewritten');
    assert.equal(parse(before).threads.length, 80);
    for (const [name, text, expect] of [['resolved', after, []], ['typo after the block', after.replace('the last line', 'teh last line'), ['MISMATCH']]]) {
      const t0 = performance.now();
      const r = guard(before, text);
      const ms = performance.now() - t0;
      assert.deepEqual(codes(r), expect, name);
      assert.ok(ms < 1000, `${name}: ${ms.toFixed(1)} ms`);
    }
  });
}

test('U8 G: a duplicated id is no thread, so both copies stay as they are while another thread resolves', () => {
  const before = 'First ==alpha=={>>cc-aaaa question: what?<<} here.\n\nCopy: ==alpha=={>>cc-aaaa question: what?<<} here.\n\nWhy ==beta=={>>cc-bbbb question: why?<<} now.\n';
  const after = before.replace('==beta=={>>cc-bbbb question: why?<<}', 'beta');
  assert.deepEqual(outcomes(passes(before, after)), { bbbb: 'resolved' });
  assert.deepEqual(codes(guard(before, after.replace('==alpha=={>>cc-aaaa question: what?<<} here.\n\nCopy', 'alpha here.\n\nCopy'))), ['MISMATCH']);
});

test('U8 D: a comment on a paragraph cannot change the quote or callout touching it, nor the other way round', () => {
  const callout = 'We leave ==early=={>>cc-k7f3 comment: say what time<<}.\n> [!warning] My note\n> Never book the 7:10 train.\n\nNext.\n';
  const done = 'We leave at 7 am.\n> [!warning] My note\n> Never book the 7:10 train.\n\nNext.\n';
  passes(callout, done);
  assert.deepEqual(codes(guard(callout, done.replace('Never book', 'Book'))), ['MISMATCH']);
  const quote = '> A quoted line.\nA ==plain=={>>cc-k7f3 comment: simpler<<} line.\n\nNext.\n';
  passes(quote, '> A quoted line.\nA simple line.\n\nNext.\n');
  assert.deepEqual(codes(guard(quote, '> A changed line.\nA simple line.\n\nNext.\n')), ['MISMATCH']);
});

test('U8 I: a conflict example inside a code fence is no CONFLICT', () => {
  const before = 'How to read a conflict:\n\n```\n<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> branch\n```\n\nWhy ==three=={>>cc-a1b2 question: why?<<} here.\n';
  passes(before, before.replace('==three=={>>cc-a1b2 question: why?<<}', 'three'));
  assert.deepEqual(codes(guard(before, before.replace('Why', '<<<<<<< HEAD\nWhy'))), ['CONFLICT']);
});

test('U8 T: a point comment owns the whole run of blocks above it, so a heading right above a table can be edited', () => {
  const before = 'Intro.\n\n# Data\n| a | b |\n|---|---|\n| 1 | 2 |\n\n{>>cc-ab12 comment: [on "Data"] call it Dataset<<}\n\nOutro.\n';
  const after = 'Intro.\n\n# Dataset\n| a | b |\n|---|---|\n| 1 | 2 |\n\nOutro.\n';
  assert.deepEqual(outcomes(passes(before, after)), { ab12: 'resolved' });
  assert.deepEqual(codes(guard(before, after.replace('Intro.', 'Intro!'))), ['MISMATCH']);
});

test('U8 MALFORMED: a leftover {== or ==} of a CriticMarkup anchor', () => {
  const before = 'She walked {==slowly==}{>>cc-k7f3 comment: tenser<<} in.\n';
  for (const after of ['She walked fast==} in.\n', 'She walked {==fast in.\n']) assert.deepEqual(malformed(guard(before, after)), [['MALFORMED', 1]], after);
  const q = 'Why {==three phases==}{>>cc-a1b2 question: why not two?<<} here.\n';
  assert.deepEqual(malformed(guard(q, 'Why {==three phases here.\n')), [['MALFORMED', 1]]);
});

test('U8 MALFORMED: a == left by a plain anchor, next to a question\'s text or in a rewritten block', () => {
  const q = 'Intro.\n\nWhy ==three phases=={>>cc-a1b2 question: why not two?<<} here.\n';
  for (const after of ['Why ==three phases== here.', 'Why ==three phases here.', 'Why three phases== here.']) {
    const r = guard(q, `Intro.\n\n${after}\n`);
    assert.deepEqual(malformed(r), [['MALFORMED', 3]], after);
    assert.match(r.problems[0].message, /cc-a1b2/, after);
  }
  const c = 'Intro.\n\nThe ==key fact== is she walked ==slowly=={>>cc-k7f3 comment: tenser<<} in.\n\nNext.\n';
  for (const after of ['The ==key fact== is she walked ==fast== in.', 'The ==key fact== is she walked fast== in.', 'The ==key fact== is ==she walked fast in.']) {
    const r = guard(c, `Intro.\n\n${after}\n\nNext.\n`);
    assert.deepEqual(malformed(r), [['MALFORMED', 3]], after);
    assert.match(r.problems[0].message, /cc-k7f3/, after);
  }
  const trips = 'Pastéis.\n\n==Day trips=={>>cc-c2a1 comment: Swap Cascais for Óbidos.<<}: ==Sintra=={>>cc-q2b2 question: how long?<<}, Cascais.\n';
  assert.deepEqual(malformed(guard(trips, 'Pastéis.\n\nDay trips: ==Sintra==, Óbidos.\n')), [['MALFORMED', 3]]);
  passes(trips, 'Pastéis.\n\nDay trips: Sintra, Óbidos.\n');
});
