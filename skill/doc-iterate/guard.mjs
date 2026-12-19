// guard: the /doc-iterate finish check (DESIGN §3.1). The checkpoint text becomes literal segments plus one slot per
// thread; the edited note passes only if every literal survives verbatim and each slot holds an allowed outcome. Pure ESM.
import { ITEM, NOTE, blockEnd, blockStart, col, decode, encode, mask, parse, threadRemoveChanges } from './ccformat.mjs';

/** @typedef {import('./ccformat.mjs').Thread} Thread */
/** @typedef {'same'|'replied'|'resolved'} Outcome */
/**
 * @typedef {{kind: 'thread', t: Thread, from: number, to: number, raw: string, head: string, tail: string, fixed: string|null, fixedFrom: number, point: boolean}} ThreadSlot
 * fixed: the exact resolved text (question, research), or null when any marker-free text resolves it (comment)
 * @typedef {{kind: 'callouts', from: number, to: number, ids: string[]}} CalloutSlot
 * @typedef {ThreadSlot|CalloutSlot} Slot
 * @typedef {{id: string, insertAt: number, indent: string}} ResearchTarget
 * @typedef {{line: number, col: number, beforeLine: number, expected: string, actual: string, context: string}} Mismatch
 * @typedef {{ok: true, outcomes: Record<string, Outcome>, replies: {id: string, body: string}[], callouts: number} | {ok: false, mismatch: Mismatch}} MatchResult
 * @typedef {{code: 'MISMATCH'|'UNADDRESSED'|'WAITING_TOUCHED'|'BADREPLY'|'MALFORMED'|'CONFLICT', message: string, id?: string, line?: number} & Partial<Mismatch>} Problem
 */

const TOKEN = () => /(?=\{>>cc-|\{==|==\}|<<\})/g;
const HAS_TOKEN = /\{>>cc-|\{==|==\}|<<\}/;
const CALLOUT_HEAD = /\n\n[ \t]*> \[!info\] Research: [^\n]*/y;
const CALLOUT_LINE = /\n[ \t]*>(?: [^\n]*)?/y;
const CONFLICT = /^(?:<{7}|>{7})(?: |$)/m;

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

/** Sorted start offsets of every occurrence of s in doc (overlapping). @param {string} doc @param {string} s */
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

