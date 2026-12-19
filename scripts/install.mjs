// install: copy the built plugin and the /doc-iterate skill into an Obsidian vault. Builds nothing, deletes nothing.
// usage: node scripts/install.mjs --vault <path> [--plugin-only | --skill-only]
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const USAGE = 'usage: node scripts/install.mjs --vault <path> [--plugin-only | --skill-only]';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const die = (msg) => {
  console.error(`install: ${msg}`);
  process.exit(1);
};

let values;
try {
  ({ values } = parseArgs({ options: { vault: { type: 'string' }, 'plugin-only': { type: 'boolean' }, 'skill-only': { type: 'boolean' } } }));
} catch (e) {
  die(`${e.message}\n${USAGE}`);
}
if (!values.vault) die(USAGE);
if (values['plugin-only'] && values['skill-only']) die(`--plugin-only and --skill-only exclude each other\n${USAGE}`);
const vault = path.resolve(values.vault);
if (!existsSync(vault) || !statSync(vault).isDirectory()) die(`no such folder: ${vault}`);

const read = (rel) => {
  const b = readFileSync(path.join(root, rel));
  return b[0] === 0xef && b[1] === 0xbb && b[2] === 0xbf ? b.subarray(3) : b;
};
const write = (dest, bytes) => {
  mkdirSync(path.dirname(dest), { recursive: true });
  writeFileSync(dest, bytes);
  console.log(`wrote ${dest}`);
};

if (!values['skill-only']) {
  if (!existsSync(path.join(vault, '.obsidian'))) die(`not an Obsidian vault (no .obsidian folder): ${vault}`);
  const files = ['plugin/dist/main.js', 'plugin/manifest.json', 'plugin/styles.css'];
  const missing = files.filter((f) => !existsSync(path.join(root, f)));
  if (missing.length) die(`missing ${missing.join(', ')}; run npm run build first`);
  const bytes = files.map(read);
  const dir = path.join(vault, '.obsidian', 'plugins', JSON.parse(bytes[1].toString('utf8')).id);
  files.forEach((f, i) => write(path.join(dir, path.basename(f)), bytes[i]));
}

if (!values['plugin-only']) {
  const names = ['SKILL.md', 'doc-iterate.mjs', 'ccformat.mjs', 'guard.mjs'].filter((n) => existsSync(path.join(root, 'skill/doc-iterate', n)));
  if (!names.length) die('no skill files in skill/doc-iterate');
  for (const n of names) write(path.join(vault, 'AI Context', 'skills', 'doc-iterate', n), read(`skill/doc-iterate/${n}`));
}
