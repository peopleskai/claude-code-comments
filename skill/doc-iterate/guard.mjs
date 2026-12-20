// guard: the /doc-iterate finish check (DESIGN §3.1). The checkpoint text becomes literal parts plus one slot per thread.
// Each comment also owns a block (the paragraph, list item or table around its anchor, or the block above a point anchor),
// whose literal text is free once one of its comments is resolved. The edited note passes only if every other literal
// survives verbatim and each slot holds an allowed outcome. Inside a free block, the user's edits since the last pass
// must survive too. A plain anchor's "==" is ours only inside its anchor: elsewhere "==" is the user's highlight and
// plain text, so a leftover "==" of a resolved anchor is found by where it stands or by counting. Pure ESM.
import { ITEM, NOTE, blank, blockEnd, blockStart, col, decode, encode, mask, parse, strip, threadRemoveChanges } from './ccformat.mjs';

/** @typedef {import('./ccformat.mjs').Thread} Thread */
/** @typedef {import('./ccformat.mjs').Parsed} Parsed */
/** @typedef {'same'|'replied'|'resolved'} Outcome */
/**
 * @typedef {{kind: 'thread', t: Thread, from: number, to: number, raw: string, head: string, tail: string, fixed: string|null, fixedFrom: number, point: boolean, plain: boolean, block: number}} ThreadSlot
 * fixed: the exact resolved text (question, research), or null for a comment, whose resolved text is free
 * plain: the anchor marks its text with "==" (Obsidian's highlight), not CriticMarkup's "{==" and "==}"
 * @typedef {{kind: 'callouts', from: number, to: number, ids: string[], block: -1}} CalloutSlot
 * @typedef {ThreadSlot|CalloutSlot} Slot
 * @typedef {{from: number, to: number, ids: string[]}} Block raw region its comments may rewrite; overlapping regions merge
 * @typedef {{kind: 'lit', from: number, to: number, text: string, block: number}} Lit
 * block: index into blocks, or -1 for text that stays verbatim; a slot's block is the one holding it, or -1
 * @typedef {Slot|Lit} Part
 * @typedef {{j: number, q?: number, lo?: number, hi?: number}} Miss part j is not at q, or not anywhere in [lo, hi]
 * @typedef {{id: string, insertAt: number, indent: string}} ResearchTarget
 * @typedef {{line: number, col: number, beforeLine: number, expected: string, actual: string, context: string}} Mismatch
 * @typedef {{ok: true, outcomes: Record<string, Outcome>, replies: {id: string, body: string}[], callouts: number, spans: [number, number][], strays: {id: string, at: number}[]} | {ok: false, mismatch: Mismatch}} MatchResult
 * spans: where each block's text sits in the edited note. strays: a "==" left next to a resolved plain anchor's text
 * @typedef {{kind: 'insert'|'delete', from: number, to: number, text: string}} UserEdit an edit the user made since the last
 * pass, in raw checkpoint offsets. insert: the words the user added, at [from, to). delete: words the user removed from
 * somewhere in the gap [from, to] between the words left around them.
 * @typedef {{code: 'MISMATCH'|'UNADDRESSED'|'WAITING_TOUCHED'|'USER_EDIT_LOST'|'BADREPLY'|'MALFORMED'|'CONFLICT', message: string, id?: string, line?: number, thread?: string, text?: string, kind?: UserEdit['kind']} & Partial<Mismatch>} Problem
 */

