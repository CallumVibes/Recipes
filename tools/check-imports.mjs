/*
 * Does every import in this app resolve?
 *
 * Written after shipping two boot failures in a row. The first was a
 * ReferenceError — difficultyOf called from a recipe card and never added to
 * the import list. Ten test suites and 270 static rules passed on a page that
 * could not run, because every one of them checked that something was present
 * and none of them checked that nothing was missing.
 *
 * This walks the real module graph: every local file, every named import,
 * resolved against what that file actually exports. It is the check a bundler
 * would do for free and this app has no bundler.
 *
 * Run: node tools/check-imports.mjs
 */
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
let failures = 0;
const fail = (msg) => { failures += 1; console.log(`  FAIL  ${msg}`); };
const okline = (msg) => console.log(`  ok    ${msg}`);

/* Two levels of stripping, and the difference matters.
 *
 * Reading imports needs the comments gone but the strings intact — the module
 * path IS a string, and blanking it first made this tool find zero imports
 * and then report every export in the app as unreachable. Scanning for call
 * sites needs the strings gone too, so a name inside prose is never read as
 * code. */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ');
}
function strip(src) {
  return stripComments(src)
    .replace(/`(?:\\.|[^`\\])*`/g, '``')
    .replace(/'(?:\\.|[^'\\\n])*'/g, "''")
    .replace(/"(?:\\.|[^"\\\n])*"/g, '""');
}

function exportsOf(src) {
  const out = new Set();
  const code = stripComments(src);
  for (const m of code.matchAll(/export\s+(?:async\s+)?function\s+(\w+)/g)) out.add(m[1]);
  for (const m of code.matchAll(/export\s+(?:const|let|var|class)\s+(\w+)/g)) out.add(m[1]);
  // export { a, b as c }
  for (const m of code.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of m[1].split(',')) {
      const t = part.trim();
      if (!t) continue;
      const as = /\s+as\s+(\w+)$/.exec(t);
      out.add(as ? as[1] : t);
    }
  }
  if (/export\s+default\b/.test(code)) out.add('default');
  return out;
}

function importsOf(src) {
  const out = [];
  const code = stripComments(src);
  for (const m of code.matchAll(/import\s*\{([^}]*)\}\s*from\s*['"]([^'"]+)['"]/g)) {
    const names = m[1].split(',').map((x) => {
      const t = x.trim();
      if (!t) return null;
      const as = /^(\w+)\s+as\s+(\w+)$/.exec(t);
      return as ? { name: as[1], local: as[2] } : { name: t, local: t };
    }).filter(Boolean);
    out.push({ from: m[2], names });
  }
  return out;
}

/* index.html's module script, plus every .js that is part of the app. */
const files = ['index.html', ...readdirSync(root).filter((f) => f.endsWith('.js'))]
  .filter((f) => !/\.test\.js$/.test(f) && f !== 'check-app.js');

console.log('import graph');
let checked = 0;
for (const file of files) {
  const src = readFileSync(join(root, file), 'utf8');
  for (const imp of importsOf(src)) {
    if (!imp.from.startsWith('.')) continue;          // CDN, not ours to check
    const target = resolve(root, dirname(file), imp.from);
    if (!existsSync(target)) { fail(`${file} imports ${imp.from}, which does not exist`); continue; }
    const have = exportsOf(readFileSync(target, 'utf8'));
    for (const { name } of imp.names) {
      checked += 1;
      if (!have.has(name)) fail(`${file} imports ${name} from ${imp.from}, which does not export it`);
    }
  }
}
okline(`${checked} named imports across ${files.length} files all resolve`);

/* The other half of the same bug: a name used in index.html that no module
 * provides and the page never defines. */
const html = readFileSync(join(root, 'index.html'), 'utf8');
const htmlCode = strip(html);
const imported = new Set();
for (const imp of importsOf(html)) for (const { local } of imp.names) imported.add(local);
const declared = new Set();
for (const m of htmlCode.matchAll(/(?:function|const|let|var|class)\s+(\w+)/g)) declared.add(m[1]);

const ownExports = new Set();
for (const f of files.filter((x) => x.endsWith('.js'))) {
  for (const n of exportsOf(readFileSync(join(root, f), 'utf8'))) ownExports.add(n);
}
const unreachable = [];
for (const name of ownExports) {
  if (imported.has(name) || declared.has(name)) continue;
  if (new RegExp(`(?<![.\\w$])${name}\\s*\\(`).test(htmlCode)) unreachable.push(name);
}
if (unreachable.length) fail(`index.html calls ${unreachable.join(', ')} without importing them`);
else okline('nothing in the page calls a module export it did not import');

console.log(failures === 0 ? '\nPASS — the graph resolves' : `\nFAIL — ${failures} problem(s)`);
process.exit(failures === 0 ? 0 : 1);
