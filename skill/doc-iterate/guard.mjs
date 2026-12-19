// guard: the /doc-iterate finish check (DESIGN §3.1). The checkpoint text becomes literal parts plus one slot per thread.
// Each comment also owns a block (the paragraph, list item or table around its anchor, or the block above a point anchor),
// whose literal text is free once one of its comments is resolved. The edited note passes only if every other literal
// survives verbatim and each slot holds an allowed outcome. Pure ESM.
import { ITEM, NOTE, blockEnd, blockStart, col, decode, encode, mask, parse, threadRemoveChanges } from './ccformat.mjs';

/** @typedef {import('./ccformat.mjs').Thread} Thread */
/** @typedef {'same'|'replied'|'resolved'} Outcome */
/**
 * @typedef {{kind: 'thread', t: Thread, from: number, to: number, raw: string, head: string, tail: string, fixed: string|null, fixedFrom: number, point: boolean, block: number}} ThreadSlot
 * fixed: the exact resolved text (question, research), or null for a comment, whose resolved text is free
 * @typedef {{kind: 'callouts', from: number, to: number, ids: string[], block: -1}} CalloutSlot
 * @typedef {ThreadSlot|CalloutSlot} Slot
 * @typedef {{from: number, to: number, ids: string[]}} Block raw region its comments may rewrite; overlapping regions merge
 * @typedef {{kind: 'lit', from: number, to: number, text: string, block: number}} Lit
 * block: index into blocks, or -1 for text that stays verbatim; a slot's block is the one holding it, or -1
 * @typedef {Slot|Lit} Part
 * @typedef {{j: number, q?: number, lo?: number, hi?: number}} Miss part j is not at q, or not anywhere in [lo, hi]
 * @typedef {{id: string, insertAt: number, indent: string}} ResearchTarget
 * @typedef {{line: number, col: number, beforeLine: number, expected: string, actual: string, context: string}} Mismatch
 * @typedef {{ok: true, outcomes: Record<string, Outcome>, replies: {id: string, body: string}[], callouts: number} | {ok: false, mismatch: Mismatch}} MatchResult
 * @typedef {{code: 'MISMATCH'|'UNADDRESSED'|'WAITING_TOUCHED'|'BADREPLY'|'MALFORMED'|'CONFLICT', message: string, id?: string, line?: number} & Partial<Mismatch>} Problem
 */

const TOKEN = () => /(?=\{>>cc-|\{==|==\}|<<\})/g;
const MARKERS = () => /\{>>cc-|\{==|==\}|<<\}/g;
const HAS_TOKEN = /\{>>cc-|\{==|==\}|<<\}/;
/** Text ending in the start of a marker, which the text after it could complete. */
const ENDS_IN_TOKEN_START = /(?:\{(?:>>?(?:cc?)?|=)?|==?|<<?)$/;
const CALLOUT_HEAD = /\n\n[ \t]*> \[!info\] Research: [^\n]*/y;
const CALLOUT_LINE = /\n[ \t]*>(?: [^\n]*)?/y;
const CONFLICT = /^(?:<{7}|>{7})(?: |$)/m;
/** Shortest prefix of an expected text that diagnose reports when the text could sit anywhere in a free range. */
const MIN_FOUND = 4;

/** @param {string} doc */
function lineIndex(doc) {
  const nl = [];
  for (let i = doc.indexOf('\n'); i >= 0; i = doc.indexOf('\n', i + 1)) nl.push(i);
  return (/** @type {number} */ o) => {
    let lo = 0, hi = nl.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (nl[mid] < o) lo = mid + 1; else hi = mid; }
    return { line: lo + 1, col: o - (lo ? nl[lo - 1] + 1 : 0) + 1 };
  };
}

/** Sorted start offsets of every occurrence of a non-empty s in doc (overlapping). @param {string} doc @param {string} s */
function occurrences(doc, s) {
  const out = [];
  for (let i = doc.indexOf(s); i >= 0; i = doc.indexOf(s, i + 1)) out.push(i);
  return out;
}