const TOKEN = () => /(?=\{>>cc-|\{==|==\}|<<\})/g;
const MARKERS = () => /\{>>cc-|\{==|==\}|<<\}/g;
const HAS_TOKEN = /\{>>cc-|\{==|==\}|<<\}/;
/** Text ending in the start of a marker, which the text after it could complete. */
const ENDS_IN_TOKEN_START = /(?:\{(?:>>?(?:cc?)?|=)?|==?|<<?)$/;
const CALLOUT_HEAD = /\n\n[ \t]*> \[!info\] Research: [^\n]*/y;
const CALLOUT_LINE = /\n[ \t]*>(?: [^\n]*)?/y;
const CONFLICT = /^(?:<{7}|>{7})(?: |$)/m;
/** What a resolved plain anchor can leave around its text: both "==", the opening one, the closing one. */
const STRAYS = [['==', '=='], ['==', ''], ['', '==']];
/** Shortest prefix of an expected text that diagnose reports when the text could sit anywhere in a free range. */
const MIN_FOUND = 4;
const WORD = () => /[\p{L}\p{M}\p{N}_]+/gu;
/** From the first word character to the last. */
const WORDS = /[\p{L}\p{M}\p{N}_](?:[\s\S]*[\p{L}\p{M}\p{N}_])?/u;
/** Shortest deleted text, in non-space characters, that USER_EDIT_LOST checks: shorter words come back by chance. */
const MIN_DELETED = 4;
/** Most word edits userEdits resolves; past it the changed middle of the note counts as one replacement. */
const MAX_EDITS = 2000;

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
    threadSlots.push({ kind: 'thread', t, from: rm.from, to: rm.to, raw: before.slice(rm.from, rm.to), head: before.slice(rm.from, a.to), tail: before.slice(a.to, rm.to), fixed, fixedFrom: a.point ? rm.from : a.textFrom, point: a.point, plain: !a.point && before[a.from] === '=', block: -1 });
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

  /** @typedef {{q: number, alt?: Outcome, replies?: string[], stray?: number}} Move */
  /** @type {Miss[]} */
  const misses = [];
  const dead = new Set();
  /** @type {Move[]} */
  const choice = [];
  /** @type {number[]} where each part of the match begins */
  const start = [];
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
    /** @type {Move[]} */
    const moves = [];
    if (e.kind === 'lit') {
      if (freeText(e)) for (const q of freeEnds(j, p)) moves.push({ q });
      else if (after.startsWith(e.text, p)) moves.push({ q: p + e.text.length });
    } else if (e.kind === 'callouts') {
      for (const q of calloutEnds(p)) moves.push({ q });
    } else if (gone.has(e.t.id)) {
      if (e.fixed !== null) {
        if (after.startsWith(e.fixed, p)) moves.push({ q: p + e.fixed.length, alt: 'resolved' });
        // A plain anchor's "==" left next to its text, where no free text can absorb it: the match goes on, and guard
        // reports it as MALFORMED instead of a MISMATCH that would ask for the anchor back.
        if (e.plain) {
          for (const [pre, post] of STRAYS) {
            if (after.startsWith(pre + e.fixed + post, p)) moves.push({ q: p + pre.length + e.fixed.length + post.length, alt: 'resolved', stray: pre ? p : p + e.fixed.length });
          }
        }
      } else for (const q of freeEnds(j, p)) if (!(e.point && endsInNewline(after, p, q))) moves.push({ q, alt: 'resolved' });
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
        start[j] = p;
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
    const strays = [];
    let callouts = 0;
    parts.forEach((e, j) => {
      if (e.kind === 'callouts') callouts += 1;
      if (e.kind !== 'thread') return;
      const c = choice[j];
      outcomes[e.t.id] = /** @type {Outcome} */ (c.alt);
      for (const body of c.replies ?? []) replies.push({ id: e.t.id, body });
      if (c.stray !== undefined) strays.push({ id: e.t.id, at: c.stray });
    });
    start[parts.length] = N;
    const at = (/** @type {(e: Part) => boolean} */ f) => { const j = parts.findIndex(f); return start[j < 0 ? parts.length : j]; };
    // A block runs from its first part to the first part past its end that is not its own empty literal (a callout, say).
    /** @type {[number, number][]} */
    const spans = blocks.map((b, i) => [at((e) => e.from >= b.from), at((e) => e.from >= b.to && !(e.kind === 'lit' && e.block === i))]);
    return { ok: true, outcomes, replies, callouts, spans, strays };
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

/** The note with code and every cc anchor blanked: the user's text, plus anything a resolve left behind. @param {string} doc @param {Parsed} parsed */
const userText = (doc, parsed) => blank(mask(doc).text, parsed.threads.map((t) => [t.anchor.from, t.anchor.to]));

/**
 * Our markup that does not parse: parse().malformed plus orphan {==, ==} and <<} delimiters, outside the user's own
 * CriticMarkup. A plain anchor's leftover "==" is the user's highlight syntax too, so it is found by guard instead.
 * @param {string} doc @param {Parsed} parsed @param {string} user userText(doc, parsed)
 */
function malformedMarkup(doc, parsed, user) {
  const at = lineIndex(doc);
  const lines = doc.split('\n');
  const lineText = (/** @type {number} */ line) => lines[line - 1]?.trim() ?? '';
  const out = parsed.malformed.map((m) => ({ ...m, key: `${m.reason}\0${lineText(m.line)}` }));
  const spaces = (/** @type {string} */ s) => s.replace(/[^\n]/g, ' ');
  const m = user
    .replace(NOTE(), spaces)
    .replace(/\{==(?:(?!\{==|==\})[^\n])*==\}/g, spaces)
    .replace(/\{>>(?:(?!<<\}|\{>>)[^\n])*<<\}/g, spaces);
  for (const r of m.matchAll(/\{==|==\}|<<\}/g)) {
    const pos = at(/** @type {number} */ (r.index));
    const reason = `orphan ${r[0]}`;
    out.push({ ...pos, reason, key: `${reason}\0${lineText(pos.line)}` });
  }
  return out;
}

/**
 * MALFORMED for a "==" that a resolved plain anchor left behind (§3.1 finish step 4). Where no free text could absorb it,
 * the match found it next to the anchor's text. In a resolved comment's block, it shows as more "==" outside code and cc
 * anchors than the block's checkpoint text had: the user's own highlights keep their count, and a rewrite adds none.
 * @param {string} userBefore @param {string} userAfter userText of each side @param {Block[]} blocks
 * @param {{outcomes: Record<string, Outcome>, spans: [number, number][], strays: {id: string, at: number}[]}} match
 * @returns {Problem[]}
 */
function strayHighlights(userBefore, userAfter, blocks, { outcomes, spans, strays }) {
  const at = lineIndex(userAfter);
  /** @type {Problem[]} */
  const out = strays.map((s) => ({ code: 'MALFORMED', ...at(s.at), message: `a == is left next to the text of resolved cc-${s.id}` }));
  const eqs = (/** @type {string} */ s, /** @type {number} */ from, /** @type {number} */ to) => [...s.slice(from, to).matchAll(/==/g)].map((m) => from + /** @type {number} */ (m.index));
  blocks.forEach((b, i) => {
    const id = b.ids.find((x) => outcomes[x] === 'resolved');
    const [p, q] = spans[i];
    if (!id || strays.some((s) => p <= s.at && s.at < q)) return;
    const was = eqs(userBefore, b.from, b.to).length, now = eqs(userAfter, p, q);
    if (now.length > was) out.push({ code: 'MALFORMED', ...at(now[was]), message: `the block of cc-${id} has ${now.length} == outside comment anchors where the checkpoint had ${was}: a resolved anchor left its ==, or the rewrite added a highlight` });
  });
  return out;
}

/**
 * Index pairs [i, j] with a[i] === b[j] of a longest common subsequence, in order (Myers' O(ND) diff). Past MAX_EDITS
 * edits, only the common prefix and suffix pair up.
 * @param {string[]} a @param {string[]} b @returns {[number, number][]}
 */
function commonPairs(a, b) {
  let s = 0, n = a.length, m = b.length;
  while (s < n && s < m && a[s] === b[s]) s++;
  while (n > s && m > s && a[n - 1] === b[m - 1]) { n--; m--; }
  const N = n - s, M = m - s, off = N + M + 1;
  const v = new Int32Array(2 * off + 1);
  /** @type {Int32Array[]} trace[d]: v before step d, for diagonals -d-1..d+1 */
  const trace = [];
  let D = -1;
  search: for (let d = 0; d <= Math.min(N + M, MAX_EDITS); d++) {
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < N && y < M && a[s + x] === b[s + y]) { x++; y++; }
      v[off + k] = x;
      if (x >= N && y >= M) { D = d; break search; }
    }
  }
  /** @type {[number, number][]} */
  const mid = [];
  if (D >= 0) {
    let x = N, y = M;
    for (let d = D; d > 0; d--) {
      const t = trace[d], k = x - y;
      const down = k === -d || (k !== d && t[k + d] < t[k + d + 2]);
      const pk = down ? k + 1 : k - 1, px = t[pk + d + 1];
      while (x > (down ? px : px + 1)) { x--; y--; mid.push([s + x, s + y]); }
      x = px;
      y = px - pk;
    }
    while (x > 0) { x--; y--; mid.push([s + x, s + y]); }
  }
  /** @type {[number, number][]} */
  const pairs = [];
  for (let i = 0; i < s; i++) pairs.push([i, i]);
  pairs.push(...mid.reverse());
  for (let i = n; i < a.length; i++) pairs.push([i, i - n + m]);
  return pairs;
}

