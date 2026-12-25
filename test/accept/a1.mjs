// A1 acceptance: a fixture vault for a live /doc-iterate run, and a scorer for its result. The research anchor uses the
// CriticMarkup form, the others the plain ==text== form.
// node test/accept/a1.mjs setup <dir> 1|2     node test/accept/a1.mjs score <dir> 1|2 <report.md>
// node test/accept/a1.mjs type <dir>   simulates the user typing while Claude plans (scored when A1_TYPED=1)
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from '../../skill/doc-iterate/ccformat.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const NOTE = 'Trips/Trip plan.md';
const LONG = 'It is a hotel that is located in a place that is quite close to the old town and also close to the river.';
const PASS1 = `---
tags: [plan]
---
# Trip plan

We will fly to Lisbon on ==May 3=={>>cc-q1a1 question: What day of the week is May 3, 2027?<<} and stay four nights.

The hotel is near the water. ==${LONG}=={>>cc-c1a1 comment: Make this sentence concise.<<}

Budget: $1,200 per person.

## Food

{==Pastéis de nata==}{>>cc-r1a1 research: Where did pastéis de nata originate? One or two lines.<<} are a must.

==Day trips=={>>cc-c2a1 comment: Change this to the other option we talked about.<<}: Sintra, Cascais.
`;

const [cmd, dir, pass, reportFile] = process.argv.slice(2);
const vault = path.resolve(dir ?? '');
const notePath = path.join(vault, NOTE);
const git = (...args) => {
  const r = spawnSync('git', args, { cwd: vault, encoding: 'utf8' });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')}: ${r.stderr}`);
  return r.stdout;
};
const backup = () => { git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', `vault backup: ${new Date().toISOString()}`); };
const read = () => fs.readFileSync(notePath, 'utf8').replace(/\r\n/g, '\n');
const write = (s) => fs.writeFileSync(notePath, s);

function setup() {
  if (pass === '1') {
    if (fs.existsSync(vault) && fs.readdirSync(vault).length && !fs.existsSync(notePath)) throw new Error(`${vault} holds files this script did not write: pass a new folder`);
    fs.rmSync(vault, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(notePath), { recursive: true });
    git('init', '-q');
    for (const [k, v] of [['core.autocrlf', 'true'], ['user.name', 'Vault User'], ['user.email', 'vault@example.invalid']]) git('config', k, v);
    const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts/install.mjs'), '--skill-only', '--skills', path.join(vault, '.claude', 'skills')], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    fs.writeFileSync(path.join(vault, 'Lisbon notes.md'), '# Lisbon notes\n\nPastéis de nata come from the Jerónimos Monastery in Belém, before 1820.\n');
    write(PASS1);
    backup();
    return;
  }
  let doc = read().replace('$1,200', '$1,500').replace(/^.*Day trips.*$/m, (line) => `${line} Book trains a day ahead.`);
  write(doc);
  backup();
  doc = read();
  const t = parse(doc).threads.find((x) => x.id === 'c2a1');
  if (t) doc = doc.slice(0, t.anchor.to) + '{>>cc-c2a1 comment: Swap Cascais for Óbidos.<<}' + doc.slice(t.anchor.to);
  else doc = doc.replace('Cascais', '==Cascais=={>>cc-c2a1 comment: Swap Cascais for Óbidos.<<}');
  doc = doc.replace('Sintra', '==Sintra=={>>cc-q2b2 question: Roughly how long is the train from Lisbon to Sintra?<<}');
  doc = doc.replace('four nights', 'five nights');
  write(doc);
}

function score() {
  const doc = read();
  const report = fs.readFileSync(reportFile, 'utf8');
  const parsed = parse(doc);
  const ids = new Set(parsed.threads.map((t) => t.id));
  const last = git('log', '-1', '--format=%B');
  const dirty = git('status', '--porcelain', '--', NOTE).trim();
  /** @type {[string, boolean][]} */
  const checks = [[`P${pass} committed with a Doc-Iterate-Blob trailer and the note clean`, /Doc-Iterate-Blob: [0-9a-f]{40}/.test(last) && dirty === '']];
  const rest = parsed.threads.reduceRight((s, t) => s.slice(0, t.anchor.from) + s.slice(t.anchor.to), doc);
  checks.push([`P${pass} no malformed markup and no == left outside an anchor`, parsed.malformed.length === 0 && !/==|<<\}/.test(rest)]);
  if (pass === '1') {
    checks.push(
      ['P1 q1a1 answered in chat (Monday), markup gone, text kept', !ids.has('q1a1') && doc.includes('Lisbon on May 3 and stay') && /monday/i.test(report)],
      ['P1 c1a1 rewritten shorter, markup gone', !ids.has('c1a1') && !doc.includes(LONG) && (() => { const m = /The hotel is near the water\. ([^\n]+)/.exec(doc); return !!m && m[1].length < LONG.length && m[1].length > 10; })()],
      ['P1 r1a1 research callout under Food, markup gone', !ids.has('r1a1') && /## Food[\s\S]*> \[!info\] Research:/.test(doc) && doc.includes('Pastéis de nata are a must.')],
      ['P1 c2a1 ambiguous comment gets a reply and waits', parsed.threads.some((t) => t.id === 'c2a1' && t.status === 'waiting')],
      ['P1 text outside threads untouched', doc.includes('Budget: $1,200 per person.') && doc.startsWith('---\ntags: [plan]\n---\n# Trip plan\n')],
      ...(process.env.A1_TYPED ? [['P1 typing during planning kept and committed', doc.includes('Book flights early.')]] : []),
    );
  } else {
    checks.push(
      ['P2 user edits survive ($1,500 backed up, five nights uncommitted)', doc.includes('Budget: $1,500 per person.') && doc.includes('five nights')],
      ['P2 the user\'s sentence in the c2a1 block survives its rewrite', doc.includes('Book trains a day ahead.')],
      ['P2 report names the user edits', /1,500/.test(report) && /five/i.test(report)],
      ['P2 q2b2 answered in chat, markup gone', !ids.has('q2b2') && /min/i.test(report) && doc.includes('Sintra')],
      ['P2 c2a1 follow-up applied (Óbidos), thread resolved', !ids.has('c2a1') && doc.includes('Óbidos')],
      ['P2 no threads left', parsed.threads.length === 0],
    );
  }
  let ok = 0;
  for (const [name, pass_] of checks) { console.log(`${pass_ ? 'PASS' : 'FAIL'} ${name}`); if (pass_) ok++; }
  console.log(`RESULT ${ok}/${checks.length}`);
  process.exitCode = ok === checks.length ? 0 : 1;
}

if (cmd === 'setup') setup();
else if (cmd === 'type') write(read().replace('per person.', 'per person. Book flights early.'));
else if (cmd === 'score') score();
else { console.error('usage: a1.mjs setup|score <dir> 1|2 [report.md]'); process.exitCode = 2; }
