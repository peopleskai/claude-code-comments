#!/usr/bin/env node
// doc-iterate: the git helper behind the /doc-iterate skill (DESIGN §3.1). Node, no deps, JSON on stdout.
// usage: find [dir] | start <note> [--refresh] | finish <note> [--summary <file>] [--abandon] | encode <text> | encode --file <file>
// <note> is a path, or a note name resolved like an Obsidian link ("Draft", "Projects/Draft").
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { anchorRaw, encode, removeString, strip } from './ccformat.mjs';
import { buildPattern, conflictLine, guard, parseNote, similarity, userEdits } from './guard.mjs';

class Refusal extends Error {}

const LOCKED = /Unable to create '[^']*\.lock'|\.lock': File exists/;
const ZERO = '0'.repeat(40);
/** Obsidian's trash folder: notes there are deleted. */
const TRASH = /^\.trash\//;
/** Least word similarity (similarity()) at which a past pass on another path, or before a deletion, counts as this note's. */
const SAME_NOTE = 0.5;
/** Past this many characters the JSON goes to a file and stdout only names it, since a longer tool result gets cut. */
const MAX_STDOUT = 20000;
const sleep = (/** @type {number} */ ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const lf = (/** @type {string} */ s) => s.replace(/\r\n/g, '\n');
const baseEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE'].includes(k.toUpperCase())));

/** @param {string} cwd */
function gitAt(cwd) {
  /** @param {string[]} args @param {{input?: string, env?: Record<string, string>, ok?: number[]}} [o] */
  return (args, { input, env, ok = [0] } = {}) => {
    for (let attempt = 0; ; attempt++) {
      const r = spawnSync('git', ['-C', cwd, '-c', 'core.quotepath=off', '-c', 'core.safecrlf=false', ...args], {
        input, encoding: 'utf8', maxBuffer: 1 << 28, windowsHide: true, env: { ...baseEnv, GIT_LITERAL_PATHSPECS: '1', ...env },
      });
      if (r.error) throw new Refusal(`git did not run: ${r.error.message}`);
      if (r.status !== 0 && LOCKED.test(r.stderr) && attempt < 5) { sleep(2000); continue; }
      if (ok.includes(/** @type {number} */ (r.status))) return r;
      throw new Refusal(`git ${args[0]} failed (exit ${r.status}): ${r.stderr.trim().split('\n').pop()}`);
    }
  };
}

/** @typedef {{note: string, vault: string, P: string, git: ReturnType<typeof gitAt>, gitDir: string, dir: string, key: string}} Ctx */

/** The repositories to look in when no path is given: the cwd's, then the vault that holds this skill's own folder. */
function vaults() {
  /** @type {string[]} */
  const out = [];
  for (const dir of [process.cwd(), path.dirname(fs.realpathSync.native(fileURLToPath(import.meta.url)))]) {
    const top = gitAt(dir)(['rev-parse', '--show-toplevel'], { ok: [0, 128] });
    if (top.status !== 0) continue;
    const vault = fs.realpathSync.native(top.stdout.trim());
    if (!out.includes(vault)) out.push(vault);
  }
  return out;
}

/**
 * A note named the way an Obsidian link names it ("Draft", "draft.md", "Projects/Draft"): the one .md file outside .trash
 * whose path, case ignored, is the name or ends in "/" + name. The first vault of vaults() with a match decides.
 * @param {string} name @returns {string} absolute path
 */
function resolveName(name) {
  const want = name.replace(/\\/g, '/').replace(/\.md$/i, '').toLowerCase();
  const all = vaults();
  for (const vault of all) {
    const files = gitAt(vault)(['ls-files', '-z', '--cached', '--others', '--exclude-standard']).stdout.split('\0');
    const hits = [...new Set(files)].filter((f) => {
      const stem = f.slice(0, -3).toLowerCase();
      return /\.md$/i.test(f) && !TRASH.test(f) && (stem === want || stem.endsWith(`/${want}`)) && fs.existsSync(path.join(vault, f));
    });
    if (hits.length === 1) return path.join(vault, hits[0]);
    if (hits.length > 1) throw new Refusal(`more than one note in ${vault} is named "${name}": ${hits.join(', ')}. Pass the note's path`);
  }
  throw new Refusal(`no note named "${name}" in ${all.join(' or ') || 'a git repository (neither the current folder nor the skill folder is in one)'}`);
}

/**
 * P as the index holds it. On a case-insensitive vault (core.ignorecase) a case-only rename leaves the index with the old
 * case, and committing the new case would add a second path beside it.
 * @param {ReturnType<typeof gitAt>} git @param {string} P
 */
function indexPath(git, P) {
  if (git(['config', '--bool', 'core.ignorecase'], { ok: [0, 1] }).stdout.trim() !== 'true') return P;
  const held = git(['ls-files', '-z', '--', `:(icase,literal)${P}`], { env: { GIT_LITERAL_PATHSPECS: '0' } }).stdout.split('\0').filter((f) => f.toLowerCase() === P.toLowerCase());
  return held.length && !held.includes(P) ? held[0] : P;
}

/** @param {string} note a path, or a note name @returns {Ctx} */
function locate(note) {
  const given = path.resolve(note);
  const abs = fs.existsSync(given) ? given : resolveName(note);
  if (!fs.statSync(abs).isFile()) throw new Refusal(`not a file: ${abs}`);
  const real = fs.realpathSync.native(abs);
  const top = gitAt(path.dirname(real))(['rev-parse', '--show-toplevel'], { ok: [0, 128] });
  if (top.status !== 0) throw new Refusal(`the note is not in a git repository: ${real}`);
  const vault = fs.realpathSync.native(top.stdout.trim());
  const rel = path.relative(vault, real).split(path.sep).join('/');
  if (rel.startsWith('../') || path.isAbsolute(rel)) throw new Refusal(`the note is outside ${vault}`);
  const git = gitAt(vault);
  const P = indexPath(git, rel);
  const gitDir = git(['rev-parse', '--absolute-git-dir']).stdout.trim();
  return { note: real, vault, P, git, gitDir, dir: path.join(gitDir, 'doc-iterate'), key: createHash('sha1').update(P).digest('hex') };
}

/** @param {Ctx} ctx */
const readNote = (ctx) => lf(fs.readFileSync(ctx.note, 'utf8'));

/** @param {Ctx} ctx @param {{content: boolean}} o */
function preflight(ctx, { content }) {
  const { git, gitDir, P } = ctx;
  if (git(['rev-parse', '--verify', '-q', 'HEAD'], { ok: [0, 1, 128] }).status !== 0) throw new Refusal('HEAD is unborn: the vault needs a first commit');
  for (const f of ['MERGE_HEAD', 'REVERT_HEAD', 'CHERRY_PICK_HEAD', 'rebase-merge', 'rebase-apply']) {
    if (fs.existsSync(path.join(gitDir, f))) throw new Refusal(`the vault is in the middle of a git operation (${f}); finish or abort it first`);
  }
  if (git(['ls-files', '-u']).stdout.trim()) throw new Refusal('the vault index has unmerged paths');
  const conflict = content ? conflictLine(readNote(ctx)) : 0;
  if (conflict) throw new Refusal(`the note has conflict markers (line ${conflict})`);
  if (git(['check-ignore', '-q', '--', P], { ok: [0, 1], env: { GIT_LITERAL_PATHSPECS: '0' } }).status === 0) throw new Refusal('the note is gitignored');
}

/** @param {Ctx} ctx @param {string} rev */
function treeEntry(ctx, rev) {
  const m = /^(\d{6}) blob ([0-9a-f]{40})\t([^\0]*)\0/.exec(ctx.git(['ls-tree', '-z', rev, '--', ctx.P]).stdout);
  return m && m[3] === ctx.P ? { mode: m[1], blob: m[2] } : null;
}

/** @param {Ctx} ctx @param {string} blob */
const catBlob = (ctx, blob) => lf(ctx.git(['cat-file', '-p', blob]).stdout);

/** @param {Ctx} ctx */
const hashNote = (ctx) => ctx.git(['hash-object', '-w', '--', ctx.P]).stdout.trim();

/** Trailers from the last paragraph of a commit message. @param {string} body */
function trailers(body) {
  /** @type {Record<string, string>} */
  const t = {};
  for (const line of body.trim().split(/\n[ \t]*\n/).pop()?.split('\n') ?? []) {
    const m = /^([A-Za-z-]+): (.*)$/.exec(line.trim());
    if (m) t[m[1]] = m[2];
  }
  return t;
}

/** Text of each blob, in one git call. Missing blobs are left out. @param {Ctx} ctx @param {string[]} blobs */
function catBlobs(ctx, blobs) {
  /** @type {Map<string, string>} */
  const out = new Map();
  if (!blobs.length) return out;
  const r = spawnSync('git', ['-C', ctx.vault, 'cat-file', '--batch'], { input: `${blobs.join('\n')}\n`, maxBuffer: 1 << 30, windowsHide: true, env: baseEnv });
  if (r.error || r.status !== 0) throw new Refusal(`git cat-file --batch failed: ${r.error?.message ?? r.stderr.toString().trim()}`);
  const buf = r.stdout;
  for (let o = 0, k = 0; k < blobs.length && o < buf.length; k++) {
    const nl = buf.indexOf(10, o);
    const [, type, size] = buf.toString('utf8', o, nl).split(' ');
    if (type !== 'blob') { o = nl + 1; continue; }
    out.set(blobs[k], lf(buf.toString('utf8', nl + 1, nl + 1 + Number(size))));
    o = nl + 1 + Number(size) + 1;
  }
  return out;
}

/**
 * The blob Claude last wrote for this note: the newest Doc-Iterate record whose Path is one of the note's paths and whose
 * Blob is one of its blobs (or the snapshot). The lineage stops at a deletion, and git finds no rename for a small note
 * that also changed or for a rename not committed yet. So when no record is linked, the newest record on any path whose
 * text is similar enough to the snapshot (SAME_NOTE) is the baseline, marked by: 'content'.
 * @param {Ctx} ctx @param {string} cpb @param {string} cp the snapshot's text
 * @returns {{commit: string, blob: string, path: string, by: 'history'|'content'} | null}
 */
function findBaseline(ctx, cpb, cp) {
  const { git, P } = ctx;
  const paths = new Set([P]), blobs = new Set();
  const raw = git(['log', '--follow', '-M', '--raw', '--no-abbrev', '-z', '--format=%x1e%H', '--', P]).stdout;
  lineage: for (const chunk of raw.split('\x1e').slice(1)) {
    const f = chunk.split('\0');
    for (let i = 1; i < f.length; ) {
      const m = /^\n?:\d{6} \d{6} ([0-9a-f]{40}) ([0-9a-f]{40}) ([A-Z])\d*$/.exec(f[i]);
      if (!m) { i++; continue; }
      const [, oldBlob, newBlob, status] = m;
      const two = status === 'R' || status === 'C';
      const from = f[i + 1], to = two ? f[i + 2] : from;
      i += two ? 3 : 2;
      if (status === 'D') break lineage;
      paths.add(to).add(from);
      for (const b of [oldBlob, newBlob]) if (b !== ZERO) blobs.add(b);
    }
  }
  const log = git(['log', '-E', '--grep=^Doc-Iterate-Blob: [0-9a-f]{40}$', '--format=%H%x1f%B%x1e', 'HEAD']).stdout;
  /** @type {{commit: string, blob: string, path: string}[]} newest first */
  const records = [];
  for (const rec of log.split('\x1e')) {
    const [commit, body] = rec.replace(/^\s+/, '').split('\x1f');
    if (!body) continue;
    const t = trailers(body);
    const blob = t['Doc-Iterate-Blob'], p = t['Doc-Iterate-Path'];
    if (blob && p) records.push({ commit, blob, path: p });
  }
  const linked = records.find((r) => paths.has(r.path) && (blobs.has(r.blob) || r.blob === cpb));
  if (linked) return { ...linked, by: 'history' };
  // A record whose path still names another note is that note's pass, even when the two notes began as copies.
  const free = (/** @type {string} */ p) => { const f = path.join(ctx.vault, p); return !fs.existsSync(f) || fs.realpathSync.native(f) === ctx.note; };
  const candidates = records.filter((r) => free(r.path));
  const texts = catBlobs(ctx, [...new Set(candidates.map((r) => r.blob))]);
  const alike = candidates.find((r) => texts.has(r.blob) && similarity(/** @type {string} */ (texts.get(r.blob)), cp, SAME_NOTE) >= SAME_NOTE);
  return alike ? { ...alike, by: 'content' } : null;
}

/**
 * Commits exactly `blob` at P on top of HEAD with a compare-and-swap, touching nothing else.
 * @param {Ctx} ctx @param {string} blob @param {string} message @param {string[]} warnings
 */
function commitBlob(ctx, blob, message, warnings) {
  const { git, P } = ctx;
  fs.mkdirSync(ctx.dir, { recursive: true });
  const index = path.join(ctx.dir, `index.${process.pid}.tmp`);
  let race = process.env.DOC_ITERATE_TEST_RACE === '1';
  for (let attempt = 1; ; attempt++) {
    const old = git(['rev-parse', '--verify', 'HEAD']).stdout.trim();
    const mode = treeEntry(ctx, old)?.mode ?? '100644';
    const env = { GIT_INDEX_FILE: index };
    let tree;
    try {
      git(['read-tree', old], { env });
      git(['update-index', '--add', '--cacheinfo', mode, blob, P], { env });
      tree = git(['write-tree'], { env }).stdout.trim();
    } finally {
      fs.rmSync(index, { force: true });
    }
    const next = git(['commit-tree', tree, '-p', old], { input: message }).stdout.trim();
    if (race) {
      race = false;
      git(['commit', '-q', '--allow-empty', '-m', 'vault backup: DOC_ITERATE_TEST_RACE']);
    }
    const r = git(['update-ref', '-m', 'doc-iterate', 'HEAD', next, old], { ok: [0, 1, 128] });
    if (r.status === 0) {
      if (git(['reset', '-q', '--', P], { ok: [0, 1, 128] }).status > 1) warnings.push(`could not align the index for ${P}; run "git reset -q -- ${P}"`);
      return next;
    }
    if (!/but expected/.test(r.stderr) || attempt === 5) throw new Refusal(`could not move HEAD: ${r.stderr.trim().split('\n').pop()}`);
    sleep(2000);
  }
}

/** @param {Ctx} ctx */
const sessionPath = (ctx) => path.join(ctx.dir, `${ctx.key}.json`);
/** Where a command's JSON goes when it is too long for stdout. @param {Ctx} ctx */
const outPath = (ctx) => path.join(ctx.dir, `${ctx.key}.out.json`);
/** @param {Ctx} ctx */
function readSession(ctx) {
  try { return JSON.parse(fs.readFileSync(sessionPath(ctx), 'utf8')); } catch { return null; }
}
/** @param {Ctx} ctx @param {object} s */
function writeSession(ctx, s) {
  fs.mkdirSync(ctx.dir, { recursive: true });
  const tmp = `${sessionPath(ctx)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  fs.renameSync(tmp, sessionPath(ctx));
}
/** @param {Ctx} ctx */
function dropSession(ctx) {
  const had = fs.existsSync(sessionPath(ctx));
  fs.rmSync(sessionPath(ctx), { force: true });
  fs.rmSync(path.join(ctx.dir, `${ctx.key}.diff`), { force: true });
  fs.rmSync(outPath(ctx), { force: true });
  return had;
}

/** Word diff of the marker-stripped baseline and snapshot. @param {Ctx} ctx @param {string} base @param {string} now @param {string|null} header a first line, or none */
function userDiff(ctx, base, now, header) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'di-'));
  let out;
  try {
    const a = path.join(tmp, 'last-pass.md'), b = path.join(tmp, 'now.md');
    fs.writeFileSync(a, strip(base).text);
    fs.writeFileSync(b, strip(now).text);
    out = lf(ctx.git(['diff', '--no-index', '--word-diff=plain', '--diff-algorithm=histogram', '-U2', a, b], { ok: [0, 1] }).stdout);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
  const hunk = out.search(/^@@/m);
  let text = hunk < 0 ? '' : out.slice(hunk);
  if (header) text = `${header}\n${text}`;
  fs.mkdirSync(ctx.dir, { recursive: true });
  const diffFile = path.join(ctx.dir, `${ctx.key}.diff`);
  fs.writeFileSync(diffFile, text);
  const lines = text.split('\n');
  const display = lines.length > 300 ? `${lines.slice(0, 300).join('\n')}\n[truncated at 300 lines; the full diff is in diffFile]` : text;
  return { display, diffFile };
}

/** Shortest unique text ending at `at`, kept after `floor` when that is enough. @param {string} doc @param {number} at @param {number} floor */
function contextBefore(doc, at, floor) {
  const unique = (/** @type {string} */ s) => { const i = doc.indexOf(s); return i >= 0 && doc.indexOf(s, i + 1) < 0; };
  for (const lo of floor < at ? [floor, 0] : [0]) {
    for (let k = Math.min(at - lo, 24); k > 0; k = k === at - lo ? 0 : Math.min(at - lo, k * 2)) {
      if (unique(doc.slice(at - k, at))) return doc.slice(at - k, at);
    }
  }
  return doc.slice(0, at);
}

/** @param {string} note @param {boolean} refresh */
function start(note, refresh) {
  const ctx = locate(note);
  preflight(ctx, { content: true });
  /** @type {string[]} */
  const warnings = [];
  const session = readSession(ctx);
  if (refresh && !session) throw new Refusal('--refresh needs an earlier start for this note');
  if (!refresh && session) warnings.push('an earlier run did not finish; its partial edits now count as yours');
  const cpb = hashNote(ctx);
  const cp = catBlob(ctx, cpb);
  const parsed = parseNote(cp);
  const open = parsed.threads.filter((t) => t.status === 'open');
  if (!open.length) {
    const bad = parsed.malformed.length;
    return { code: 1, out: { ok: false, vault: ctx.vault, path: ctx.P, message: bad ? `no open comments, but ${bad} malformed (see malformed)` : 'no open comments', waiting: parsed.threads.length, malformed: parsed.malformed } };
  }

  const baseline = findBaseline(ctx, cpb, cp);
  const head = treeEntry(ctx, 'HEAD');
  const checkpoint = head?.blob === cpb ? ctx.git(['rev-parse', 'HEAD']).stdout.trim() : commitBlob(ctx, cpb, `doc-iterate: checkpoint ${path.posix.basename(ctx.P)}\n`, warnings);
  const base = baseline ? catBlob(ctx, baseline.blob) : '';
  const header = !baseline ? null : baseline.by === 'content' ? `Baseline found by content: ${baseline.path}` : baseline.path !== ctx.P ? `Renamed from ${baseline.path}` : null;
  const diff = baseline ? userDiff(ctx, base, cp, header) : null;

  const pattern = buildPattern(cp, parsed);
  const threads = parsed.threads.map((t) => {
    const remove = removeString(cp, t);
    /** @type {Record<string, unknown>} */
    const out = { id: t.id, kind: t.kind, status: t.status, line: t.anchor.line, point: t.anchor.point, text: t.anchor.text ?? '', notes: t.anchor.notes.map((n) => ({ kind: n.kind, body: n.body })), raw: anchorRaw(cp, t), remove };
    const block = t.kind === 'comment' && pattern.blocks.find((b) => b.ids.includes(t.id));
    if (block) out.block = cp.slice(block.from, block.to);
    const r = pattern.research.find((x) => x.id === t.id);
    if (r) {
      const floor = Math.max(0, ...pattern.slots.filter((s) => s.kind === 'thread' && s.to <= r.insertAt).map((s) => s.to));
      out.insertAt = contextBefore(cp, r.insertAt, floor);
      out.indent = r.indent;
    }
    return out;
  });
  writeSession(ctx, { P: ctx.P, CPB: cpb, checkpoint, baseline, ids: Object.fromEntries(parsed.threads.map((t) => [t.id, t.status])), userEdits: baseline ? userEdits(base, cp) : [], started: new Date().toISOString() });
  return {
    code: 0,
    out: { ok: true, vault: ctx.vault, path: ctx.P, checkpoint, blob: cpb, baseline, userDiff: diff ? diff.display : null, diffFile: diff ? diff.diffFile : null, threads, malformed: parsed.malformed, warnings },
    spill: outPath(ctx),
  };
}

/** @param {string} note @param {{summary?: string, abandon: boolean}} o */
function finish(note, { summary, abandon }) {
  const ctx = locate(note);
  if (abandon) return { code: 0, out: { ok: true, abandoned: true, hadSession: dropSession(ctx), path: ctx.P }, spill: outPath(ctx) };
  preflight(ctx, { content: false });
  const session = readSession(ctx);
  if (!session || session.P !== ctx.P) throw new Refusal('no session for this note: run start first');
  /** @type {string[]} */
  const warnings = [];
  const after = readNote(ctx);
  const g = guard(catBlob(ctx, session.CPB), after, session.userEdits);
  const threads = g.threads.map((t) => ({ id: t.id, outcome: t.outcome }));
  if (g.problems.length) return { code: 3, out: { ok: false, path: ctx.P, threads, problems: g.problems, warnings }, spill: outPath(ctx) };
  const blob = hashNote(ctx);
  if (catBlob(ctx, blob) !== after) {
    return { code: 3, out: { ok: false, path: ctx.P, threads, problems: [{ code: 'MISMATCH', message: 'the note changed while finish ran; Read it again and rerun finish' }], warnings } };
  }
  const count = (/** @type {string} */ o) => threads.filter((t) => t.outcome === o).length;
  const text = summary ? lf(fs.readFileSync(path.resolve(summary), 'utf8')).trim() : '';
  const message = [
    `doc-iterate: ${path.posix.basename(ctx.P)}: ${count('resolved')} resolved, ${count('replied')} replied`,
    ...(text ? [text] : []),
    `Doc-Iterate-Path: ${ctx.P}\nDoc-Iterate-Blob: ${blob}\nDoc-Iterate-Checkpoint: ${session.CPB}`,
  ].join('\n\n') + '\n';
  const commit = commitBlob(ctx, blob, message, warnings);
  dropSession(ctx);
  return { code: 0, out: { ok: true, path: ctx.P, checkpoint: session.checkpoint, commit, blob, threads, warnings, problems: [] }, spill: outPath(ctx) };
}

/**
 * Notes in a vault with open comments, or with malformed ones, newest first. Notes in .trash are deleted, so they are skipped.
 * @param {string} vault
 */
function notesIn(vault) {
  const r = gitAt(vault)(['grep', '-lz', '-F', '--untracked', '-e', '{>>cc-'], { ok: [0, 1] });
  const notes = [];
  for (const rel of r.stdout.split('\0').filter((f) => /\.md$/i.test(f) && !TRASH.test(f))) {
    const abs = path.join(vault, rel);
    const { threads, malformed } = parseNote(lf(fs.readFileSync(abs, 'utf8')));
    const open = threads.filter((t) => t.status === 'open').length;
    if (open || malformed.length) notes.push({ path: abs, open, waiting: threads.length - open, malformed, mtime: fs.statSync(abs).mtimeMs });
  }
  notes.sort((a, b) => b.mtime - a.mtime);
  return notes.map(({ mtime, ...n }) => n);
}

/**
 * find [dir]: the notes with comments in dir's repository. With no dir, in the cwd's repository, or else in the vault that
 * holds this skill's folder (Claude Code may run from a project outside the vault).
 * @param {string} [dir]
 */
function find(dir) {
  let all = vaults();
  if (dir) {
    const top = gitAt(path.resolve(dir))(['rev-parse', '--show-toplevel'], { ok: [0, 128] });
    if (top.status !== 0) throw new Refusal(`not in a git repository: ${path.resolve(dir)}`);
    all = [fs.realpathSync.native(top.stdout.trim())];
  }
  if (!all.length) throw new Refusal(`not in a git repository, and neither is the skill folder: ${process.cwd()}`);
  /** @type {{vault: string, notes: ReturnType<typeof notesIn>}[]} */
  const tried = [];
  for (const vault of all) {
    tried.push({ vault, notes: notesIn(vault) });
    if (tried[tried.length - 1].notes.length) break;
  }
  const found = tried.find((x) => x.notes.length) ?? tried[0];
  const gitDir = gitAt(found.vault)(['rev-parse', '--absolute-git-dir']).stdout.trim();
  return { code: 0, out: found, spill: path.join(gitDir, 'doc-iterate', 'find.out.json') };
}

function main() {
  const [cmd, ...args] = process.argv.slice(2);
  const flag = (/** @type {string} */ f) => { const i = args.indexOf(f); return i < 0 ? false : (args.splice(i, 1), true); };
  const option = (/** @type {string} */ f) => { const i = args.indexOf(f); return i < 0 ? undefined : args.splice(i, 2)[1]; };
  if (cmd === 'encode') {
    const file = option('--file');
    process.stdout.write(`${encode(file ? lf(fs.readFileSync(path.resolve(file), 'utf8')).replace(/\n$/, '') : args.join(' '))}\n`);
    return 0;
  }
  /** @type {{code: number, out: Record<string, unknown>, spill?: string}} */
  let r;
  try {
    if (cmd === 'find') r = find(args[0]);
    else if (cmd === 'start' && args.length) { const refresh = flag('--refresh'); r = start(args[0], refresh); }
    else if (cmd === 'finish' && args.length) { const abandon = flag('--abandon'); const summary = option('--summary'); r = finish(args[0], { summary, abandon }); }
    else r = { code: 2, out: { ok: false, error: 'usage: find [dir] | start <note> [--refresh] | finish <note> [--summary <file>] [--abandon] | encode <text> | encode --file <file>' } };
  } catch (e) {
    r = { code: 2, out: { ok: false, error: e instanceof Refusal ? e.message : String(/** @type {Error} */ (e).stack ?? e) } };
  }
  let json = JSON.stringify(r.out, null, 2);
  if (r.spill && json.length > MAX_STDOUT) {
    fs.mkdirSync(path.dirname(r.spill), { recursive: true });
    fs.writeFileSync(r.spill, json);
    json = JSON.stringify({ ok: r.out.ok, outFile: r.spill, chars: json.length, message: 'the output is too long for stdout: Read outFile for the full JSON' }, null, 2);
  } else if (r.spill) fs.rmSync(r.spill, { force: true });
  process.stdout.write(`${json}\n`);
  return r.code;
}

process.exitCode = main();