/**
 * How far a run w[a, b) of changed words can shift left and right over kept words and still give an equally short diff.
 * @param {string[]} w @param {Uint8Array} kept @param {number} a @param {number} b @returns {[number, number]}
 */
function slide(w, kept, a, b) {
  let L = 0, R = 0;
  while (a - L > 0 && kept[a - L - 1] && w[a - L - 1] === w[b - L - 1]) L++;
  while (b + R < w.length && kept[b + R] && w[a + R] === w[b + R]) R++;
  return [L, R];
}

/**
 * The user's edits since the last pass (§3.1 start step 4): a word diff of the stripped baseline and checkpoint, mapped to
 * raw checkpoint offsets. A pure insertion or deletion that could shift over equal words keeps only the words every such
 * shift changes. A deletion counts only when it has MIN_DELETED non-space characters.
 * @param {string} base baseline text, LF @param {string} cp checkpoint text, LF @returns {UserEdit[]}
 */
export function userEdits(base, cp) {
  const s = strip(cp), old = strip(base).text;
  const words = (/** @type {string} */ t) => [...t.matchAll(WORD())].map((m) => ({ w: m[0], from: /** @type {number} */ (m.index), to: /** @type {number} */ (m.index) + m[0].length }));
  const A = words(old), B = words(s.text);
  const a = A.map((x) => x.w), b = B.map((x) => x.w);
  const pairs = commonPairs(a, b);
  const toB = new Int32Array(A.length + 1).fill(-1), keptA = new Uint8Array(A.length), keptB = new Uint8Array(B.length);
  for (const [i, j] of pairs) { toB[i] = j; keptA[i] = keptB[j] = 1; }
  toB[A.length] = B.length;
  const rawFrom = (/** @type {number} */ j) => (j < B.length ? s.map[B[j].from] : cp.length);
  const rawTo = (/** @type {number} */ j) => (j >= 0 ? s.map[B[j].to - 1] + 1 : 0);
  /** The checkpoint word kept for the nearest kept baseline word from i on, stepping by dir. */
  const near = (/** @type {number} */ i, /** @type {number} */ dir) => { while (i >= 0 && i < A.length && !keptA[i]) i += dir; return i < 0 ? -1 : toB[i]; };
  /** @type {UserEdit[]} */
  const out = [];
  let pa = -1, pb = -1;
  for (const [qa, qb] of [...pairs, [A.length, B.length]]) {
    const da = pa + 1, db = qa, ia = pb + 1, ib = qb;
    if (ia < ib) {
      const [L, R] = da < db ? [0, 0] : slide(b, keptB, ia, ib);
      if (ia + R < ib - L) {
        const from = rawFrom(ia + R), to = rawTo(ib - L - 1);
        out.push({ kind: 'insert', from, to, text: cp.slice(from, to) });
      }
    }
    if (da < db) {
      const [L, R] = ia < ib ? [0, 0] : slide(a, keptA, da, db);
      const text = da + R < db - L ? old.slice(A[da + R].from, A[db - L - 1].to) : '';
      if (text.replace(/\s/g, '').length >= MIN_DELETED) out.push({ kind: 'delete', from: rawTo(near(da - L - 1, -1)), to: rawFrom(near(db + R, 1)), text });
    }
    pa = qa;
    pb = qb;
  }
  return out;
}

