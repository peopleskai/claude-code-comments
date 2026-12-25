// Skill git lab (DESIGN §4 G1-G17, G5b): drives skill/doc-iterate/doc-iterate.mjs against throwaway repos with a bare origin.
// The notes mix plain ==text== and CriticMarkup {==text==} anchors, and a comment's block holds a user ==highlight==.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HELPER = fileURLToPath(new URL('../../skill/doc-iterate/doc-iterate.mjs', import.meta.url));
const NOTE = [
  '# Plan',
  '',
  'Intro paragraph about alpha and beta. It costs $30 per seat.',
  '',
  'She walked ==slowly to the door=={>>cc-k7f3 comment: make this tenser<<}. ==Mind the step.==',
  '',
  'Why {==three phases==}{>>cc-a1b2 question: why not two?<<} in the rollout?',
  '',
  'Prices rose ==12% in 2024=={>>cc-r1r1 research: verify this number<<} last year.',
  '',
  '- a list item',
  '  that wraps',
  '',
  '  {>>cc-p0p1 comment: &#91;on "a list item"&#93; make it shorter<<}',
  '',
  'Closing gamma paragraph.',
  '',
].join('\n');
const WAITING = 'Old ==question=={>>cc-w1w1 question: q?<<}{>>cc-w1w1 reply: which one?<<} still waiting.\n';

/** @typedef {{root: string, v: string, origin: string, refs: string}} Repo */
/** @type {Repo[]} */
const repos = [];

function git(cwd, args, { ok = [0], input } = {}) {
  const r = spawnSync('git', ['-C', cwd, '-c', 'core.quotepath=off', ...args], { encoding: 'utf8', input, env: { ...process.env, GIT_LITERAL_PATHSPECS: '1' } });
  if (!ok.includes(r.status)) throw new Error(`git ${args.join(' ')} exited ${r.status}: ${r.stderr.trim()}`);
  return r.stdout.replace(/\n$/, '');
}
const write = (r, rel, text) => { fs.mkdirSync(path.dirname(path.join(r.v, rel)), { recursive: true }); fs.writeFileSync(path.join(r.v, rel), text); };
const read = (r, rel) => fs.readFileSync(path.join(r.v, rel), 'utf8');
const abs = (r, rel) => path.join(r.v, rel);
const rev = (r, x) => git(r.v, ['rev-parse', x]);
const changed = (r, x) => git(r.v, ['diff-tree', '--no-commit-id', '--name-only', '-r', '-z', x]).split('\0').filter(Boolean);
const status = (r, rel) => git(r.v, ['status', '--porcelain', '--', rel]);
const refsOf = (r) => git(r.origin, ['for-each-ref', '--format=%(refname) %(objectname)']) + '\n' + git(r.v, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/remotes']);
const sessionFiles = (r) => { const d = path.join(r.v, '.git', 'doc-iterate'); return fs.existsSync(d) ? fs.readdirSync(d).filter((f) => !f.endsWith('.diff')) : []; };
function trailer(r, x) {
  const t = {};
  for (const line of git(r.v, ['log', '-1', '--format=%B', x]).trim().split(/\n\s*\n/).pop().split('\n')) {
    const m = /^([A-Za-z-]+): (.*)$/.exec(line);
    if (m) t[m[1]] = m[2];
  }
  return t;
}

/** @returns {Repo} */
function mkrepo() {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'dg')));
  const r = { root, v: path.join(root, 'v'), origin: path.join(root, 'o.git'), refs: '' };
  git(root, ['init', '-q', '--bare', r.origin]);
  git(root, ['init', '-q', r.v]);
  for (const [k, val] of [['user.name', 'Lab'], ['user.email', 'lab@example.invalid'], ['core.autocrlf', 'true'], ['commit.gpgsign', 'false']]) git(r.v, ['config', k, val]);
  write(r, 'README.md', 'lab vault\n');
  write(r, 'Other.md', 'other note\n');
  git(r.v, ['add', '-A']);
  git(r.v, ['commit', '-q', '-m', 'init']);
  git(r.v, ['remote', 'add', 'origin', r.origin]);
  git(r.v, ['push', '-q', 'origin', 'HEAD']);
  git(r.v, ['fetch', '-q', 'origin']);
  r.refs = refsOf(r);
  repos.push(r);
  return r;
}

function vaultBackup(r) {
  git(r.v, ['add', '-A']);
  if (spawnSync('git', ['-C', r.v, 'diff', '--cached', '--quiet']).status === 0) return null;
  git(r.v, ['commit', '-q', '-m', `vault backup: ${new Date().toISOString()}`]);
  return rev(r, 'HEAD');
}

/** Exact single replacement, as Claude Code's Edit tool does; keeps CRLF files CRLF. */
function claudeEdit(r, rel, oldText, newText) {
  const raw = read(r, rel);
  const crlf = raw.includes('\r\n');
  const text = crlf ? raw.replace(/\r\n/g, '\n') : raw;
  const i = text.indexOf(oldText);
  assert.ok(oldText && i >= 0 && text.indexOf(oldText, i + 1) < 0, `claudeEdit: ${JSON.stringify(oldText)} must occur exactly once in ${rel}`);
  const out = text.slice(0, i) + newText + text.slice(i + oldText.length);
  write(r, rel, crlf ? out.replace(/\n/g, '\r\n') : out);
}