/**
 * Splits the checkpoint text into literals and slots (§3.1 finish step 2).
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
  let prevEnd = 0;
  for (const t of parsed.threads) {
    const a = t.anchor;
    const rm = threadRemoveChanges(before, t)[0];
    let from = rm.from;
    if (a.point && (before[rm.from] === '\n' || rm.from === lineStart(rm.from))) {
      const end = before[rm.from] === '\n' ? rm.from : rm.from - 1;
      if (end >= 0) {
        above[t.id] = end;
        if (t.kind === 'comment' && before.slice(lineStart(end), end).trim()) from = Math.max(prevEnd, blockStart(before, end, ranges));
      }
    }
    const fixed = t.kind === 'comment' ? null : a.point ? '' : /** @type {string} */ (a.text);
    threadSlots.push({ kind: 'thread', t, from, to: rm.to, raw: before.slice(from, rm.to), head: before.slice(from, a.to), tail: before.slice(a.to, rm.to), fixed, fixedFrom: a.point ? rm.from : a.textFrom, point: a.point });
    prevEnd = rm.to;
  }

  /** @type {ResearchTarget[]} */
  const research = [];
  /** @type {Map<number, CalloutSlot>} */
  const callouts = new Map();
  for (const s of threadSlots) {
    if (s.t.kind !== 'research') continue;
    const a = s.t.anchor;
    let ip = above[s.t.id] ?? blockEnd(before, a.from, ranges);
    const inside = threadSlots.find((r) => r.from < ip && ip < r.to);
    if (inside) ip = inside.to;
    research.push({ id: s.t.id, insertAt: ip, indent: indentOf(before, a, ranges) });
    const c = callouts.get(ip) ?? { kind: 'callouts', from: ip, to: ip, ids: [] };
    c.ids.push(s.t.id);
    callouts.set(ip, c);
  }

  /** @type {Slot[]} */
  const slots = [...threadSlots, ...callouts.values()].sort((x, y) => x.from - y.from || (x.kind === 'callouts' ? -1 : 1));
  const lits = [], litFrom = [];
  for (let i = 0, p = 0; i <= slots.length; i++) {
    const end = i < slots.length ? slots[i].from : before.length;
    lits.push(before.slice(p, end));
    litFrom.push(p);
    if (i < slots.length) p = slots[i].to;
  }

  return {
    slots,
    lits,
    research,
    /** @param {string} after edited text, LF @returns {MatchResult} */
    matchAfter: (after) => matchAfter(before, slots, lits, litFrom, after),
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
 * Candidate slot texts at p, in preference order: explicit ends, or a free range of ends.
 * @param {Slot} s @param {string} after @param {number} p @param {number[]} tokens
 * @returns {{alt: Outcome|'callouts', q?: number, lo?: number, hi?: number, point?: boolean, replies?: string[]}[]}
 */
function candidates(s, after, p, tokens) {
  if (s.kind === 'callouts') {
    const out = [{ alt: /** @type {const} */ ('callouts'), q: p }];
    const step = (/** @type {RegExp} */ re, /** @type {number} */ q) => {
      re.lastIndex = q;
      const m = re.exec(after);
      return m && !HAS_TOKEN.test(m[0]) ? re.lastIndex : -1;
    };
    for (let q = step(CALLOUT_HEAD, p); q >= 0; q = step(CALLOUT_HEAD, q)) {
      out.push({ alt: 'callouts', q });
      for (let l = step(CALLOUT_LINE, q); l >= 0; l = step(CALLOUT_LINE, q)) out.push({ alt: 'callouts', q: (q = l) });
    }
    return out;
  }
  const out = [];
  if (after.startsWith(s.raw, p)) out.push({ alt: /** @type {Outcome} */ ('same'), q: p + s.raw.length });
  if (after.startsWith(s.head, p)) {
    const re = new RegExp(`\\{>>cc-${s.t.id} reply: ((?:(?!<<\\})[^\\n])*)<<\\}`, 'y');
    re.lastIndex = p + s.head.length;
    const replies = [];
    let q = re.lastIndex;
    for (let m; (m = re.exec(after)); q = re.lastIndex) replies.push(m[1]);
    if (replies.length && after.startsWith(s.tail, q)) out.push({ alt: 'replied', q: q + s.tail.length, replies });
  }
  if (s.fixed !== null) {
    if (after.startsWith(s.fixed, p)) out.push({ alt: 'resolved', q: p + s.fixed.length });
  } else {
    const k = lowerBound(tokens, p);
    out.push({ alt: 'resolved', lo: p, hi: k < tokens.length ? tokens[k] : after.length, point: s.point });
  }
  return out;
}

/**
 * Walks literals and slots in order; a slot takes the shortest allowed text that the next literal follows (§3.1 step 3).
 * Failed (slot, position) states are memoized, so a mismatch costs at most one visit per state.
 * @param {string} before @param {Slot[]} slots @param {string[]} lits @param {number[]} litFrom @param {string} after
 * @returns {MatchResult}
 */
function matchAfter(before, slots, lits, litFrom, after) {
  const n = slots.length;
  const tokens = [...after.matchAll(TOKEN())].map((m) => /** @type {number} */ (m.index));
  /** @type {Map<number, number[]>} */
  const occ = new Map();
  const occOf = (/** @type {number} */ k) => {
    let o = occ.get(k);
    if (!o) occ.set(k, (o = occurrences(after, lits[k])));
    return o;
  };
  const litOk = (/** @type {number} */ k, /** @type {number} */ q) => after.startsWith(lits[k], q) && (k < n || q + lits[k].length === after.length);
  /** @type {{depth: number, lit?: number, slot?: number, p?: number, cands?: ReturnType<typeof candidates>}} */
  let fail = { depth: -1 };
  const note = (/** @type {typeof fail} */ f) => { if (f.depth > fail.depth) fail = f; };
  const dead = new Set();
  /** @type {{alt: string, replies?: string[]}[]} */
  const choice = [];

  /** @param {number} i slot index @param {number} p @returns {boolean} */
  const go = (i, p) => {
    if (i === n) return true;
    const key = i * (after.length + 1) + p;
    if (dead.has(key)) return false;
    const s = slots[i], k = i + 1, L = lits[k];
    const cands = candidates(s, after, p, tokens);
    let litHit = false;
    for (const c of cands) {
      /** @type {Iterable<number>} */
      let ends;
      if (c.q !== undefined) ends = [c.q];
      else {
        const lo = /** @type {number} */ (c.lo), hi = /** @type {number} */ (c.hi);
        if (k === n) { const q = after.length - L.length; ends = q >= lo && q <= hi ? [q] : []; }
        else if (L === '') ends = (function* () { for (let q = lo; q <= hi; q++) yield q; })();
        else { const o = occOf(k); ends = o.slice(lowerBound(o, lo), lowerBound(o, hi + 1)); }
      }
      for (const q of ends) {
        if (!litOk(k, q)) continue;
        if (c.point && endsInNewline(after, p, q)) continue;
        litHit = true;
        if (go(k, q + L.length)) {
          choice[i] = { alt: c.alt, replies: c.replies };
          return true;
        }
      }
    }
    note(litHit ? { depth: -1 } : cands.length ? { depth: 2 * k, lit: k, p, cands } : { depth: 2 * i + 1, slot: i, p });
    dead.add(key);
    return false;
  };

  if (n === 0 ? litOk(0, 0) : after.startsWith(lits[0]) && go(0, lits[0].length)) {
    /** @type {Record<string, Outcome>} */
    const outcomes = {};
    const replies = [];
    let callouts = 0;
    slots.forEach((s, i) => {
      const c = choice[i];
      if (s.kind === 'callouts') { if (c) callouts += 1; return; }
      outcomes[s.t.id] = /** @type {Outcome} */ (c.alt);
      for (const body of c.replies ?? []) replies.push({ id: s.t.id, body });
    });
    return { ok: true, outcomes, replies, callouts };
  }
  if (fail.depth < 0) fail = { depth: 0, lit: 0, p: 0, cands: [{ alt: 'same', q: 0 }] };
  return { ok: false, mismatch: diagnose(before, slots, lits, litFrom, after, fail) };
}

/**
 * The first literal (or slot) that is not where expected, with its line and about 60 chars of each side.
 * @param {string} before @param {Slot[]} slots @param {string[]} lits @param {number[]} litFrom @param {string} after
 * @param {{lit?: number, slot?: number, p?: number, cands?: ReturnType<typeof candidates>}} fail
 * @returns {Mismatch}
 */
function diagnose(before, slots, lits, litFrom, after, fail) {
  let ao = 0, bo = 0;
  if (fail.lit !== undefined) {
    const L = lits[fail.lit], cands = fail.cands ?? [];
    const at = (/** @type {number} */ m) => {
      const pre = L.slice(0, m);
      for (const c of cands) {
        if (c.q !== undefined) { if (after.startsWith(pre, c.q)) return c.q; continue; }
        const x = after.indexOf(pre, c.lo);
        if (x >= 0 && x <= /** @type {number} */ (c.hi)) return x;
      }
      return -1;
    };
    let lo = 0, hi = L.length;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (at(mid) >= 0) lo = mid; else hi = mid - 1; }
    const q = Math.max(at(lo), 0);
    ao = q + lo;
    bo = litFrom[fail.lit] + lo;
  } else {
    const s = /** @type {ThreadSlot} */ (slots[/** @type {number} */ (fail.slot)]), p = /** @type {number} */ (fail.p);
    const cpl = (/** @type {string} */ x) => { let i = 0; while (i < x.length && x[i] === after[p + i]) i++; return i; };
    const same = cpl(s.raw), fixed = s.fixed === null ? -1 : cpl(s.fixed);
    ao = p + Math.max(same, fixed);
    bo = fixed > same ? s.fixedFrom + fixed : s.from + same;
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