/**
 * USER_EDIT_LOST (§3.1 finish step 4). In the block of a resolved comment, the words the user added since the last pass
 * must survive verbatim, and words the user deleted there must not come back. Text in a thread's own highlight is the
 * comment's to change, so an insertion that overlaps an anchor, or a deletion from inside a highlight, is exempt.
 * @param {string} before @param {string} after @param {{slots: Slot[], blocks: Block[]}} pattern
 * @param {Record<string, Outcome>} outcomes @param {[number, number][]} spans @param {UserEdit[]} edits
 * @returns {Problem[]}
 */
function lostEdits(before, after, { slots, blocks }, outcomes, spans, edits) {
  const anchors = /** @type {ThreadSlot[]} */ (slots.filter((s) => s.kind === 'thread'));
  const own = (/** @type {UserEdit} */ e) => anchors.some((s) => (e.kind === 'insert' ? e.from < s.to && s.from < e.to : !s.point && s.fixedFrom <= e.from && e.to <= s.t.anchor.textTo));
  const checked = edits.filter((e) => !own(e));
  const line = lineIndex(after);
  // Note bodies don't count: a reply that quotes the user's words neither keeps nor restores them.
  const prose = (/** @type {string} */ t) => t.replace(NOTE(), '');
  /** @type {Problem[]} */
  const out = [];
  blocks.forEach((b, i) => {
    const thread = b.ids.find((id) => outcomes[id] === 'resolved');
    if (!thread) return;
    const [p, q] = spans[i];
    const now = prose(after.slice(p, q)), was = prose(before.slice(b.from, b.to));
    for (const e of checked) {
      if (e.kind === 'insert') {
        const text = WORDS.exec(before.slice(Math.max(e.from, b.from), Math.min(e.to, b.to)))?.[0];
        if (text && !now.includes(text)) out.push({ code: 'USER_EDIT_LOST', thread, kind: e.kind, text, line: line(p).line, message: `the user added ${JSON.stringify(text)} to the block of cc-${thread} since your last pass, and your rewrite dropped or changed it` });
      } else if (e.from <= b.to && b.from <= e.to && !was.includes(e.text) && now.includes(e.text)) {
        out.push({ code: 'USER_EDIT_LOST', thread, kind: e.kind, text: e.text, line: line(p + Math.max(0, after.slice(p, q).indexOf(e.text))).line, message: `the user deleted ${JSON.stringify(e.text)} from the block of cc-${thread} since your last pass, and your rewrite put it back` });
      }
    }
  });
  return out;
}

