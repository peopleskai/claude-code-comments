import { ITEM, NOTE, blank, blockEnd, blockStart, col, decode, encode, lineCol, lineEndAt, lineStartAt, lowerBound, mask, parse, strip, threadRemoveChanges } from './ccformat.mjs';

/** @typedef {import('./ccformat.mjs').Thread} Thread */
/** @typedef {import('./ccformat.mjs').Parsed} Parsed */
/** @typedef {'same'|'replied'|'resolved'} Outcome */
/**
 * @typedef {{kind: 'thread', t: Thread, from: number, to: number, raw: string, head: string, tail: string, fixed: string|null, fixedFrom: number, bound: [boolean, boolean], point: boolean, plain: boolean, block: number}} ThreadSlot
 * fixed: the exact resolved text (question, research), or null for a comment, whose resolved text is free
 * bound: whether the resolved text must not join a word or number on its left and right: true unless it did in the checkpoint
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
 * @typedef {{ok: true, outcomes: Record<string, Outcome>, replies: {id: string, body: string}[], spans: [number, number][], strays: {id: string, at: number}[]} | {ok: false, mismatch: Mismatch}} MatchResult
 * spans: where each block's text sits in the edited note. strays: a "==" left next to a resolved plain anchor's text
 * @typedef {{kind: 'insert', from: number, to: number, text: string} | {kind: 'delete', from: number, to: number, text: string, left: string|null, right: string|null}} UserEdit
 * an edit the user made since the last pass, in raw checkpoint offsets. insert: the tokens the user added, at [from, to).
 * delete: the stripped baseline text the user removed from somewhere in the gap [from, to] between the tokens left around
 * it, and the baseline tokens next to it.
 * @typedef {{w: string, from: number, to: number}} Tok a word or one character of punctuation or markup
 * @typedef {{code: 'MISMATCH'|'UNADDRESSED'|'WAITING_TOUCHED'|'USER_EDIT_LOST'|'BADREPLY'|'MALFORMED'|'CONFLICT', message: string, id?: string, line?: number, thread?: string, text?: string, kind?: UserEdit['kind']} & Partial<Mismatch>} Problem
 */

const DELIMS = ['{>>', '<<}', '{==', '==}', '{++', '++}', '{--', '--}', '{~~', '~>', '~~}'];
const reEscape = (/** @type {string} */ s) => s.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');
const ANY_DELIM = DELIMS.map(reEscape).join('|');
const DELIM_AT = () => new RegExp(`(?=${ANY_DELIM})`, 'g');
const HAS_DELIM = new RegExp(ANY_DELIM);
const MARKERS = () => new RegExp(`\\{>>(?:(?!<<\\})[^\\n])*<<\\}|${ANY_DELIM}`, 'g');
const ENDS_IN_DELIM_START = new RegExp(`(?:${[...new Set(DELIMS.flatMap((d) => [...d].slice(1).map((_, i) => d.slice(0, i + 1))))].map(reEscape).join('|')})$`);
const CALLOUT_HEAD = /\n\n[ \t]*> \[!info\] Research: [^\n]*/y;
const CALLOUT_LINE = /\n[ \t]*>(?: [^\n]*)?/y;
const CONFLICT = /^(?:<{7}|>{7})(?: |$)/m;
const STRAYS = [['==', '=='], ['==', ''], ['', '==']];
/** A mismatch searched for in a range counts as found only from this many matching characters. */
const MIN_FOUND_PREFIX = 4;
const WORD = () => /[\p{L}\p{M}\p{N}_]+/gu;
const WORD_CHAR = /[\p{L}\p{M}\p{N}_]/u;
const TOKEN = () => /[\p{L}\p{M}\p{N}_]+|[^\s\p{L}\p{M}\p{N}_]/gu;
/** A deleted run shorter than this many characters is matched only next to one of its old neighbours. */
const MIN_RUN_WITHOUT_NEIGHBOUR = 4;
const EXCERPT = 60;
const MAX_EDITS = 2000;

