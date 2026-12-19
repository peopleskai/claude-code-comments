#!/usr/bin/env node
// doc-iterate: the git helper behind the /doc-iterate skill (DESIGN §3.1). Node, no deps, JSON on stdout.
// usage: find [dir] | start <note> [--refresh] | finish <note> [--summary <file>] [--abandon] | encode <text> | encode --file <file>
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { anchorRaw, encode, parse, removeString, strip } from './ccformat.mjs';
import { buildPattern, guard, userEdits } from './guard.mjs';

class Refusal extends Error {}

const LOCKED = /Unable to create '[^']*\.lock'|\.lock': File exists/;
const ZERO = '0'.repeat(40);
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

/** @param {string} note @returns {Ctx} */
function locate(note) {
  const abs = path.resolve(note);
  if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) throw new Refusal(`not a file: ${abs}`);
  const real = fs.realpathSync.native(abs);
  const top = gitAt(path.dirname(real))(['rev-parse', '--show-toplevel'], { ok: [0, 128] });
  if (top.status !== 0) throw new Refusal(`the note is not in a git repository: ${real}`);
  const vault = fs.realpathSync.native(top.stdout.trim());
  const P = path.relative(vault, real).split(path.sep).join('/');
  if (P.startsWith('../') || path.isAbsolute(P)) throw new Refusal(`the note is outside ${vault}`);
  const git = gitAt(vault);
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
  if (content && /^<{7} /m.test(readNote(ctx))) throw new Refusal('the note has conflict markers');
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

/**
 * The blob Claude last wrote for this note: the newest Doc-Iterate record whose Path is one of the note's paths and whose
 * Blob is one of its blobs (or the snapshot). The lineage stops at a deletion, so a re-created file starts fresh.
 * @param {Ctx} ctx @param {string} cpb
 * @returns {{commit: string, blob: string, path: string} | null}
 */
function findBaseline(ctx, cpb) {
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
  for (const rec of log.split('\x1e')) {
    const [commit, body] = rec.replace(/^\s+/, '').split('\x1f');
    if (!body) continue;
    const t = trailers(body);
    const blob = t['Doc-Iterate-Blob'], p = t['Doc-Iterate-Path'];
    if (blob && p && paths.has(p) && (blobs.has(blob) || blob === cpb)) return { commit, blob, path: p };
  }
  return null;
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
  return had;
}

/** Word diff of the marker-stripped baseline and snapshot. @param {Ctx} ctx @param {string} base @param {string} now @param {string|null} renamedFrom */
function userDiff(ctx, base, now, renamedFrom) {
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
  if (renamedFrom) text = `Renamed from ${renamedFrom}\n${text}`;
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
  const parsed = parse(cp);
  const open = parsed.threads.filter((t) => t.status === 'open');
  if (!open.length) return { code: 1, out: { ok: false, vault: ctx.vault, path: ctx.P, message: 'no open comments', waiting: parsed.threads.length, malformed: parsed.malformed } };

  const baseline = findBaseline(ctx, cpb);
  const head = treeEntry(ctx, 'HEAD');
  const checkpoint = head?.blob === cpb ? ctx.git(['rev-parse', 'HEAD']).stdout.trim() : commitBlob(ctx, cpb, `doc-iterate: checkpoint ${path.posix.basename(ctx.P)}\n`, warnings);
  const base = baseline ? catBlob(ctx, baseline.blob) : '';
  const diff = baseline ? userDiff(ctx, base, cp, baseline.path !== ctx.P ? baseline.path : null) : null;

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
  };
}

/** @param {string} note @param {{summary?: string, abandon: boolean}} o */
function finish(note, { summary, abandon }) {
  const ctx = locate(note);
  if (abandon) return { code: 0, out: { ok: true, abandoned: true, hadSession: dropSession(ctx), path: ctx.P } };
  preflight(ctx, { content: false });
  const session = readSession(ctx);
  if (!session || session.P !== ctx.P) throw new Refusal('no session for this note: run start first');
  /** @type {string[]} */
  const warnings = [];
  const after = readNote(ctx);
  const g = guard(catBlob(ctx, session.CPB), after, session.userEdits);
  const threads = g.threads.map((t) => ({ id: t.id, outcome: t.outcome }));
  if (g.problems.length) return { code: 3, out: { ok: false, path: ctx.P, threads, problems: g.problems, warnings } };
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
  return { code: 0, out: { ok: true, path: ctx.P, checkpoint: session.checkpoint, commit, blob, threads, warnings, problems: [] } };
}

/** @param {string} [dir] */
function find(dir = process.cwd()) {
  const top = gitAt(path.resolve(dir))(['rev-parse', '--show-toplevel'], { ok: [0, 128] });
  if (top.status !== 0) throw new Refusal(`not in a git repository: ${path.resolve(dir)}`);
  const vault = fs.realpathSync.native(top.stdout.trim());
  const r = gitAt(vault)(['grep', '-lz', '-F', '--untracked', '-e', '{>>cc-'], { ok: [0, 1] });
  const notes = [];
  for (const rel of r.stdout.split('\0').filter((f) => /\.md$/i.test(f))) {
    const abs = path.join(vault, rel);
    const { threads } = parse(lf(fs.readFileSync(abs, 'utf8')));
    const open = threads.filter((t) => t.status === 'open').length;
    if (open) notes.push({ path: abs, open, waiting: threads.length - open, mtime: fs.statSync(abs).mtimeMs });
  }
  notes.sort((a, b) => b.mtime - a.mtime);
  return { code: 0, out: { vault, notes: notes.map(({ mtime, ...n }) => n) } };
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
  /** @type {{code: number, out: object}} */
  let r;
  try {
    if (cmd === 'find') r = find(args[0]);
    else if (cmd === 'start' && args.length) { const refresh = flag('--refresh'); r = start(args[0], refresh); }
    else if (cmd === 'finish' && args.length) { const abandon = flag('--abandon'); const summary = option('--summary'); r = finish(args[0], { summary, abandon }); }
    else r = { code: 2, out: { ok: false, error: 'usage: find [dir] | start <note> [--refresh] | finish <note> [--summary <file>] [--abandon] | encode <text> | encode --file <file>' } };
  } catch (e) {
    r = { code: 2, out: { ok: false, error: e instanceof Refusal ? e.message : String(/** @type {Error} */ (e).stack ?? e) } };
  }
  process.stdout.write(`${JSON.stringify(r.out, null, 2)}\n`);
  return r.code;
}

process.exitCode = main();