/** First index in sorted xs with xs[i] >= v. @param {number[]} xs @param {number} v */
function lowerBound(xs, v) {
  let lo = 0, hi = xs.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (xs[mid] < v) lo = mid + 1; else hi = mid; }
  return lo;
}

/** @param {number[]} a @param {number[]} b sorted */
const merge = (a, b) => (b.length ? [...new Set([...a, ...b])].sort((x, y) => x - y) : a);

/**
 * Splits the checkpoint text into literals, slots and comment blocks (§3.1 finish step 2).
 * @param {string} before checkpoint text, LF
 * @param {import('./ccformat.mjs').Parsed} [parsed] parse(before)
 */
export function buildPattern(before, parsed = parse(before)) {
  const { ranges } = mask(before);
  const lineStart = (/** @type {number} */ o) => before.lastIndexOf('\n', o - 1) + 1;

  /** @type {ThreadSlot[]} */
  const threadSlots = [];
  /** @type {Record<string, number>} end of the block above a point anchor, where research callouts go */
  const above = {};
  /** @type {Block[]} one per comment */
  const regions = [];
  for (const t of parsed.threads) {
    const a = t.anchor;
    const rm = threadRemoveChanges(before, t)[0];
    let blockAbove = -1;
    if (a.point && (before[rm.from] === '\n' || rm.from === lineStart(rm.from))) {
      const end = before[rm.from] === '\n' ? rm.from : rm.from - 1;
      if (end >= 0) {
        above[t.id] = end;
        if (before.slice(lineStart(end), end).trim()) blockAbove = end;
      }
    }
    if (t.kind === 'comment') {
      if (!a.point) regions.push({ from: blockStart(before, a.from, ranges), to: blockEnd(before, a.from, ranges), ids: [t.id] });
      else regions.push({ from: blockAbove < 0 ? rm.from : blockStart(before, blockAbove, ranges), to: rm.to, ids: [t.id] });
    }
    const fixed = t.kind === 'comment' ? null : a.point ? '' : /** @type {string} */ (a.text);
    threadSlots.push({ kind: 'thread', t, from: rm.from, to: rm.to, raw: before.slice(rm.from, rm.to), head: before.slice(rm.from, a.to), tail: before.slice(a.to, rm.to), fixed, fixedFrom: a.point ? rm.from : a.textFrom, point: a.point, block: -1 });
  }

  // A region edge inside another thread's slot moves out to that slot's edge, and overlapping regions merge into one block.
  const cut = (/** @type {number} */ x) => threadSlots.find((s) => s.from < x && x < s.to);
  /** @type {Block[]} */
  const blocks = [];
  for (const r of regions.map((r) => ({ from: cut(r.from)?.from ?? r.from, to: cut(r.to)?.to ?? r.to, ids: r.ids })).sort((x, y) => x.from - y.from)) {
    const last = blocks[blocks.length - 1];
    if (last && r.from < last.to) { last.to = Math.max(last.to, r.to); last.ids.push(...r.ids); }
    else blocks.push(r);
  }
  const blockAt = (/** @type {number} */ from, /** @type {number} */ to) => blocks.findIndex((b) => b.from <= from && to <= b.to);
  for (const s of threadSlots) s.block = blockAt(s.from, s.to);

  /** @type {ResearchTarget[]} */
  const research = [];
  /** @type {Map<number, CalloutSlot>} */
  const callouts = new Map();
  for (const s of threadSlots) {
    if (s.t.kind !== 'research') continue;
    const a = s.t.anchor;
    let ip = above[s.t.id] ?? blockEnd(before, a.from, ranges);
    const inside = [...blocks, ...threadSlots].find((r) => r.from < ip && ip < r.to);
    if (inside) ip = inside.to;
    research.push({ id: s.t.id, insertAt: ip, indent: indentOf(before, a, ranges) });
    const c = callouts.get(ip) ?? { kind: 'callouts', from: ip, to: ip, ids: [], block: -1 };
    c.ids.push(s.t.id);
    callouts.set(ip, c);
  }

  /** @type {Slot[]} */
  const slots = [...threadSlots, ...callouts.values()].sort((x, y) => x.from - y.from || (x.kind === 'callouts' ? -1 : 1));
  /** @type {Part[]} */
  const parts = [];
  const isPoint = (/** @type {Part|undefined} */ x) => x?.kind === 'thread' && x.point;
  /** A literal piece inside one block or outside all. Markers in a block's text (the user's own CriticMarkup, or markup
   * quoted in code) stay verbatim, and only the text between them is free. @param {number} from @param {number} to */
  const piece = (from, to) => {
    const block = blockAt(from, to), text = before.slice(from, to);
    let q = 0;
    if (block >= 0) {
      for (const m of text.matchAll(MARKERS())) {
        const i = /** @type {number} */ (m.index);
        if (i > q) parts.push({ kind: 'lit', from: from + q, to: from + i, text: text.slice(q, i), block });
        parts.push({ kind: 'lit', from: from + i, to: from + i + m[0].length, text: m[0], block: -1 });
        q = i + m[0].length;
      }
    }
    if (q < text.length) parts.push({ kind: 'lit', from: from + q, to, text: text.slice(q), block });
  };
  /** Literal text [from, to), cut at block edges. An empty literal inside a block lets a rewrite add text there, except
   * next to a point anchor, whose own resolved text already covers that spot. @param {number} from @param {number} to @param {Slot} [next] */
  const literal = (from, to, next) => {
    if (from === to) {
      const block = blockAt(from, to);
      if (block >= 0 && !isPoint(parts[parts.length - 1]) && !isPoint(next)) parts.push({ kind: 'lit', from, to, text: '', block });
      return;
    }
    const edges = [from, ...blocks.flatMap((b) => [b.from, b.to]).filter((x) => from < x && x < to), to];
    for (let i = 0; i + 1 < edges.length; i++) piece(edges[i], edges[i + 1]);
  };
  let p = 0;
  for (const s of slots) {
    literal(p, s.from, s);
    parts.push(s);
    p = s.to;
  }
  if (p < before.length) literal(p, before.length);

  return {
    slots,
    blocks,
    research,
    /** @param {string} after edited text, LF @returns {MatchResult} */
    matchAfter: (after) => matchAfter(before, parts, blocks, after),
  };
}