/** Whether a boundary at s[i] splits a word or a number. @param {string} s @param {number} i */
function splitsToken(s, i) {
  if (i <= 0 || i >= s.length) return false;
  if (WORD_CHAR.test(s[i - 1]) && WORD_CHAR.test(s[i])) return true;
  const digit = (/** @type {number} */ k) => k >= 0 && k < s.length && s[k] >= '0' && s[k] <= '9';
  return (/[.,]/.test(s[i - 1]) && digit(i - 2) && digit(i)) || (/[.,]/.test(s[i]) && digit(i - 1) && digit(i + 1));
}

/** @param {string} doc @param {string} s */
function occurrences(doc, s) {
  const out = [];
  for (let i = doc.indexOf(s); i >= 0; i = doc.indexOf(s, i + 1)) out.push(i);
  return out;
}

/** @param {number[]} a @param {number[]} b sorted */
const merge = (a, b) => (b.length ? [...new Set([...a, ...b])].sort((x, y) => x - y) : a);

/**
 * parse(doc) without the threads whose marker "{>>cc-<id> " also stands outside their own anchor: a copy-pasted anchor, or
 * a broken note with the same id. Neither copy can be resolved on its own, so each such thread goes to malformed instead.
 * @param {string} doc @returns {Parsed}
 */
export function parseUniqueThreads(doc) {
  const parsed = parse(doc);
  const text = mask(doc).text;
  const at = lineCol(doc);
  /** @type {import('./ccformat.mjs').Malformed[]} */
  const dup = [];
  const threads = parsed.threads.filter((t) => {
    const elsewhere = occurrences(text, `{>>cc-${t.id} `).filter((o) => o < t.anchor.from || o >= t.anchor.to);
    if (!elsewhere.length) return true;
    dup.push({ ...at(t.anchor.from), reason: `cc-${t.id} also appears at line ${[...new Set(elsewhere.map((o) => at(o).line))].join(', ')}` });
    return false;
  });
  if (!dup.length) return parsed;
  return { threads, malformed: [...parsed.malformed, ...dup].sort((a, b) => a.line - b.line || a.col - b.col) };
}

/** Line of the first git conflict marker outside code, or 0. @param {string} doc */
export function conflictLine(doc) {
  const c = CONFLICT.exec(mask(doc).text);
  return c ? lineCol(doc)(c.index).line : 0;
}

/**
 * Splits the checkpoint text into literals, slots and comment blocks.
 * @param {string} before checkpoint text, LF
 * @param {Parsed} parsed parseUniqueThreads(before)
 */