/**
 * The whole finish check (§3.1 steps 2-4).
 * @param {string} before checkpoint text, LF @param {string} after edited text, LF
 * @param {UserEdit[]} [edits] userEdits(baseline, before), or none on a first pass
 * @returns {{threads: {id: string, kind: string, status: string, outcome: Outcome|null}[], problems: Problem[], callouts: number}}
 */
export function guard(before, after, edits = []) {
  const parsed = parse(before), parsedAfter = parse(after);
  const userBefore = userText(before, parsed), userAfter = userText(after, parsedAfter);
  /** @type {Problem[]} */
  const problems = [];
  const c = CONFLICT.exec(after);
  if (c) problems.push({ code: 'CONFLICT', line: lineIndex(after)(c.index).line, message: 'conflict markers in the note' });
  const seen = new Map();
  for (const m of malformedMarkup(before, parsed, userBefore)) seen.set(m.key, (seen.get(m.key) ?? 0) + 1);
  for (const m of malformedMarkup(after, parsedAfter, userAfter)) {
    const k = seen.get(m.key) ?? 0;
    if (k) seen.set(m.key, k - 1);
    else problems.push({ code: 'MALFORMED', line: m.line, col: m.col, message: m.reason });
  }
  const pattern = buildPattern(before, parsed);
  const r = pattern.matchAfter(after);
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
  problems.push(...strayHighlights(userBefore, userAfter, pattern.blocks, r), ...lostEdits(before, after, pattern, r.outcomes, r.spans, edits));
  for (const rep of r.replies) {
    if (encode(decode(rep.body)) !== rep.body) problems.push({ code: 'BADREPLY', id: rep.id, message: `cc-${rep.id} reply body is not encoded; use the encode command: ${JSON.stringify(rep.body.slice(0, 60))}` });
  }
  return { threads, problems, callouts: r.callouts };
}