/**
 * Indent for a research callout: the point anchor's own indent, or the content indent of the list item holding the anchor.
 * @param {string} doc @param {import('./ccformat.mjs').Anchor} a @param {[number, number][]} ranges
 */
function indentOf(doc, a, ranges) {
  const ls = doc.lastIndexOf('\n', a.from - 1) + 1;
  if (a.point) return /^[ \t]*$/.test(doc.slice(ls, a.from)) ? doc.slice(ls, a.from) : '';
  const bs = blockStart(doc, a.from, ranges);
  const first = doc.slice(bs, (doc.indexOf('\n', bs) + 1 || doc.length + 1) - 1);
  const item = ITEM.exec(first);
  return item ? ' '.repeat(col(item[0])) : /^[ \t]*/.exec(first)?.[0] ?? '';
}

/** True when doc[p, q) ends with a newline and optional blanks. @param {string} doc @param {number} p @param {number} q */
function endsInNewline(doc, p, q) {
  let i = q - 1;
  while (i >= p && (doc[i] === ' ' || doc[i] === '\t')) i--;
  return i >= p && doc[i] === '\n';
}

/**
 * Walks the parts in order (§3.1 step 3). A verbatim literal must appear as is; free text (a resolved comment, or literal
 * text in a block with a resolved comment) runs to where the next part can begin, and never past a marker.
 * Failed (part, position) states are memoized, so a mismatch costs at most one visit per state.
 * @param {string} before @param {Part[]} parts @param {Block[]} blocks @param {string} after
 * @returns {MatchResult}
 */