/** Resolves every open thread the way SKILL.md tells Claude to, using only what start returned. */
function claudeResolve(r, rel, start, skip = []) {
  const open = start.threads.filter((t) => t.status === 'open' && !skip.includes(t.id));
  for (const t of open.filter((x) => x.kind === 'research')) {
    claudeEdit(r, rel, t.insertAt, `${t.insertAt}\n\n${t.indent}> [!info] Research: ${t.text || 'topic'}\n${t.indent}> Found a source.\n${t.indent}> Sources: [Example](https://example.com)`);
  }
  for (const t of open.filter((x) => x.kind === 'comment')) {
    claudeEdit(r, rel, t.block, t.point ? t.block.replace(t.remove, '').replace(/wraps/, 'wraps, shorter') : t.block.replace(t.raw, `${t.text.toUpperCase()}!`));
  }
  for (const t of open.filter((x) => x.kind !== 'comment')) claudeEdit(r, rel, t.remove, t.text);
}

function di(r, args, env = {}) {
  const p = spawnSync(process.execPath, [HELPER, ...args], { cwd: r.v, encoding: 'utf8', env: { ...process.env, ...env } });
  let out;
  try { out = JSON.parse(p.stdout); } catch { out = p.stdout; }
  return { code: p.status, out, stderr: p.stderr };
}
const ok0 = (res, what) => assert.equal(res.code, 0, `${what}: exit ${res.code} ${JSON.stringify(res.out).slice(0, 400)}`);
const codesOf = (res) => (res.out.problems ?? []).map((p) => p.code);

function summaryFile(r, text = 'Answered a1b2: two phases would skip the gate.') {
  const f = path.join(r.root, 'summary.md');
  fs.writeFileSync(f, text);
  return f;
}

/** start, resolve everything, finish. */
function fullPass(r, rel, content) {
  if (content !== undefined) write(r, rel, content);
  const s = di(r, ['start', abs(r, rel)]);
  ok0(s, `start ${rel}`);
  claudeResolve(r, rel, s.out);
  const f = di(r, ['finish', abs(r, rel), '--summary', summaryFile(r)]);
  ok0(f, `finish ${rel}`);
  return { start: s.out, commit: f.out.commit, blob: f.out.blob };
}