export function buildPattern(before, parsed) {
  const { ranges } = mask(before);
  const groupStart = (/** @type {number} */ o) => {
    let s = blockStart(before, o, ranges);
    while (s > 0 && before.slice(lineStartAt(before, s - 1), s - 1).trim()) {
      const p = blockStart(before, s - 1, ranges);
      if (p >= s) break;
      s = p;
    }
    return s;
  };
  const stripped = strip(before);
  const reader = { text: stripped.text, at: new Int32Array(before.length + 1).fill(-1) };
  stripped.rawOffsets.forEach((raw, k) => { reader.at[raw] = k; });

  /** @type {ThreadSlot[]} */
  const threadSlots = [];
  /** @type {Record<string, number>} */
  const lineAboveEnd = {};
  /** @type {Block[]} */
  const regions = [];
  for (const t of parsed.threads) {
    const a = t.anchor;
    const rm = threadRemoveChanges(before, t)[0];
    let blockAbove = -1;
    if (a.point && (before[rm.from] === '\n' || rm.from === lineStartAt(before, rm.from))) {
      const end = before[rm.from] === '\n' ? rm.from : rm.from - 1;
      if (end >= 0) {
        lineAboveEnd[t.id] = end;
        if (before.slice(lineStartAt(before, end), end).trim()) blockAbove = end;
      }
    }
    if (t.kind === 'comment') {
      if (!a.point) regions.push({ from: blockStart(before, a.from, ranges), to: blockEnd(before, a.from, ranges), ids: [t.id] });
      else regions.push({ from: blockAbove < 0 ? rm.from : groupStart(blockAbove), to: rm.to, ids: [t.id] });
    }
    const fixed = t.kind === 'comment' ? null : a.point ? '' : /** @type {string} */ (a.text);
    const i = fixed ? reader.at[a.textFrom] : -1;
    /** @type {[boolean, boolean]} */
    const bound = i >= 0 ? [!splitsToken(reader.text, i), !splitsToken(reader.text, i + /** @type {string} */ (fixed).length)] : [false, false];
    threadSlots.push({ kind: 'thread', t, from: rm.from, to: rm.to, raw: before.slice(rm.from, rm.to), head: before.slice(rm.from, a.to), tail: before.slice(a.to, rm.to), fixed, fixedFrom: a.point ? rm.from : a.textFrom, bound, point: a.point, plain: !a.point && before[a.from] === '=', block: -1 });
  }

  const slotAcross = (/** @type {number} */ x) => threadSlots.find((s) => s.from < x && x < s.to);
  /** @type {Block[]} */
  const blocks = [];
  for (const r of regions.map((r) => ({ from: slotAcross(r.from)?.from ?? r.from, to: slotAcross(r.to)?.to ?? r.to, ids: r.ids })).sort((x, y) => x.from - y.from)) {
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
    let ip = lineAboveEnd[s.t.id] ?? blockEnd(before, a.from, ranges);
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
  /** @param {number} from @param {number} to */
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
  /** @param {number} from @param {number} to @param {Slot} [next] */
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
 * @param {string} doc @param {import('./ccformat.mjs').Anchor} a @param {[number, number][]} ranges
 */
function indentOf(doc, a, ranges) {
  const ls = lineStartAt(doc, a.from);
  if (a.point) return /^[ \t]*$/.test(doc.slice(ls, a.from)) ? doc.slice(ls, a.from) : '';
  const bs = blockStart(doc, a.from, ranges);
  const first = doc.slice(bs, lineEndAt(doc, bs));
  const item = ITEM.exec(first);
  return item ? ' '.repeat(col(item[0])) : /^[ \t]*/.exec(first)?.[0] ?? '';
}

/** @typedef {{q: number, alt?: Outcome, replies?: string[], stray?: number}} Move how a part can match: it ends at q */
/** @typedef {Move & {from: number}} Step the move chosen for a part, which starts at from */

/**
 * Finds a way to read after as the parts in order, each comment block holding any text once one of its comments is resolved.
 * @param {string} before @param {Part[]} parts @param {Block[]} blocks @param {string} after
 * @returns {MatchResult}
 */
function matchAfter(before, parts, blocks, after) {
  /** @type {Miss[]} */
  const misses = [];
  const steps = findSteps(parts.length, after.length, moveFinder(parts, blocks, after, misses), misses);
  return steps ? describeMatch(parts, blocks, steps, after.length) : { ok: false, mismatch: diagnose(before, parts, after, misses) };
}

/**
 * Depth-first search for one step per part that together end at end. A state that failed once is not tried again.
 * @param {number} count @param {number} end @param {(j: number, p: number) => Move[]} movesFrom @param {Miss[]} misses
 * @returns {Step[] | null}
 */
function findSteps(count, end, movesFrom, misses) {
  /** @type {Step[]} */
  const steps = [];
  const failed = new Set();
  /** @param {number} j @param {number} p @returns {boolean} */
  const go = (j, p) => {
    if (j === count) {
      if (p !== end) misses.push({ j, q: p });
      return p === end;
    }
    const key = j * (end + 1) + p;
    if (failed.has(key)) return false;
    for (const m of movesFrom(j, p)) {
      if (go(j + 1, m.q)) {
        steps[j] = { ...m, from: p };
        return true;
      }
    }
    failed.add(key);
    return false;
  };
  return go(0, 0) ? steps : null;
}

/**
 * The moves of part j from offset p of after. A part with none is recorded in misses.
 * @param {Part[]} parts @param {Block[]} blocks @param {string} after @param {Miss[]} misses
 * @returns {(j: number, p: number) => Move[]}
 */
function moveFinder(parts, blocks, after, misses) {
  const N = after.length;
  const resolvedIds = new Set(parts.flatMap((e) => (e.kind === 'thread' && !after.includes(`{>>cc-${e.t.id} `) ? [e.t.id] : [])));
  const free = blocks.map((b) => b.ids.some((id) => resolvedIds.has(id)));
  const freeText = (/** @type {Part|undefined} */ e) => e?.kind === 'lit' && e.block >= 0 && free[e.block];
  const firstHitOnly = parts.map((e, k) => e.kind === 'thread' && resolvedIds.has(e.t.id) && !!e.fixed && e.block >= 0 && freeText(parts[k + 1]) && parts[k + 1].block === e.block && !HAS_DELIM.test(e.fixed) && !ENDS_IN_DELIM_START.test(e.fixed));
  const delims = [...after.matchAll(DELIM_AT())].map((m) => /** @type {number} */ (m.index));
  const nextDelim = (/** @type {number} */ p) => { const k = lowerBound(delims, p); return k < delims.length ? delims[k] : N; };
  /** @type {Map<string, number[]>} */
  const occ = new Map();
  const occIn = (/** @type {string} */ s, /** @type {number} */ lo, /** @type {number} */ hi) => {
    let o = occ.get(s);
    if (!o) occ.set(s, (o = occurrences(after, s)));
    return o.slice(lowerBound(o, lo), lowerBound(o, hi + 1));
  };

  /** Offsets in [lo, hi] where part j could start. @returns {number[]} */
  const candidateStarts = (/** @type {number} */ j, /** @type {number} */ lo, /** @type {number} */ hi) => {
    if (j === parts.length) return lo <= N && N <= hi ? [N] : [];
    const e = parts[j];
    if (e.kind === 'lit') {
      if (freeText(e)) return [lo];
      if (!e.text) return candidateStarts(j + 1, lo, hi);
      if (j === parts.length - 1) { const q = N - e.text.length; return lo <= q && q <= hi && after.endsWith(e.text) ? [q] : []; }
      return occIn(e.text, lo, hi);
    }
    if (e.kind === 'callouts') return merge(candidateStarts(j + 1, lo, hi), occIn('\n\n', lo, hi));
    if (!resolvedIds.has(e.t.id)) return occIn(e.head, lo, hi);
    if (e.fixed === null) return [lo];
    return e.fixed ? occIn(e.fixed, lo, hi).filter((q) => bounded(after, e, q)) : candidateStarts(j + 1, lo, hi);
  };

  /** Where free text at part j can end: where the next part can start, up to the next delimiter. @param {number} j @param {number} p */
  const freeEnds = (j, p) => {
    const hi = nextDelim(p);
    /** @type {number[]} */
    let qs = [];
    if (firstHitOnly[j + 1] && parts[j + 1].block === parts[j].block) {
      const e = /** @type {ThreadSlot} */ (parts[j + 1]), fixed = /** @type {string} */ (e.fixed);
      for (let q = after.indexOf(fixed, p); q >= 0 && q <= hi; q = after.indexOf(fixed, q + 1)) if (bounded(after, e, q)) { qs = [q]; break; }
    } else qs = candidateStarts(j + 1, p, hi);
    if (!qs.length) misses.push({ j: j + 1, lo: p, hi });
    return qs;
  };

  /** @param {number} j @param {number} p @returns {Move[]} */
  const moves = (j, p) => {
    const e = parts[j];
    if (freeText(e)) return freeEnds(j, p).map((q) => ({ q }));
    if (e.kind === 'lit') return after.startsWith(e.text, p) ? [{ q: p + e.text.length }] : [];
    if (e.kind === 'callouts') return calloutEnds(after, p).map((q) => ({ q }));
    if (!resolvedIds.has(e.t.id)) return keptMoves(after, e, p);
    if (e.fixed !== null) return fixedMoves(after, e, e.fixed, p);
    return freeEnds(j, p).filter((q) => !(e.point && /\n[ \t]*$/.test(after.slice(p, q)))).map((q) => ({ q, alt: 'resolved' }));
  };

  return (j, p) => {
    const found = moves(j, p);
    if (!found.length && !freeText(parts[j])) misses.push({ j, q: p });
    return found;
  };
}

/** Whether e's resolved text at q joins no word or number that it did not join in the checkpoint. @param {string} after @param {ThreadSlot} e @param {number} q */
const bounded = (after, e, q) => !(e.bound[0] && splitsToken(after, q)) && !(e.bound[1] && splitsToken(after, q + /** @type {string} */ (e.fixed).length));

/** Ends of the zero or more research callouts at p, after each line. @param {string} after @param {number} p */
function calloutEnds(after, p) {
  const out = [p];
  const step = (/** @type {RegExp} */ re, /** @type {number} */ q) => {
    re.lastIndex = q;
    const m = re.exec(after);
    return m && !HAS_DELIM.test(m[0]) ? re.lastIndex : -1;
  };
  for (let q = step(CALLOUT_HEAD, p); q >= 0; q = step(CALLOUT_HEAD, q)) {
    out.push(q);
    for (let l = step(CALLOUT_LINE, q); l >= 0; l = step(CALLOUT_LINE, q)) out.push((q = l));
  }
  return out;
}

/** Moves of a thread whose markup is still in the note: unchanged, or with replies added. @param {string} after @param {ThreadSlot} e @param {number} p @returns {Move[]} */
function keptMoves(after, e, p) {
  /** @type {Move[]} */
  const moves = [];
  if (after.startsWith(e.raw, p)) moves.push({ q: p + e.raw.length, alt: 'same' });
  if (!after.startsWith(e.head, p)) return moves;
  const re = new RegExp(`\\{>>cc-${e.t.id} reply: ((?:(?!<<\\})[^\\n])*)<<\\}`, 'y');
  re.lastIndex = p + e.head.length;
  const replies = [];
  let q = re.lastIndex;
  for (let m; (m = re.exec(after)); q = re.lastIndex) replies.push(m[1]);
  if (replies.length && after.startsWith(e.tail, q)) moves.push({ q: q + e.tail.length, alt: 'replied', replies });
  return moves;
}

/** Moves of a resolved question or research thread: its exact text, alone or with a "==" left over. @param {string} after @param {ThreadSlot} e @param {string} fixed e.fixed @param {number} p @returns {Move[]} */
function fixedMoves(after, e, fixed, p) {
  /** @type {Move[]} */
  const moves = [];
  if (after.startsWith(fixed, p) && bounded(after, e, p)) moves.push({ q: p + fixed.length, alt: 'resolved' });
  if (!e.plain) return moves;
  for (const [pre, post] of STRAYS) {
    if (after.startsWith(pre + fixed + post, p)) moves.push({ q: p + pre.length + fixed.length + post.length, alt: 'resolved', stray: pre ? p : p + fixed.length });
  }
  return moves;
}

/** @param {Part[]} parts @param {Block[]} blocks @param {Step[]} steps @param {number} end @returns {MatchResult} */
function describeMatch(parts, blocks, steps, end) {
  /** @type {Record<string, Outcome>} */
  const outcomes = {};
  const replies = [];
  const strays = [];
  parts.forEach((e, j) => {
    if (e.kind !== 'thread') return;
    const { alt, replies: bodies = [], stray } = steps[j];
    outcomes[e.t.id] = /** @type {Outcome} */ (alt);
    for (const body of bodies) replies.push({ id: e.t.id, body });
    if (stray !== undefined) strays.push({ id: e.t.id, at: stray });
  });
  const startOf = (/** @type {(e: Part) => boolean} */ f) => steps[parts.findIndex(f)]?.from ?? end;
  /** @type {[number, number][]} */
  const spans = blocks.map((b, i) => [startOf((e) => e.from >= b.from), startOf((e) => e.from >= b.to && !(e.kind === 'lit' && e.block === i))]);
  return { ok: true, outcomes, replies, spans, strays };
}

/**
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
      if (n.q === undefined && lo < Math.min(MIN_FOUND_PREFIX, x.text.length)) lo = 0;
      const a = at(lo) + lo;
      if (a > ao) { ao = a; bo = x.from + lo; }
    }
  }
  const at = lineCol(after)(ao);
  return {
    line: at.line,
    col: at.col,
    beforeLine: lineCol(before)(bo).line,
    expected: before.slice(bo, bo + EXCERPT),
    actual: after.slice(ao, ao + EXCERPT),
    context: after.slice(Math.max(0, ao - 30), ao),
  };
}

/** @param {string} doc @param {Parsed} parsed */
const userText = (doc, parsed) => blank(mask(doc).text, parsed.threads.map((t) => [t.anchor.from, t.anchor.to]));

/**
 * @param {string} doc @param {Parsed} parsed @param {string} user userText(doc, parsed)
 */
function malformedMarkup(doc, parsed, user) {
  const at = lineCol(doc);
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
 * @param {string} userBefore @param {string} userAfter userText of each side @param {Block[]} blocks
 * @param {{outcomes: Record<string, Outcome>, spans: [number, number][], strays: {id: string, at: number}[]}} match
 * @returns {Problem[]}
 */
function strayHighlights(userBefore, userAfter, blocks, { outcomes, spans, strays }) {
  const at = lineCol(userAfter);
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
 * @param {string[]} a @param {string[]} b @returns {[number, number][]}
 */
function myersLcsPairs(a, b) {
  let s = 0, n = a.length, m = b.length;
  while (s < n && s < m && a[s] === b[s]) s++;
  while (n > s && m > s && a[n - 1] === b[m - 1]) { n--; m--; }
  const N = n - s, M = m - s, off = N + M + 1;
  const v = new Int32Array(2 * off + 1);
  /** @type {Int32Array[]} */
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
 * @param {string[]} w @param {Uint8Array} kept @param {number} a @param {number} b @returns {[number, number]}
 */
function slide(w, kept, a, b) {
  let L = 0, R = 0;
  while (a - L > 0 && kept[a - L - 1] && w[a - L - 1] === w[b - L - 1]) L++;
  while (b + R < w.length && kept[b + R] && w[a + R] === w[b + R]) R++;
  return [L, R];
}

/**
 * Dice similarity of two notes' words with comment markup stripped: 2 * |longest common subsequence| / (|a| + |b|), in [0, 1].
 * Returns 0 early when a bag-of-words bound already shows it is under floor.
 * @param {string} a @param {string} b @param {number} [floor]
 */
export function similarity(a, b, floor = 0) {
  const wa = [...strip(a).text.matchAll(WORD())].map((m) => m[0]), wb = [...strip(b).text.matchAll(WORD())].map((m) => m[0]);
  if (!wa.length || !wb.length) return 0;
  const bag = new Map();
  for (const w of wa) bag.set(w, (bag.get(w) ?? 0) + 1);
  let shared = 0;
  for (const w of wb) { const n = bag.get(w); if (n) { bag.set(w, n - 1); shared++; } }
  if ((2 * shared) / (wa.length + wb.length) < floor) return 0;
  return (2 * myersLcsPairs(wa, wb).length) / (wa.length + wb.length);
}

/** @param {string} t @returns {Tok[]} */
const tokensOf = (t) => [...t.matchAll(TOKEN())].map((m) => ({ w: m[0], from: /** @type {number} */ (m.index), to: /** @type {number} */ (m.index) + m[0].length }));

/** @param {string} doc @returns {Tok[]} */
function readerTokens(doc) {
  const s = strip(doc);
  return tokensOf(s.text).map((t) => ({ w: t.w, from: s.rawOffsets[t.from], to: s.rawOffsets[t.to - 1] + 1 }));
}

/**
 * The user's edits since the last pass: a token diff of the stripped baseline and checkpoint, mapped to
 * raw checkpoint offsets. A token is a word or one character of punctuation or markup, so "**" or "[[" counts. A pure
 * insertion or deletion that could shift over equal tokens keeps only the tokens every such shift changes.
 * @param {string} base baseline text, LF @param {string} checkpointText checkpoint text, LF @returns {UserEdit[]}
 */
export function userEdits(base, checkpointText) {
  const s = strip(checkpointText), old = strip(base).text;
  const A = tokensOf(old), B = tokensOf(s.text);
  const a = A.map((x) => x.w), b = B.map((x) => x.w);
  const pairs = myersLcsPairs(a, b);
  const toB = new Int32Array(A.length + 1).fill(-1), keptA = new Uint8Array(A.length), keptB = new Uint8Array(B.length);
  for (const [i, j] of pairs) { toB[i] = j; keptA[i] = keptB[j] = 1; }
  toB[A.length] = B.length;
  const rawFrom = (/** @type {number} */ j) => (j < B.length ? s.rawOffsets[B[j].from] : checkpointText.length);
  const rawTo = (/** @type {number} */ j) => (j >= 0 ? s.rawOffsets[B[j].to - 1] + 1 : 0);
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
        out.push({ kind: 'insert', from, to, text: checkpointText.slice(from, to) });
      }
    }
    if (da < db) {
      const [L, R] = ia < ib ? [0, 0] : slide(a, keptA, da, db);
      const i = da + R, j = db - L;
      if (i < j) out.push({ kind: 'delete', from: rawTo(near(da - L - 1, -1)), to: rawFrom(near(db + R, 1)), text: old.slice(A[i].from, A[j - 1].to), left: a[i - 1] ?? null, right: a[j] ?? null });
    }
    pa = qa;
    pb = qb;
  }
  return out;
}

/**
 * @param {Tok[]} toks @param {string[]} run @param {string|null} left @param {string|null} right @returns {number[]} indexes into toks
 */
function findRun(toks, run, left, right) {
  const weak = run.join('').length < MIN_RUN_WITHOUT_NEIGHBOUR && (left !== null || right !== null);
  const out = [];
  for (let k = 0; k + run.length <= toks.length; k++) {
    if (!run.every((w, i) => toks[k + i].w === w)) continue;
    if (weak && !(left !== null && toks[k - 1]?.w === left) && !(right !== null && toks[k + run.length]?.w === right)) continue;
    out.push(k);
  }
  return out;
}

/**
 * @param {Extract<UserEdit, {kind: 'delete'}>} e @returns {{run: string[], text: string, left: string|null, right: string|null}[]}
 */
function deletedPieces(e) {
  const toks = tokensOf(e.text);
  /** @type {Tok[][]} */
  const groups = [[]];
  toks.forEach((t, k) => {
    if (k && e.text.slice(toks[k - 1].to, t.from).includes('\n') && groups[groups.length - 1].length) groups.push([]);
    groups[groups.length - 1].push(t);
    if (/^[.!?]$/.test(t.w)) groups.push([]);
  });
  const edge = (/** @type {Tok} */ t) => /^[.!?,;:]$/.test(t.w);
  const seq = [e.left, ...toks.map((t) => t.w), e.right];
  const out = [];
  let k = 0;
  for (const g of groups) {
    let i = 0, j = g.length;
    if (g.some((t) => !edge(t))) { while (edge(g[i])) i++; while (edge(g[j - 1])) j--; }
    if (i < j) out.push({ run: g.slice(i, j).map((t) => t.w), text: e.text.slice(g[i].from, g[j - 1].to), left: seq[k + i], right: seq[k + j + 1] });
    k += g.length;
  }
  return out;
}

/**
 * @param {string} before @param {string} after @param {{slots: Slot[], blocks: Block[]}} pattern
 * @param {Record<string, Outcome>} outcomes @param {[number, number][]} spans @param {UserEdit[]} edits
 * @returns {Problem[]}
 */
function lostEdits(before, after, { slots, blocks }, outcomes, spans, edits) {
  if (!edits.length) return [];
  const anchors = /** @type {ThreadSlot[]} */ (slots.filter((s) => s.kind === 'thread' && !s.point));
  const inHighlight = (/** @type {number} */ o) => anchors.some((s) => s.t.anchor.textFrom <= o && o < s.t.anchor.textTo);
  const ownDelete = (/** @type {UserEdit} */ e) => anchors.some((s) => s.t.anchor.textFrom <= e.from && e.to <= s.t.anchor.textTo);
  const tb = readerTokens(before), ta = readerTokens(after);
  const line = lineCol(after);
  /** @type {Problem[]} */
  const out = [];
  blocks.forEach((b, i) => {
    const thread = b.ids.find((id) => outcomes[id] === 'resolved');
    if (!thread) return;
    const [p, q] = spans[i];
    const inBlock = (/** @type {Tok} */ t) => b.from <= t.from && t.from < b.to;
    const was = tb.filter(inBlock), now = ta.filter((t) => p <= t.from && t.from < q);
    for (const e of edits) {
      if (e.kind === 'insert') {
        const mine = tb.flatMap((t, k) => (e.from <= t.from && t.from < e.to && inBlock(t) && !inHighlight(t.from) ? [k] : []));
        for (let x = 0; x < mine.length; ) {
          let y = x + 1;
          while (y < mine.length && mine[y] === mine[y - 1] + 1) y++;
          const first = mine[x], last = mine[y - 1];
          const side = (/** @type {number} */ k) => (k >= 0 && k < tb.length && inBlock(tb[k]) ? tb[k].w : null);
          if (!findRun(now, tb.slice(first, last + 1).map((t) => t.w), side(first - 1), side(last + 1)).length) {
            const text = before.slice(tb[first].from, tb[last].to);
            out.push({ code: 'USER_EDIT_LOST', thread, kind: e.kind, text, line: line(p).line, message: `the user added ${JSON.stringify(text)} to the block of cc-${thread} since your last pass, and your rewrite dropped or changed it` });
          }
          x = y;
        }
      } else if (e.from <= b.to && b.from <= e.to && !ownDelete(e)) {
        for (const piece of deletedPieces(e)) {
          const back = findRun(now, piece.run, piece.left, piece.right);
          if (back.length <= findRun(was, piece.run, piece.left, piece.right).length) continue;
          out.push({ code: 'USER_EDIT_LOST', thread, kind: e.kind, text: piece.text, line: line(now[back[0]].from).line, message: `the user deleted ${JSON.stringify(piece.text)} from the block of cc-${thread} since your last pass, and your rewrite put it back` });
        }
      }
    }
  });
  return out;
}

/** @param {string} text */
function blockCount(text) {
  const { ranges } = mask(text);
  let n = 0;
  for (let o = 0; o < text.length; ) {
    const le = lineEndAt(text, o);
    if (text.slice(o, le).trim()) { n++; o = blockEnd(text, o, ranges) + 1; } else o = le + 1;
  }
  return n;
}

/**
 * @param {string} before @param {string} after @param {Block[]} blocks @param {{outcomes: Record<string, Outcome>, spans: [number, number][]}} match
 * @returns {Problem[]}
 */
function addedBlocks(before, after, blocks, { outcomes, spans }) {
  const at = lineCol(after);
  /** @type {Problem[]} */
  const out = [];
  blocks.forEach((b, i) => {
    const id = b.ids.find((x) => outcomes[x] === 'resolved');
    if (!id) return;
    const [p, q] = spans[i];
    const was = blockCount(before.slice(b.from, b.to)), now = blockCount(after.slice(p, q));
    if (now <= was) return;
    const { line, col } = at(p), last = at(q).line;
    out.push({
      code: 'MISMATCH', line, col, beforeLine: lineCol(before)(b.from).line, expected: before.slice(b.from, b.from + EXCERPT), actual: after.slice(p, p + EXCERPT), context: after.slice(Math.max(0, p - 30), p),
      message: `lines ${line}-${last}: the block of cc-${id} now holds ${now} paragraphs, list items or headings where the checkpoint had ${was}. A rewrite keeps its block's shape, so either your rewrite added one or the user typed one next to the block`,
    });
  });
  return out;
}

/**
 * @param {string} before checkpoint text, LF @param {string} after edited text, LF
 * @param {UserEdit[]} [edits] userEdits(baseline, before), or none on a first pass
 * @returns {{threads: {id: string, kind: string, status: string, outcome: Outcome|null}[], problems: Problem[]}}
 */
export function guard(before, after, edits = []) {
  const parsed = parseUniqueThreads(before), parsedAfter = parseUniqueThreads(after);
  const userBefore = userText(before, parsed), userAfter = userText(after, parsedAfter);
  /** @type {Problem[]} */
  const problems = [];
  const c = conflictLine(after);
  if (c) problems.push({ code: 'CONFLICT', line: c, message: 'conflict markers in the note' });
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
    return { threads, problems };
  }
  const shape = addedBlocks(before, after, pattern.blocks, r);
  if (shape.length) return { threads, problems: problems.length ? problems : shape };
  for (const t of threads) {
    if (t.status === 'open' && t.outcome === 'same') problems.push({ code: 'UNADDRESSED', id: t.id, message: `cc-${t.id} (${t.kind}) is still open` });
    if (t.status === 'waiting' && t.outcome !== 'same') problems.push({ code: 'WAITING_TOUCHED', id: t.id, message: `cc-${t.id} waits on the user but was ${t.outcome}` });
  }
  problems.push(...strayHighlights(userBefore, userAfter, pattern.blocks, r), ...lostEdits(before, after, pattern, r.outcomes, r.spans, edits));
  for (const rep of r.replies) {
    if (encode(decode(rep.body)) !== rep.body) problems.push({ code: 'BADREPLY', id: rep.id, message: `cc-${rep.id} reply body is not encoded; use the encode command: ${JSON.stringify(rep.body.slice(0, EXCERPT))}` });
  }
  return { threads, problems };
}