function matchAfter(before, parts, blocks, after) {
  const N = after.length;
  // A thread's marker "{>>cc-<id> " stands only in its own anchor: note bodies encode ">", and free text holds no marker.
  // So a thread is resolved exactly when its marker is gone, and a block is free exactly when one of its comments is.
  // A marker quoted verbatim elsewhere (say in a code span) only makes this stricter.
  const gone = new Set(parts.flatMap((e) => (e.kind === 'thread' && !after.includes(`{>>cc-${e.t.id} `) ? [e.t.id] : [])));
  const free = blocks.map((b) => b.ids.some((id) => gone.has(id)));
  const freeText = (/** @type {Part|undefined} */ e) => e?.kind === 'lit' && e.block >= 0 && free[e.block];
  // In a free block, a resolved question or research anchor that more free text of its block follows can take its leftmost
  // occurrence: if it fits further right, the free text after it can absorb the difference. This keeps a block full of
  // anchors on a common word linear instead of trying every occurrence.
  const leftmost = parts.map((e, k) => e.kind === 'thread' && gone.has(e.t.id) && !!e.fixed && e.block >= 0 && freeText(parts[k + 1]) && parts[k + 1].block === e.block && !HAS_TOKEN.test(e.fixed) && !ENDS_IN_TOKEN_START.test(e.fixed));
  const tokens = [...after.matchAll(TOKEN())].map((m) => /** @type {number} */ (m.index));
  const nextToken = (/** @type {number} */ p) => { const k = lowerBound(tokens, p); return k < tokens.length ? tokens[k] : N; };
  /** @type {Map<string, number[]>} */
  const occ = new Map();
  const occIn = (/** @type {string} */ s, /** @type {number} */ lo, /** @type {number} */ hi) => {
    let o = occ.get(s);
    if (!o) occ.set(s, (o = occurrences(after, s)));
    return o.slice(lowerBound(o, lo), lowerBound(o, hi + 1));
  };

  /** Sorted offsets in [lo, hi] where part j can begin. Free text begins where it is, so it only offers lo. @returns {number[]} */
  const starts = (/** @type {number} */ j, /** @type {number} */ lo, /** @type {number} */ hi) => {
    if (j === parts.length) return lo <= N && N <= hi ? [N] : [];
    const e = parts[j];
    if (e.kind === 'lit') {
      if (freeText(e)) return [lo];
      if (!e.text) return starts(j + 1, lo, hi);
      if (j === parts.length - 1) { const q = N - e.text.length; return lo <= q && q <= hi && after.endsWith(e.text) ? [q] : []; }
      return occIn(e.text, lo, hi);
    }
    if (e.kind === 'callouts') return merge(starts(j + 1, lo, hi), occIn('\n\n', lo, hi));
    if (!gone.has(e.t.id)) return occIn(e.head, lo, hi);
    if (e.fixed === null) return [lo];
    return e.fixed ? occIn(e.fixed, lo, hi) : starts(j + 1, lo, hi);
  };

  /** @param {number} p */
  const calloutEnds = (p) => {
    const out = [p];
    const step = (/** @type {RegExp} */ re, /** @type {number} */ q) => {
      re.lastIndex = q;
      const m = re.exec(after);
      return m && !HAS_TOKEN.test(m[0]) ? re.lastIndex : -1;
    };
    for (let q = step(CALLOUT_HEAD, p); q >= 0; q = step(CALLOUT_HEAD, q)) {
      out.push(q);
      for (let l = step(CALLOUT_LINE, q); l >= 0; l = step(CALLOUT_LINE, q)) out.push((q = l));
    }
    return out;
  };

  /** @type {Miss[]} */
  const misses = [];
  const dead = new Set();
  /** @type {{q: number, alt?: Outcome, replies?: string[]}[]} */
  const choice = [];
  /** Ends of free text from p: where part j+1 can begin before the next marker. @param {number} j @param {number} p */
  const freeEnds = (j, p) => {
    const hi = nextToken(p);
    let qs;
    if (leftmost[j + 1] && parts[j + 1].block === parts[j].block) {
      const q = after.indexOf(/** @type {string} */ (/** @type {ThreadSlot} */ (parts[j + 1]).fixed), p);
      qs = q >= 0 && q <= hi ? [q] : [];
    } else qs = starts(j + 1, p, hi);
    if (!qs.length) misses.push({ j: j + 1, lo: p, hi });
    return qs;
  };

  /** @param {number} j part index @param {number} p @returns {boolean} */
  const go = (j, p) => {
    if (j === parts.length) {
      if (p !== N) misses.push({ j, q: p });
      return p === N;
    }
    const key = j * (N + 1) + p;
    if (dead.has(key)) return false;
    const e = parts[j];
    /** @type {{q: number, alt?: Outcome, replies?: string[]}[]} */
    const moves = [];
    if (e.kind === 'lit') {
      if (freeText(e)) for (const q of freeEnds(j, p)) moves.push({ q });
      else if (after.startsWith(e.text, p)) moves.push({ q: p + e.text.length });
    } else if (e.kind === 'callouts') {
      for (const q of calloutEnds(p)) moves.push({ q });
    } else if (gone.has(e.t.id)) {
      if (e.fixed !== null) { if (after.startsWith(e.fixed, p)) moves.push({ q: p + e.fixed.length, alt: 'resolved' }); }
      else for (const q of freeEnds(j, p)) if (!(e.point && endsInNewline(after, p, q))) moves.push({ q, alt: 'resolved' });
    } else {
      if (after.startsWith(e.raw, p)) moves.push({ q: p + e.raw.length, alt: 'same' });
      if (after.startsWith(e.head, p)) {
        const re = new RegExp(`\\{>>cc-${e.t.id} reply: ((?:(?!<<\\})[^\\n])*)<<\\}`, 'y');
        re.lastIndex = p + e.head.length;
        const replies = [];
        let q = re.lastIndex;
        for (let m; (m = re.exec(after)); q = re.lastIndex) replies.push(m[1]);
        if (replies.length && after.startsWith(e.tail, q)) moves.push({ q: q + e.tail.length, alt: 'replied', replies });
      }
    }
    if (!moves.length && !freeText(e)) misses.push({ j, q: p });
    for (const c of moves) {
      if (go(j + 1, c.q)) {
        choice[j] = c;
        return true;
      }
    }
    dead.add(key);
    return false;
  };

  if (go(0, 0)) {
    /** @type {Record<string, Outcome>} */
    const outcomes = {};
    const replies = [];
    let callouts = 0;
    parts.forEach((e, j) => {
      if (e.kind === 'callouts') callouts += 1;
      if (e.kind !== 'thread') return;
      const c = choice[j];
      outcomes[e.t.id] = /** @type {Outcome} */ (c.alt);
      for (const body of c.replies ?? []) replies.push({ id: e.t.id, body });
    });
    return { ok: true, outcomes, replies, callouts };
  }
  return { ok: false, mismatch: diagnose(before, parts, after, misses) };
}