/** @type {[string, string, () => void | Promise<void>][]} */
const checks = [
  ['G1', 'untracked note: null baseline, checkpoint holds only P, a dirty file stays dirty; nothing open exits 1 without a commit', () => {
    const r = mkrepo();
    write(r, 'Other.md', 'other note, edited\n');
    write(r, 'Plan.md', NOTE);
    const head0 = rev(r, 'HEAD');
    const s = di(r, ['start', abs(r, 'Plan.md')]);
    ok0(s, 'start');
    assert.equal(s.out.baseline, null);
    assert.equal(s.out.userDiff, null);
    assert.deepEqual(s.out.threads.map((t) => t.id), ['k7f3', 'a1b2', 'r1r1', 'p0p1']);
    assert.equal(rev(r, 'HEAD^'), head0);
    assert.equal(s.out.checkpoint, rev(r, 'HEAD'));
    assert.deepEqual(changed(r, 'HEAD'), ['Plan.md']);
    assert.equal(status(r, 'Other.md'), ' M Other.md');
    assert.equal(status(r, 'Plan.md'), '');
    write(r, 'Done.md', WAITING);
    const h = rev(r, 'HEAD');
    const n = di(r, ['start', abs(r, 'Done.md')]);
    assert.equal(n.code, 1);
    assert.equal(rev(r, 'HEAD'), h);
    assert.equal(status(r, 'Done.md'), '?? Done.md');
  }],
  ['G2', 'full cycle: finish commits exactly the trailer blob, P clean, result touches only P', () => {
    const r = mkrepo();
    write(r, 'Plan.md', NOTE);
    vaultBackup(r);
    const p = fullPass(r, 'Plan.md');
    assert.equal(rev(r, 'HEAD'), p.commit);
    const t = trailer(r, 'HEAD');
    assert.equal(t['Doc-Iterate-Path'], 'Plan.md');
    assert.equal(t['Doc-Iterate-Blob'], rev(r, 'HEAD:Plan.md'));
    assert.equal(t['Doc-Iterate-Checkpoint'], p.start.blob);
    assert.equal(status(r, 'Plan.md'), '');
    assert.deepEqual(changed(r, 'HEAD'), ['Plan.md']);
    assert.match(git(r.v, ['log', '-1', '--format=%B']), /^doc-iterate: Plan\.md: 4 resolved, 0 replied\n\nAnswered a1b2/);
    const text = read(r, 'Plan.md');
    assert.doesNotMatch(text, /cc-/);
    assert.match(text, /last year\.\n\n> \[!info\] Research: 12% in 2024\n/);
    assert.match(text, /- a list item\n {2}that wraps, shorter\n\nClosing/);
    assert.deepEqual(sessionFiles(r), []);
  }],
  ['G3', 'two backed-up user edits plus one uncommitted edit all show in userDiff with no cc- text; baseline is the last result', () => {
    const r = mkrepo();
    const p = fullPass(r, 'Plan.md', NOTE);
    claudeEdit(r, 'Plan.md', 'alpha', 'ALPHA-ONE');
    vaultBackup(r);
    claudeEdit(r, 'Plan.md', 'beta', 'BETA-TWO');
    vaultBackup(r);
    claudeEdit(r, 'Plan.md', 'gamma', 'GAMMA-THREE');
    claudeEdit(r, 'Plan.md', 'Closing', '==Closing=={>>cc-n3w1 comment: warmer<<}');
    const s = di(r, ['start', abs(r, 'Plan.md')]);
    ok0(s, 'start');
    assert.deepEqual(s.out.baseline, { commit: p.commit, blob: p.blob, path: 'Plan.md', by: 'history' });
    for (const w of ['ALPHA-ONE', 'BETA-TWO', 'GAMMA-THREE']) assert.match(s.out.userDiff, new RegExp(`\\{\\+[^}]*${w}[^}]*\\+\\}`), w);
    assert.doesNotMatch(s.out.userDiff, /cc-/);
    assert.equal(fs.readFileSync(s.out.diffFile, 'utf8'), s.out.userDiff);
  }],
  ['G4', 'a vault backup that sweeps Claude\'s edits before finish: the trailer is still recorded and becomes the next baseline', () => {
    const r = mkrepo();
    write(r, 'Plan.md', NOTE);
    vaultBackup(r);
    const s = di(r, ['start', abs(r, 'Plan.md')]);
    claudeResolve(r, 'Plan.md', s.out);
    const swept = vaultBackup(r);
    const f = di(r, ['finish', abs(r, 'Plan.md')]);
    ok0(f, 'finish');
    assert.equal(rev(r, 'HEAD^'), swept);
    assert.deepEqual(changed(r, 'HEAD'), []);
    assert.equal(trailer(r, 'HEAD')['Doc-Iterate-Blob'], rev(r, 'HEAD:Plan.md'));
    claudeEdit(r, 'Plan.md', 'Closing', '==Closing=={>>cc-n3w1 comment: warmer<<}');
    const s2 = di(r, ['start', abs(r, 'Plan.md')]);
    ok0(s2, 'second start');
    assert.deepEqual(s2.out.baseline, { commit: f.out.commit, blob: f.out.blob, path: 'Plan.md', by: 'history' });
  }],
  ['G5', 'rename plus edit in one backup: the baseline is still found and "Renamed from" is shown', () => {
    const r = mkrepo();
    const p = fullPass(r, 'Plan.md', NOTE);
    fs.mkdirSync(path.join(r.v, 'Designs'));
    fs.renameSync(abs(r, 'Plan.md'), abs(r, 'Designs/Plan v2.md'));
    claudeEdit(r, 'Designs/Plan v2.md', 'Closing gamma paragraph.', 'Closing gamma paragraph, moved.');
    claudeEdit(r, 'Designs/Plan v2.md', 'Intro', '==Intro=={>>cc-n3w1 question: why intro?<<}');
    vaultBackup(r);
    const s = di(r, ['start', abs(r, 'Designs/Plan v2.md')]);
    ok0(s, 'start');
    assert.equal(s.out.path, 'Designs/Plan v2.md');
    assert.deepEqual(s.out.baseline, { commit: p.commit, blob: p.blob, path: 'Plan.md', by: 'history' });
    assert.match(s.out.userDiff, /^Renamed from Plan\.md\n/);
    assert.match(s.out.userDiff, /\{\+moved\.\+\}|\{\+paragraph, moved\.\+\}/);
  }],
  ['G5b', 'Draft.md renamed to Final.md, a new Draft.md iterated: Final.md\'s baseline comes from its own history', () => {
    const r = mkrepo();
    const old = fullPass(r, 'Draft.md', NOTE);
    fs.renameSync(abs(r, 'Draft.md'), abs(r, 'Final.md'));
    vaultBackup(r);
    const fresh = fullPass(r, 'Draft.md', 'A new draft ==starts here=={>>cc-d2d2 comment: punchier<<}.\n');
    assert.equal(fresh.start.baseline, null);
    claudeEdit(r, 'Final.md', 'Closing', '==Closing=={>>cc-n3w1 comment: warmer<<}');
    const s = di(r, ['start', abs(r, 'Final.md')]);
    ok0(s, 'start Final.md');
    assert.deepEqual(s.out.baseline, { commit: old.commit, blob: old.blob, path: 'Draft.md', by: 'history' });
    assert.match(s.out.userDiff, /^Renamed from Draft\.md\n/);
  }],
  ['G6', 'Note [d].md next to Note d.md, Café ñ.md (CRLF) and a, b.md: end to end works and other files are untouched', () => {
    const r = mkrepo();
    const names = ['Note [d].md', 'Caf\u00e9 \u00f1.md', 'a, b.md'];
    write(r, 'Note d.md', 'Plain note d.\n');
    for (const n of names) write(r, n, n.startsWith('Caf') ? NOTE.replace(/\n/g, '\r\n') : NOTE);
    vaultBackup(r);
    const bystander = git(r.v, ['rev-parse', 'HEAD:Note d.md']);
    const passes = {};
    for (const n of names) {
      passes[n] = fullPass(r, n);
      assert.deepEqual(changed(r, 'HEAD'), [n], n);
      assert.equal(trailer(r, 'HEAD')['Doc-Iterate-Path'], n);
      assert.equal(status(r, n), '', n);
    }
    assert.equal(git(r.v, ['rev-parse', 'HEAD:Note d.md']), bystander);
    assert.equal(read(r, 'Note d.md'), 'Plain note d.\n');
    assert.equal(git(r.v, ['status', '--porcelain']), '');
    for (const n of names) {
      claudeEdit(r, n, 'Closing', '==Closing=={>>cc-n3w1 comment: warmer<<}');
      const s = di(r, ['start', abs(r, n)]);
      ok0(s, `second start ${n}`);
      assert.deepEqual(s.out.baseline, { commit: passes[n].commit, blob: passes[n].blob, path: n, by: 'history' }, n);
    }
    assert.ok(read(r, names[1]).includes('\r\n'), 'the CRLF note keeps CRLF');
  }],
  ['G7', 'a foreign commit between commit-tree and update-ref: HEAD keeps both commits and HEAD:P is the blob', () => {
    const r = mkrepo();
    write(r, 'Plan.md', NOTE);
    vaultBackup(r);
    const s = di(r, ['start', abs(r, 'Plan.md')]);
    claudeResolve(r, 'Plan.md', s.out);
    write(r, 'Other.md', 'changed by the racing backup\n');
    git(r.v, ['add', 'Other.md']);
    const f = di(r, ['finish', abs(r, 'Plan.md')], { DOC_ITERATE_TEST_RACE: '1' });
    ok0(f, 'finish');
    assert.equal(rev(r, 'HEAD'), f.out.commit);
    assert.equal(git(r.v, ['log', '-1', '--format=%s', 'HEAD^']), 'vault backup: DOC_ITERATE_TEST_RACE');
    assert.equal(git(r.v, ['show', 'HEAD^:Other.md']), 'changed by the racing backup');
    assert.equal(git(r.v, ['show', 'HEAD:Other.md']), 'changed by the racing backup');
    assert.equal(rev(r, 'HEAD:Plan.md'), f.out.blob);
    assert.equal(rev(r, 'HEAD^^'), s.out.checkpoint);
  }],
  ['G8', 'an index.lock held for 3 s is waited out, never deleted', async () => {
    const r = mkrepo();
    write(r, 'Plan.md', NOTE);
    vaultBackup(r);
    const s = di(r, ['start', abs(r, 'Plan.md')]);
    claudeResolve(r, 'Plan.md', s.out);
    const lock = path.join(r.v, '.git', 'index.lock');
    fs.writeFileSync(lock, '');
    const holder = spawn(process.execPath, ['-e', `setTimeout(() => require('fs').rmSync(${JSON.stringify(lock)}), 3000)`], { stdio: 'ignore' });
    const exited = new Promise((res) => holder.on('exit', res));
    const t0 = Date.now();
    const f = di(r, ['finish', abs(r, 'Plan.md')]);
    const ms = Date.now() - t0;
    assert.equal(await exited, 0, 'the holder removed its own lock');
    ok0(f, 'finish');
    assert.ok(ms >= 2000, `finish waited ${ms} ms`);
    assert.equal(status(r, 'Plan.md'), '');
  }],
  ['G9', 'MERGE_HEAD, conflict markers or a gitignored note: exit 2 and nothing written', () => {
    const r = mkrepo();
    write(r, 'Plan.md', NOTE);
    write(r, 'Conflict.md', '<<<<<<< HEAD\nmine ==x=={>>cc-c1c1 question: q?<<}\n=======\ntheirs\n>>>>>>> other\n');
    write(r, '.gitignore', 'private/\n');
    write(r, 'private/Secret.md', NOTE);
    vaultBackup(r);
    write(r, 'private/Secret.md', NOTE);
    const snap = () => [rev(r, 'HEAD'), git(r.v, ['status', '--porcelain', '--ignored']), sessionFiles(r).join(), read(r, 'Plan.md')].join('|');
    const merge = path.join(r.v, '.git', 'MERGE_HEAD');
    fs.writeFileSync(merge, `${rev(r, 'HEAD')}\n`);
    let before = snap();
    let res = di(r, ['start', abs(r, 'Plan.md')]);
    assert.equal(res.code, 2, 'MERGE_HEAD');
    assert.match(res.out.error, /MERGE_HEAD/);
    assert.equal(snap(), before);
    fs.rmSync(merge);
    for (const [rel, why] of [['Conflict.md', /conflict markers/], ['private/Secret.md', /gitignored/]]) {
      before = snap();
      res = di(r, ['start', abs(r, rel)]);
      assert.equal(res.code, 2, rel);
      assert.match(res.out.error, why);
      assert.equal(snap(), before, rel);
    }
    const s = di(r, ['start', abs(r, 'Plan.md')]);
    ok0(s, 'start');
    claudeResolve(r, 'Plan.md', s.out);
    fs.writeFileSync(merge, `${rev(r, 'HEAD')}\n`);
    const head = rev(r, 'HEAD');
    res = di(r, ['finish', abs(r, 'Plan.md')]);
    assert.equal(res.code, 2, 'finish during a merge');
    assert.equal(rev(r, 'HEAD'), head);
    fs.rmSync(merge);
  }],
  ['G10', 'a stray edit outside every slot is MISMATCH until reverted; UNADDRESSED blocks; a waiting thread left alone does not', () => {
    const r = mkrepo();
    write(r, 'Plan.md', NOTE + '\n' + WAITING);
    vaultBackup(r);
    const s = di(r, ['start', abs(r, 'Plan.md')]);
    ok0(s, 'start');
    assert.equal(s.out.threads.find((t) => t.id === 'w1w1').status, 'waiting');
    claudeResolve(r, 'Plan.md', s.out);
    claudeEdit(r, 'Plan.md', 'Intro paragraph', 'Intro para');
    const head = rev(r, 'HEAD');
    let f = di(r, ['finish', abs(r, 'Plan.md')]);
    assert.equal(f.code, 3);
    assert.deepEqual(codesOf(f), ['MISMATCH']);
    assert.equal(f.out.problems[0].line, 3);
    assert.equal(rev(r, 'HEAD'), head);
    claudeEdit(r, 'Plan.md', 'Intro para about', 'Intro paragraph about');
    f = di(r, ['finish', abs(r, 'Plan.md')]);
    ok0(f, 'finish after the revert');
    assert.equal(f.out.threads.find((t) => t.id === 'w1w1').outcome, 'same');
    claudeEdit(r, 'Plan.md', 'Closing', '==Closing=={>>cc-n3w1 comment: warmer<<}');
    claudeEdit(r, 'Plan.md', 'alpha', '{==alpha==}{>>cc-n3w2 question: which alpha?<<}');
    const s2 = di(r, ['start', abs(r, 'Plan.md')]);
    claudeResolve(r, 'Plan.md', s2.out, ['n3w1']);
    const head2 = rev(r, 'HEAD');
    f = di(r, ['finish', abs(r, 'Plan.md')]);
    assert.equal(f.code, 3);
    assert.deepEqual(f.out.problems.map((p) => [p.code, p.id]), [['UNADDRESSED', 'n3w1']]);
    assert.equal(rev(r, 'HEAD'), head2);
  }],
  ['G11', 'overwriting the user: reverting $30->$50 or re-adding a deleted word is MISMATCH; rewriting a user-edited highlight passes', () => {
    const r = mkrepo();
    fullPass(r, 'Plan.md', NOTE);
    claudeEdit(r, 'Plan.md', '$30', '$50');
    claudeEdit(r, 'Plan.md', 'Closing gamma paragraph.', 'Closing paragraph.');
    claudeEdit(r, 'Plan.md', 'SLOWLY TO THE DOOR!', '==slowly toward the door=={>>cc-c0c0 comment: tighten<<}');
    vaultBackup(r);
    const s = di(r, ['start', abs(r, 'Plan.md')]);
    ok0(s, 'start');
    assert.ok(s.out.userDiff.includes('[-$30-]{+$50+}'), s.out.userDiff);
    claudeResolve(r, 'Plan.md', s.out);
    const head = rev(r, 'HEAD');
    claudeEdit(r, 'Plan.md', '$50', '$30');
    let f = di(r, ['finish', abs(r, 'Plan.md')]);
    assert.deepEqual([f.code, ...codesOf(f)], [3, 'MISMATCH'], 'reverting $50');
    claudeEdit(r, 'Plan.md', '$30', '$50');
    claudeEdit(r, 'Plan.md', 'Closing paragraph.', 'Closing gamma paragraph.');
    f = di(r, ['finish', abs(r, 'Plan.md')]);
    assert.deepEqual([f.code, ...codesOf(f)], [3, 'MISMATCH'], 're-adding gamma');
    assert.equal(rev(r, 'HEAD'), head);
    claudeEdit(r, 'Plan.md', 'Closing gamma paragraph.', 'Closing paragraph.');
    f = di(r, ['finish', abs(r, 'Plan.md')]);
    ok0(f, 'finish');
    assert.ok(read(r, 'Plan.md').includes('She walked SLOWLY TOWARD THE DOOR!.'));
  }],
  ['G12', 'typing after --refresh is MISMATCH, --abandon keeps both edits and the next start shows them; typing before --refresh is in the diff and passes', () => {
    const r = mkrepo();
    fullPass(r, 'Plan.md', NOTE);
    claudeEdit(r, 'Plan.md', 'alpha', '==alpha=={>>cc-c1c1 comment: capitalise<<}');
    claudeEdit(r, 'Plan.md', 'Closing', '==Closing=={>>cc-c2c2 comment: warmer<<}');
    vaultBackup(r);
    ok0(di(r, ['start', abs(r, 'Plan.md')]), 'start');
    const s = di(r, ['start', abs(r, 'Plan.md'), '--refresh']);
    ok0(s, 'refresh');
    assert.deepEqual(s.out.warnings, []);
    claudeResolve(r, 'Plan.md', s.out, ['c2c2']);
    claudeEdit(r, 'Plan.md', 'in the rollout?', 'in the rollout? typed by the user');
    const head = rev(r, 'HEAD');
    let f = di(r, ['finish', abs(r, 'Plan.md')]);
    assert.deepEqual([f.code, ...codesOf(f)], [3, 'MISMATCH']);
    f = di(r, ['finish', abs(r, 'Plan.md'), '--abandon']);
    ok0(f, 'abandon');
    assert.equal(f.out.hadSession, true);
    assert.equal(rev(r, 'HEAD'), head);
    assert.deepEqual(sessionFiles(r), []);
    assert.ok(read(r, 'Plan.md').includes('ALPHA!'));
    assert.ok(read(r, 'Plan.md').includes('typed by the user'));
    const next = di(r, ['start', abs(r, 'Plan.md')]);
    ok0(next, 'next start');
    assert.deepEqual(next.out.warnings, []);
    assert.ok(next.out.userDiff.includes('{+ALPHA!+}') && next.out.userDiff.includes('typed by the user'), next.out.userDiff);

    const r2 = mkrepo();
    fullPass(r2, 'Plan.md', NOTE);
    claudeEdit(r2, 'Plan.md', 'alpha', '==alpha=={>>cc-c1c1 comment: capitalise<<}');
    vaultBackup(r2);
    ok0(di(r2, ['start', abs(r2, 'Plan.md')]), 'start 2');
    claudeEdit(r2, 'Plan.md', 'in the rollout?', 'in the rollout? typed early');
    const s2 = di(r2, ['start', abs(r2, 'Plan.md'), '--refresh']);
    ok0(s2, 'refresh 2');
    assert.ok(s2.out.userDiff.includes('typed early'), s2.out.userDiff);
    claudeResolve(r2, 'Plan.md', s2.out);
    ok0(di(r2, ['finish', abs(r2, 'Plan.md')]), 'finish 2');
  }],
  ['G13', 'a new user comment added during the run is MISMATCH; abandoning loses nothing', () => {
    const r = mkrepo();
    write(r, 'Plan.md', NOTE);
    vaultBackup(r);
    const s = di(r, ['start', abs(r, 'Plan.md')]);
    claudeResolve(r, 'Plan.md', s.out);
    claudeEdit(r, 'Plan.md', 'Closing gamma', '==Closing=={>>cc-n3w2 question: new one?<<} gamma');
    const after = read(r, 'Plan.md');
    const head = rev(r, 'HEAD');
    const f = di(r, ['finish', abs(r, 'Plan.md')]);
    assert.deepEqual([f.code, ...codesOf(f)], [3, 'MISMATCH']);
    ok0(di(r, ['finish', abs(r, 'Plan.md'), '--abandon']), 'abandon');
    assert.equal(read(r, 'Plan.md'), after);
    assert.equal(rev(r, 'HEAD'), head);
  }],
  ['G14', 'a staged file stays staged and is in no doc-iterate commit; a later backup commits nothing for P', () => {
    const r = mkrepo();
    write(r, 'Plan.md', NOTE);
    vaultBackup(r);
    const head0 = rev(r, 'HEAD');
    claudeEdit(r, 'Plan.md', 'alpha', 'alpha (user)');
    write(r, 'Other.md', 'staged change\n');
    git(r.v, ['add', 'Other.md']);
    const s = di(r, ['start', abs(r, 'Plan.md')]);
    ok0(s, 'start');
    assert.notEqual(s.out.checkpoint, head0);
    claudeResolve(r, 'Plan.md', s.out);
    ok0(di(r, ['finish', abs(r, 'Plan.md')]), 'finish');
    assert.equal(git(r.v, ['diff', '--cached', '--name-only']), 'Other.md');
    for (const c of git(r.v, ['rev-list', `${head0}..HEAD`]).split('\n')) assert.deepEqual(changed(r, c), ['Plan.md'], c);
    vaultBackup(r);
    assert.deepEqual(changed(r, 'HEAD'), ['Other.md']);
  }],
  ['G15', 'find lists notes with open threads, untracked ones included, and skips a doc that only documents the format', () => {
    const r = mkrepo();
    write(r, 'A.md', NOTE);
    write(r, 'Format.md', '# Format\n\nWrite `==text=={>>cc-k7f3 comment: body<<}` or `{==text==}{>>cc-k7f4 comment: body<<}`.\n\n```md\n==x=={>>cc-a1b2 question: why?<<}\n```\n');
    write(r, 'W.md', WAITING);
    write(r, 'notes.txt', NOTE);
    vaultBackup(r);
    write(r, 'B.md', 'Untracked ==note=={>>cc-b1b1 research: look up<<}.\n');
    const f = di(r, ['find']);
    ok0(f, 'find');
    assert.deepEqual(f.out.notes.map((n) => path.relative(r.v, n.path)).sort(), ['A.md', 'B.md']);
    assert.deepEqual(f.out.notes.find((n) => n.path.endsWith('A.md')), { path: abs(r, 'A.md'), open: 4, waiting: 0, malformed: [] });
  }],
  ['G17', 'a rewrite that drops the user\'s backed-up sentence from its comment\'s block is USER_EDIT_LOST until the sentence is restored', () => {
    const r = mkrepo();
    fullPass(r, 'Plan.md', NOTE);
    claudeEdit(r, 'Plan.md', 'Closing gamma paragraph.', '==Closing=={>>cc-n3w1 comment: warmer<<} gamma paragraph. Bring snacks for the train.');
    vaultBackup(r);
    const s = di(r, ['start', abs(r, 'Plan.md')]);
    ok0(s, 'start');
    claudeEdit(r, 'Plan.md', s.out.threads.find((t) => t.id === 'n3w1').block, 'A warm closing gamma paragraph.');
    const head = rev(r, 'HEAD');
    let f = di(r, ['finish', abs(r, 'Plan.md')]);
    assert.equal(f.code, 3);
    assert.deepEqual(f.out.problems.map(({ code, thread, kind, text }) => ({ code, thread, kind, text })), [{ code: 'USER_EDIT_LOST', thread: 'n3w1', kind: 'insert', text: 'Bring snacks for the train' }]);
    assert.equal(rev(r, 'HEAD'), head);
    claudeEdit(r, 'Plan.md', 'A warm closing gamma paragraph.', 'A warm closing gamma paragraph. Bring snacks for the train.');
    f = di(r, ['finish', abs(r, 'Plan.md')]);
    ok0(f, 'finish after the restore');
    assert.match(read(r, 'Plan.md'), /A warm closing gamma paragraph\. Bring snacks for the train\.\n$/);
  }],
  ['G18', 'no history links the note to its last pass (rename not backed up yet, rename plus a new comment in one backup, delete then restore): the baseline is found by content and USER_EDIT_LOST still holds', () => {
    const TRIP = 'Intro line one.\n\nDay trips: Sintra, ==Cascais=={>>cc-k7f3 comment: swap for Obidos<<}.\n\nClosing line.\n';
    const moves = {
      'rename not backed up': (r) => { fs.renameSync(abs(r, 'Trip.md'), abs(r, 'Lisbon trip.md')); return 'Lisbon trip.md'; },
      'rename and comment in one backup': (r) => { fs.renameSync(abs(r, 'Trip.md'), abs(r, 'Lisbon trip.md')); return 'Lisbon trip.md'; },
      'delete then restore': (r) => { const keep = read(r, 'Trip.md'); fs.rmSync(abs(r, 'Trip.md')); vaultBackup(r); write(r, 'Trip.md', keep); vaultBackup(r); return 'Trip.md'; },
    };
    for (const [name, move] of Object.entries(moves)) {
      const r = mkrepo();
      write(r, 'Trip.md', TRIP);
      vaultBackup(r);
      const first = fullPass(r, 'Trip.md');
      claudeEdit(r, 'Trip.md', 'CASCAIS!.', 'CASCAIS!. Book trains a day ahead.');
      vaultBackup(r);
      const rel = move(r);
      claudeEdit(r, rel, 'Day trips', '==Day trips=={>>cc-m3n4 comment: add Evora<<}');
      if (name === 'rename and comment in one backup') vaultBackup(r);
      const s = di(r, ['start', abs(r, rel)]);
      ok0(s, `${name}: start`);
      assert.deepEqual(s.out.baseline, { commit: first.commit, blob: first.blob, path: 'Trip.md', by: 'content' }, name);
      assert.match(s.out.userDiff, /^Baseline found by content: Trip\.md\n/, name);
      assert.match(s.out.userDiff, /\{\+Book trains a day ahead\.\+\}/, name);
      claudeEdit(r, rel, s.out.threads[0].block, 'Day trips: Sintra, CASCAIS!, Evora.');
      const f = di(r, ['finish', abs(r, rel)]);
      assert.deepEqual(f.out.problems?.map((p) => `${p.code} ${p.text}`), ['USER_EDIT_LOST Book trains a day ahead'], name);
    }
    const r = mkrepo();
    fullPass(r, 'Trip.md', TRIP);
    write(r, 'Unrelated.md', 'Grocery list: eggs, ==milk=={>>cc-u1u1 question: which kind?<<}, bread.\n');
    const s = di(r, ['start', abs(r, 'Unrelated.md')]);
    ok0(s, 'start an unrelated note');
    assert.equal(s.out.baseline, null);
    write(r, 'Copy of Trip.md', TRIP);
    const copy = di(r, ['start', abs(r, 'Copy of Trip.md')]);
    ok0(copy, 'start a copy while Trip.md still exists');
    assert.equal(copy.out.baseline, null, 'a pass on a note that still exists is not a copy\'s baseline');
  }],
  ['G19', 'a case-only rename on a case-insensitive vault: start and finish keep the path the index holds, so HEAD never gets a second path', () => {
    const r = mkrepo();
    if (git(r.v, ['config', '--bool', 'core.ignorecase'], { ok: [0, 1] }) !== 'true') return;
    const first = fullPass(r, 'trip.md', 'Day trips: Sintra, ==Cascais=={>>cc-k7f3 comment: swap for Obidos<<}.\n');
    fs.renameSync(abs(r, 'trip.md'), abs(r, 'Trip.md'));
    claudeEdit(r, 'Trip.md', 'Day trips', '==Day trips=={>>cc-m3n4 comment: add Evora<<}');
    vaultBackup(r);
    const s = di(r, ['start', abs(r, 'Trip.md')]);
    ok0(s, 'start');
    assert.equal(s.out.path, 'trip.md');
    assert.deepEqual(s.out.baseline, { commit: first.commit, blob: first.blob, path: 'trip.md', by: 'history' });
    claudeResolve(r, 'Trip.md', s.out);
    ok0(di(r, ['finish', abs(r, 'Trip.md')]), 'finish');
    assert.deepEqual(git(r.v, ['ls-tree', '--name-only', 'HEAD']).split('\n').filter((n) => /trip/i.test(n)), ['trip.md']);
  }],
  ['G20', 'malformed comments and duplicated ids are listed with their lines by find and start; the other threads still resolve and finish keeps both copies', () => {
    const r = mkrepo();
    write(r, 'Split.md', 'Why ==three phases=={>>cc-a1b2 question: why not\ntwo?<<} here.\n');
    const dup = 'First ==alpha=={>>cc-aaaa question: what is alpha?<<} here.\n\nCopy of it: ==alpha=={>>cc-aaaa question: what is alpha?<<} here.\n\nWhy ==beta=={>>cc-bbbb question: why?<<} now.\n';
    write(r, 'Dup.md', dup);
    vaultBackup(r);
    const found = di(r, ['find']);
    ok0(found, 'find');
    const split = found.out.notes.find((n) => n.path.endsWith('Split.md'));
    assert.deepEqual([split?.open, split?.malformed.map((m) => m.line)], [0, [1]]);
    assert.deepEqual(found.out.notes.find((n) => n.path.endsWith('Dup.md'))?.malformed.map((m) => m.line), [1, 3]);
    const none = di(r, ['start', abs(r, 'Split.md')]);
    assert.equal(none.code, 1);
    assert.match(none.out.message, /1 malformed/);
    assert.deepEqual(none.out.malformed.map((m) => m.line), [1]);
    const s = di(r, ['start', abs(r, 'Dup.md')]);
    ok0(s, 'start Dup.md');
    assert.deepEqual(s.out.threads.map((t) => t.id), ['bbbb']);
    assert.deepEqual(s.out.malformed.map((m) => [m.line, /cc-aaaa/.test(m.reason)]), [[1, true], [3, true]]);
    claudeResolve(r, 'Dup.md', s.out);
    ok0(di(r, ['finish', abs(r, 'Dup.md')]), 'finish Dup.md');
    assert.equal(read(r, 'Dup.md'), dup.replace('==beta=={>>cc-bbbb question: why?<<}', 'beta'));
  }],
  ['G21', 'a git conflict shown as an example inside a code fence does not refuse the note', () => {
    const r = mkrepo();
    write(r, 'Git notes.md', 'How to read a merge conflict:\n\n```\n<<<<<<< HEAD\nmine\n=======\ntheirs\n>>>>>>> branch\n```\n\nWhy ==three phases=={>>cc-a1b2 question: why not two?<<} here.\n');
    vaultBackup(r);
    fullPass(r, 'Git notes.md');
  }],
  ['G22', 'start output past 20k chars goes to a file under the git dir, and stdout names it', () => {
    const r = mkrepo();
    let rows = 'Intro.\n\n| Option | Cost | Notes |\n|---|---|---|\n';
    for (let i = 0; i < 15; i++) rows += `| Option ${i} | $${i * 10} | ==good value for the money and easy to set up in an afternoon=={>>cc-t${100 + i} comment: tighten this note<<} |\n`;
    write(r, 'Table.md', rows);
    vaultBackup(r);
    const s = di(r, ['start', abs(r, 'Table.md')]);
    ok0(s, 'start');
    assert.ok(JSON.stringify(s.out).length < 1000, JSON.stringify(s.out).slice(0, 200));
    assert.ok(s.out.outFile.startsWith(path.join(r.v, '.git')), s.out.outFile);
    const full = JSON.parse(fs.readFileSync(s.out.outFile, 'utf8'));
    assert.equal(full.threads.length, 15);
    const t = full.threads[0];
    claudeEdit(r, 'Table.md', t.block, full.threads.reduce((b, x) => b.replace(x.raw, 'good value'), t.block));
    ok0(di(r, ['finish', abs(r, 'Table.md')]), 'finish');
    assert.ok(!fs.existsSync(s.out.outFile), 'finish removes the output file');
  }],
  ['G23', 'find from another folder falls back to the vault that holds the skill; start takes a note name like an Obsidian link; .trash is skipped', () => {
    const r = mkrepo();
    const skill = path.join(r.v, 'AI Context', 'skills', 'doc-iterate');
    fs.mkdirSync(skill, { recursive: true });
    for (const f of ['doc-iterate.mjs', 'ccformat.mjs', 'guard.mjs']) fs.copyFileSync(path.join(path.dirname(HELPER), f), path.join(skill, f));
    write(r, 'Projects/Draft.md', 'A ==b=={>>cc-aaaa question: q?<<} c.\n');
    write(r, '.trash/Draft.md', 'A ==b=={>>cc-bbbb question: q?<<} c.\n');
    write(r, '.trash/Old idea.md', 'A ==b=={>>cc-cccc question: q?<<} c.\n');
    vaultBackup(r);
    const other = mkrepo();
    const run = (cwd, args) => { const p = spawnSync(process.execPath, [path.join(skill, 'doc-iterate.mjs'), ...args], { cwd, encoding: 'utf8' }); return { code: p.status, out: JSON.parse(p.stdout) }; };
    for (const cwd of [other.v, other.root]) {
      const f = run(cwd, ['find']);
      ok0(f, `find from ${cwd}`);
      assert.deepEqual(f.out.notes.map((n) => path.relative(r.v, n.path)), [path.join('Projects', 'Draft.md')], cwd);
    }
    for (const name of ['Draft', 'draft.md', 'Projects/Draft']) {
      const s = run(other.v, ['start', name]);
      ok0(s, `start ${name}`);
      assert.equal(s.out.path, 'Projects/Draft.md', name);
      ok0(run(other.v, ['finish', name, '--abandon']), `abandon ${name}`);
    }
    write(r, 'Draft.md', 'Top ==level=={>>cc-dddd question: q?<<}.\n');
    const both = run(r.v, ['start', 'Draft']);
    assert.equal(both.code, 2);
    assert.match(both.out.error, /Draft\.md.*Projects\/Draft\.md|Projects\/Draft\.md.*Draft\.md/s);
    const missing = run(r.v, ['start', 'Nope']);
    assert.equal(missing.code, 2);
    assert.match(missing.out.error, /no note named "Nope"/);
  }],
];

