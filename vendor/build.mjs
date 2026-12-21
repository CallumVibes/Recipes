/*
 * Bundles the app's runtime dependencies into vendor/, then points index.html
 * and the service worker at them.
 *
 * Run by .github/workflows/vendor.yml, which has the network access this
 * needs. Idempotent: safe to re-run on an already-vendored tree, which is how
 * you pick up a version bump.
 *
 *   node vendor/build.mjs          # bundle and rewrite
 *   node vendor/build.mjs --check  # verify the tree is vendored, change nothing
 *
 * Adapted from Pantry's, which did this first. Three differences, all of them
 * deliberate and all of them load-bearing:
 *
 *   1. Recipes needs useMemo; Pantry does not export it.
 *   2. Pantry folds QRCode into its main bundle. Recipes loads qrcode lazily
 *      and check-app pins that, so it gets a bundle of its own.
 *   3. Versions here are YYYY-MM-DD.N and live in TWO places that must agree
 *      -- window.__BUILD and CACHE_VERSION. Pantry has a single vN counter.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const CHECK = process.argv.includes('--check');
/* Rewriting is pure string work and needs no network, so it can be exercised
 * where bundling cannot be -- including on a machine with no npm access. */
const DRY = process.argv.includes('--dry-run');

// Pinned to what index.html imported from esm.sh. Change here, re-run, review.
const DEPS = {
  preact: '10.23.1',
  htm: '3.1.1',
  'nostr-tools': '2.10.4',
  '@noble/hashes': '1.4.0',
  qrcode: '1.5.4',
  jsqr: '1.4.0',
};
const ESBUILD = '0.24.0';

// Every name index.html pulls in at startup. If you add an import, add it
// here and to vendor/src/deps.entry.js, or verify() will catch it.
const NAMES = ['h', 'render', 'useState', 'useEffect', 'useRef', 'useMemo',
  'htm', 'SimplePool', 'finalizeEvent', 'getPublicKey', 'generateSecretKey',
  'nip19', 'nip44v2', 'sha256', 'bytesToHex', 'hexToBytes', 'utf8ToBytes'];

const VENDOR_IMPORT = `import { ${NAMES.join(', ')} } from './vendor/deps.js';`;

const read = (p) => readFileSync(join(root, p), 'utf8');
const write = (p, s) => writeFileSync(join(root, p), s);
const sh = (cmd, args) => execFileSync(cmd, args, { cwd: root, stdio: 'inherit' });

/* ---- 1. install and bundle --------------------------------------------- */
function bundle() {
  const specs = Object.entries(DEPS).map(([n, v]) => `${n}@${v}`);
  console.log('installing', specs.join(' '));
  sh('npm', ['install', '--no-save', '--no-audit', '--no-fund',
             ...specs, `esbuild@${ESBUILD}`]);

  mkdirSync(join(root, 'vendor'), { recursive: true });
  for (const entry of ['deps', 'qrcode', 'jsqr']) {
    console.log('bundling', entry);
    sh('npx', ['--no-install', 'esbuild', `vendor/src/${entry}.entry.js`,
      '--bundle', '--format=esm', '--platform=browser', '--target=es2020',
      '--minify', '--legal-comments=none',
      '--define:process.env.NODE_ENV="production"',
      `--outfile=vendor/${entry}.js`]);
  }
}