/**
 * The miss that got furthest into the edited note: the literal or slot that is not where expected, with its line and
 * about 60 chars of each side.
 * @param {string} before @param {Part[]} parts @param {string} after @param {Miss[]} misses
 * @returns {Mismatch}
 */
function diagnose(before, parts, after, misses) {
  let ao = -1, bo = 0;
  for (const n of misses.length ? misses : [{ j: 0, q: 0 }]) {
    let k = n.j;
    while (k < parts.length && parts[k].kind !== 'thread' && !(parts[k].kind === 'lit' && /** @type {Lit} */ (parts[k]).text)) k++;
    const e = parts[k];
    /** @type {{text: string, from: number}[]} */
    const want = !e ? [{ text: '', from: before.length }]
      : e.kind === 'thread' ? [{ text: e.raw, from: e.from }, ...(e.fixed ? [{ text: e.fixed, from: e.fixedFrom }] : [])]
      : [{ text: /** @type {Lit} */ (e).text, from: e.from }];
    for (const x of want) {
      const at = (/** @type {number} */ m) => {
        const pre = x.text.slice(0, m);
        if (n.q !== undefined) return after.startsWith(pre, n.q) ? n.q : -1;
        const i = after.indexOf(pre, n.lo);
        return i >= 0 && i <= /** @type {number} */ (n.hi) ? i : -1;
      };
      let lo = 0, hi = x.text.length;
      while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (at(mid) >= 0) lo = mid; else hi = mid - 1; }
      if (n.q === undefined && lo < Math.min(MIN_FOUND, x.text.length)) lo = 0;
      const a = at(lo) + lo;
      if (a > ao) { ao = a; bo = x.from + lo; }
    }
  }
  const at = lineIndex(after)(ao);
  return {
    line: at.line,
    col: at.col,
    beforeLine: lineIndex(before)(bo).line,
    expected: before.slice(bo, bo + 60),
    actual: after.slice(ao, ao + 60),
    context: after.slice(Math.max(0, ao - 30), ao),
  };
}