const version = spawnSync('git', ['--version'], { encoding: 'utf8' }).stdout.trim();
console.log(version);
if (!/^git version 2\.19\./.test(version)) console.log(`NOTE: this lab targets git 2.19.x; running on ${version}`);

let pass = 0, total = 0;
const failed = [];
const only = process.env.LAB_ONLY?.split(',');
for (const [id, name, fn] of checks.filter(([id]) => !only || only.includes(id))) {
  total++;
  try {
    await fn();
    pass++;
    console.log(`PASS ${id} ${name}`);
  } catch (e) {
    failed.push(id);
    console.log(`FAIL ${id} ${name} ${String(e?.message ?? e).split('\n').slice(0, 6).join(' | ')}`);
  }
}
total++;
const moved = repos.filter((r) => refsOf(r) !== r.refs);
if (moved.length) console.log(`FAIL G16 origin refs are unchanged after every test: changed in ${moved.map((r) => r.root).join(', ')}`);
else { pass++; console.log(`PASS G16 origin refs are unchanged after every test (${repos.length} repos)`); }
if (!process.env.KEEP_LAB) for (const r of repos) fs.rmSync(r.root, { recursive: true, force: true });
console.log(`RESULT ${pass}/${total}`);
process.exitCode = pass === total ? 0 : 1;