/* ---- 2. point index.html at the bundles -------------------------------- */
function rewriteIndex(src) {
  // Either state: the original esm.sh block, or an earlier vendored run.
  const esmBlock = /^import[^\n]*\bfrom\s*'https:\/\/esm\.sh\/[^\n]*\n(?:import[^\n]*\bfrom\s*'https:\/\/esm\.sh\/[^\n]*\n)*/m;
  const vendored = /^import \{[^}]*\} from '\.\/vendor\/deps\.js';\n/m;

  if (esmBlock.test(src)) src = src.replace(esmBlock, VENDOR_IMPORT + '\n');
  else if (vendored.test(src)) src = src.replace(vendored, VENDOR_IMPORT + '\n');
  else throw new Error('could not find the import block in index.html');

  // The two lazy ones keep their dynamic import(); only the URL changes.
  for (const [name, pat] of [
    ['qrcode', /import\('(?:https:\/\/esm\.sh\/qrcode@[^']*|\.\/vendor\/qrcode\.js)'\)/],
    ['jsqr',   /import\('(?:https:\/\/esm\.sh\/jsqr@[^']*|\.\/vendor\/jsqr\.js)'\)/],
  ]) {
    if (!pat.test(src)) throw new Error(`could not find the ${name} dynamic import`);
    src = src.replace(pat, `import('./vendor/${name}.js')`);
  }

  /* A quoted URL, not the bare word: index.html mentions esm.sh in prose,
   * and a guard that fires on its own documentation is a guard that has to
   * be disabled the first time someone writes a comment. */
  if (/['"]https:\/\/esm\.sh/.test(src))
    throw new Error('an esm.sh import survived the rewrite');
  return src;
}

/* ---- 3. precache deps, and bump both versions -------------------------- */
function rewriteSw(sw) {
  /* Only deps.js goes in the eager shell. qrcode and jsqr are same-origin
   * once vendored, so sw.js's cache-first branch stores them on first use --
   * they work offline from then on without costing every visitor 180 KB at
   * install, which is the whole reason they are loaded lazily. */
  const f = './vendor/deps.js';
  if (!sw.includes(`'${f}'`)) {
    sw = sw.replace(/(\n\s*)('\.\/index\.html',|'\.\/',)/, `$1'${f}',$1$2`);
    if (!sw.includes(`'${f}'`)) throw new Error(`could not add ${f} to the shell`);
  }
  return sw;
}

/* window.__BUILD and CACHE_VERSION must come out equal, or installed tablets
 * keep running the old shell. One function produces the string; both files
 * are rewritten from it, and verify() refuses to ship them out of step. */
function bumpVersions(html, sw) {
  const m = sw.match(/const CACHE_VERSION = '(\d{4}-\d{2}-\d{2})\.(\d+)';/);
  if (!m) throw new Error('could not find CACHE_VERSION');
  const next = `${new Date().toISOString().slice(0, 10)}.${Number(m[2]) + 1}`;
  console.log(`build ${m[1]}.${m[2]} -> ${next}`);

  const h = html.replace(/window\.__BUILD = '[^']*';/, `window.__BUILD = '${next}';`);
  const s = sw.replace(m[0], `const CACHE_VERSION = '${next}';`);
  if (!h.includes(next) || !s.includes(next)) throw new Error('version rewrite missed a file');
  return [h, s];
}

/* The inline module must still parse after the rewrite.
 *
 * This used to strip the import lines with a regex and hand the rest to
 * new Function, because new Function cannot parse import at all. The regex
 * was /^\s*import[\s\S]*?;\s*$/gm, which also matches a DYNAMIC
 * import('./vendor/qrcode.js') sitting at the start of a line and then eats
 * every line up to the next semicolon — deleting real code and failing on
 * the wreckage. It cost a CI run to find, and only after vendoring, because
 * before the rewrite that dynamic import was not at the start of its line.
 *
 * Write it out and let node parse it as a module instead. No stripping, so
 * nothing to get wrong, and static and dynamic imports are both just syntax.
 * --check parses without resolving, so ./vendor/deps.js need not exist. */
function parsesAsModule(html) {
  const m = html.match(/<script type="module">([\s\S]*?)<\/script>/);
  if (!m) throw new Error('could not find the inline module');
  const file = join(mkdtempSync(join(tmpdir(), 'vendor-')), 'module.mjs');
  writeFileSync(file, m[1]);
  try {
    execFileSync(process.execPath, ['--check', file], { stdio: 'pipe' });
  } catch (e) {
    throw new Error(`the inline module does not parse after the rewrite:\n${e.stderr}`);
  }
}

/* ---- 4. refuse to ship something obviously broken ---------------------- */
function verify() {
  for (const f of ['vendor/deps.js', 'vendor/qrcode.js', 'vendor/jsqr.js']) {
    if (!existsSync(join(root, f))) throw new Error(`${f} was not produced`);
    const b = read(f);
    if (b.length < 10_000) throw new Error(`${f} is suspiciously small (${b.length} B)`);
  }
  const deps = read('vendor/deps.js');
  for (const n of NAMES)
    if (!new RegExp(`\\b${n}\\b`).test(deps))
      throw new Error(`vendor/deps.js does not export ${n}`);

  const html = read('index.html');
  if (/['"]https:\/\/esm\.sh/.test(html))
    throw new Error('index.html still loads something from esm.sh');

  const build = html.match(/window\.__BUILD = '([^']*)';/);
  const cache = read('sw.js').match(/const CACHE_VERSION = '([^']*)';/);
  if (!build || !cache) throw new Error('could not read the versions back');
  if (build[1] !== cache[1])
    throw new Error(`__BUILD ${build[1]} != CACHE_VERSION ${cache[1]}`);

  parsesAsModule(html);
  console.log(`verified: bundles present, exports complete, versions agree (${build[1]})`);
}

if (CHECK) { verify(); process.exit(0); }

if (DRY) {
  const html = rewriteIndex(read('index.html'));
  const [h2, s2] = bumpVersions(html, rewriteSw(read('sw.js')));
  const imp = h2.match(/^import \{[^}]*\} from '\.\/vendor\/deps\.js';/m);
  console.log('import line :', imp ? imp[0].slice(0, 72) + '...' : 'MISSING');
  console.log('esm.sh left :', (h2.match(/esm\.sh/g) || []).length);
  console.log('qrcode lazy :', /import\('\.\/vendor\/qrcode\.js'\)/.test(h2));
  console.log('jsqr lazy   :', /import\('\.\/vendor\/jsqr\.js'\)/.test(h2));
  console.log('deps precached:', s2.includes("'./vendor/deps.js'"));
  console.log('__BUILD     :', h2.match(/window\.__BUILD = '([^']*)'/)[1]);
  console.log('CACHE_VERSION:', s2.match(/CACHE_VERSION = '([^']*)'/)[1]);
  parsesAsModule(h2);
  console.log('parses      : yes');
  process.exit(0);
}

bundle();
write('index.html', rewriteIndex(read('index.html')));
write('sw.js', rewriteSw(read('sw.js')));
const [html, sw] = bumpVersions(read('index.html'), read('sw.js'));
write('index.html', html);
write('sw.js', sw);
verify();
console.log('done -- review the diff');