/** Our markup that does not parse: parse().malformed plus orphan {==, ==} and <<} delimiters. @param {string} doc */
function malformedMarkup(doc) {
  const at = lineIndex(doc);
  const lines = doc.split('\n');
  const lineText = (/** @type {number} */ line) => lines[line - 1]?.trim() ?? '';
  const out = parse(doc).malformed.map((m) => ({ ...m, key: `${m.reason}\0${lineText(m.line)}` }));
  const blank = (/** @type {string} */ s) => s.replace(/[^\n]/g, ' ');
  const m = mask(doc).text
    .replace(NOTE(), blank)
    .replace(/\{==(?:(?!\{==|==\})[^\n])*==\}/g, blank)
    .replace(/\{>>(?:(?!<<\}|\{>>)[^\n])*<<\}/g, blank);
  for (const r of m.matchAll(/\{==|==\}|<<\}/g)) {
    const pos = at(/** @type {number} */ (r.index));
    const reason = `orphan ${r[0]}`;
    out.push({ ...pos, reason, key: `${reason}\0${lineText(pos.line)}` });
  }
  return out;
}

/**
 * The whole finish check (§3.1 steps 2-4).
 * @param {string} before checkpoint text, LF @param {string} after edited text, LF
 * @returns {{threads: {id: string, kind: string, status: string, outcome: Outcome|null}[], problems: Problem[], callouts: number}}
 */
export function guard(before, after) {
  const parsed = parse(before);
  /** @type {Problem[]} */
  const problems = [];
  const c = CONFLICT.exec(after);
  if (c) problems.push({ code: 'CONFLICT', line: lineIndex(after)(c.index).line, message: 'conflict markers in the note' });
  const seen = new Map();
  for (const m of malformedMarkup(before)) seen.set(m.key, (seen.get(m.key) ?? 0) + 1);
  for (const m of malformedMarkup(after)) {
    const k = seen.get(m.key) ?? 0;
    if (k) seen.set(m.key, k - 1);
    else problems.push({ code: 'MALFORMED', line: m.line, col: m.col, message: m.reason });
  }
  const r = buildPattern(before, parsed).matchAfter(after);
  const threads = parsed.threads.map((t) => ({ id: t.id, kind: t.kind, status: t.status, outcome: r.ok ? r.outcomes[t.id] : null }));
  if (!r.ok) {
    const m = r.mismatch;
    if (!problems.length) problems.push({ code: 'MISMATCH', ...m, message: `line ${m.line}: expected ${JSON.stringify(m.expected)} but found ${JSON.stringify(m.actual)} after ${JSON.stringify(m.context)}` });
    return { threads, problems, callouts: 0 };
  }
  for (const t of threads) {
    if (t.status === 'open' && t.outcome === 'same') problems.push({ code: 'UNADDRESSED', id: t.id, message: `cc-${t.id} (${t.kind}) is still open` });
    if (t.status === 'waiting' && t.outcome !== 'same') problems.push({ code: 'WAITING_TOUCHED', id: t.id, message: `cc-${t.id} waits on the user but was ${t.outcome}` });
  }
  for (const rep of r.replies) {
    if (encode(decode(rep.body)) !== rep.body) problems.push({ code: 'BADREPLY', id: rep.id, message: `cc-${rep.id} reply body is not encoded; use the encode command: ${JSON.stringify(rep.body.slice(0, 60))}` });
  }
  return { threads, problems, callouts: r.callouts };
}
