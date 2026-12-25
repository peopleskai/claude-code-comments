import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = 'usage: node scripts/install.mjs --vault <path> [--skills <dir>] [--plugin-only | --skill-only]';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const die = (msg) => {
  console.error(`install: ${msg}`);
  process.exit(1);
};

let values;
try {
  ({ values } = parseArgs({ options: { vault: { type: 'string' }, skills: { type: 'string' }, 'plugin-only': { type: 'boolean' }, 'skill-only': { type: 'boolean' } } }));
} catch (e) {
  die(`${e.message}\n${USAGE}`);
}
if (!values.vault && !values['skill-only']) die(USAGE);
if (values['plugin-only'] && values['skill-only']) die(`--plugin-only and --skill-only exclude each other\n${USAGE}`);

/** Copies files, given relative to the repo root, into dir. */
const install = (files, dir) => {
  mkdirSync(dir, { recursive: true });
  for (const f of files) {
    const dest = path.join(dir, path.basename(f));
    copyFileSync(path.join(root, f), dest);
    console.log(`wrote ${dest}`);
  }
};

if (!values['skill-only']) {
  const vault = path.resolve(values.vault);
  if (!existsSync(path.join(vault, '.obsidian'))) die(`not an Obsidian vault (no .obsidian folder): ${vault}`);
  const files = ['plugin/dist/main.js', 'plugin/manifest.json', 'plugin/styles.css'];
  const missing = files.filter((f) => !existsSync(path.join(root, f)));
  if (missing.length) die(`missing ${missing.join(', ')}; run npm run build first`);
  const { id } = JSON.parse(readFileSync(path.join(root, 'plugin/manifest.json'), 'utf8'));
  install(files, path.join(vault, '.obsidian', 'plugins', id));
}

if (!values['plugin-only']) {
  const skills = path.resolve(values.skills ?? path.join(os.homedir(), '.claude', 'skills'));
  install(['SKILL.md', 'doc-iterate.mjs', 'ccformat.mjs', 'guard.mjs'].map((n) => `skill/doc-iterate/${n}`), path.join(skills, 'doc-iterate'));
}
