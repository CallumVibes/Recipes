/* Has our copy of Pantry's CRDT drifted from Pantry's?
 *
 *   node tools/check-pantry-drift.mjs <path to Pantry's index.html>
 *
 * CI fetches that file from Pantry's repo; by hand, point it at a local
 * checkout. It is not in run-tests.sh because it needs Pantry's source, and
 * that suite is meant to run offline in a second.
 *
 * This app writes to a shopping list Pantry owns, so the merge has to behave
 * exactly as Pantry's does. The code for that lives in three places: Pantry's
 * own index.html, our pantry.js, and test/pantry-crdt.js. Nothing has ever
 * compared the two copies against the real thing — pantry.test.js only
 * compares them with each other, so both can be wrong together.
 *
 * That is not hypothetical. When Pantry started capping the tombstone count
 * as well as their age, both copies here kept the old rule until the change
 * was written into them by hand, three times over.
 *
 * Declarations are compared with comments stripped and whitespace collapsed,
 * because the copies carry their own notes and that is fine. Anything else
 * differing is drift.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/* Every declaration the two copies share with Pantry. Adding one here is how
 * a newly vendored function gets watched. */
const SHARED = [
  'EMPTY_STATE', 'HISTORY_CAP', 'NOPRIO', 'TOMBSTONE_TTL_MS', 'TOMBSTONE_CAP',
  'randomHex', 'newClientId', 'newItemId', 'now', 'observe', 'reg',
  'mergeReg', 'mergeItem', 'observeItem', 'mergeHistory', 'mergeList',
  'addItem', 'setFields', 'setChecked', 'setQty', 'setName', 'setPrio',
  'removeItem', 'restoreItem', 'isUrgent',
  /* visibleItems is deliberately not watched, and not vendored. It sorts for
   * Pantry's screen — checked last, urgent first, then by aisle — and Recipes
   * never draws the shopping list. Copying it meant vendoring the category
   * system behind it for an order nothing here reads, and it drifted the
   * first time Pantry changed its sort. What is vendored is liveItems, which
   * is ours. Merge semantics are the contract; presentation is not. */
  'pruneTombstones', 'recentNames', 'forgetName', 'rememberName',
  'canonical', 'statesEqual', 'stateBytes', 'fitToCap', 'mergeSettings',
];

/* Names that differ on purpose. Pantry's cap is the only budget it has, so it
 * is simply MAX_PLAINTEXT_BYTES there; here the recipe cap owns that name and
 * the shopping-list one has to say which it is.
 *
 * Resyncing a drifted declaration pastes Pantry's text verbatim, which
 * silently undoes this substitution. Both times fitToCap drifted, that was
 * why. If a resync leaves it drifted on the cap name, this is the reason. */
const RENAMES = { MAX_PLAINTEXT_BYTES: 'PANTRY_MAX_PLAINTEXT_BYTES' };

const stripComments = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

/* A declaration runs to the point where the brackets it opened are closed
 * again, which is what a regex cannot do. Strings and comments are skipped so
 * a brace inside either does not end it early. */
function declarationAt(src, start) {
  /* The body opens at the first brace outside the parameter list. Taking the
   * first brace of any kind stops at the default in `(a = {}, b = {})`, and
   * the declaration then looks like a one-liner — which compares equal on
   * both sides and passes while hiding whatever follows. */
  let i = start, paren = 0, body = -1;
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === '(') paren++;
    else if (c === ')') paren--;
    else if (c === ';' && paren === 0) break;      // `const x = 40960;`
    else if (c === '{' && paren === 0) { body = i; break; }
  }
  if (body < 0) {
    const semi = src.indexOf(';', start);
    return semi < 0 ? null : src.slice(start, semi + 1);
  }
  i = body;
  let depth = 0;
  for (; i < src.length; i++) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '*') { i = src.indexOf('*/', i + 2) + 1; continue; }
    if (c === '/' && src[i + 1] === '/') { i = src.indexOf('\n', i); if (i < 0) break; continue; }
    if (c === '"' || c === "'" || c === '`') {
      const q = c;
      for (i++; i < src.length; i++) {
        if (src[i] === '\\') { i++; continue; }
        if (src[i] === q) break;
      }
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (!depth) return src.slice(start, i + 1); }
  }
  return null;
}

function extract(src, name) {
  const re = new RegExp(
    `^(?:export\\s+)?(?:function|const|let)\\s+${name}\\b`, 'm');
  const m = re.exec(src);
  if (!m) return null;
  const text = declarationAt(src, m.index);
  if (!text) return null;
  return stripComments(text).replace(/\s+/g, ' ').trim();
}

const pantryPath = process.argv[2];
if (!pantryPath) {
  console.error('usage: node tools/check-pantry-drift.mjs <path to Pantry index.html>');
  process.exit(2);
}
const theirs = readFileSync(pantryPath, 'utf8');
const copies = {
  'pantry.js': readFileSync(join(root, 'pantry.js'), 'utf8'),
  'test/pantry-crdt.js': readFileSync(join(root, 'test/pantry-crdt.js'), 'utf8'),
};

let drifted = 0, missing = 0, checked = 0;
const report = [];

for (const name of SHARED) {
  const mine = RENAMES[name] || name;
  const ref = extract(theirs, name);
  if (!ref) {
    report.push(`  GONE      ${name} — not found in Pantry; has it been renamed or removed?`);
    missing++;
    continue;
  }
  /* Apply every rename, not just this declaration's own: fitToCap keeps its
   * name but refers to the cap by one that differs. */
  let refNorm = ref;
  for (const [from, to] of Object.entries(RENAMES)) refNorm = refNorm.split(from).join(to);
  for (const [file, src] of Object.entries(copies)) {
    const got = extract(src, mine);
    checked++;
    if (got == null) { report.push(`  MISSING   ${mine} — not in ${file}`); missing++; continue; }
    if (got !== refNorm) {
      drifted++;
      report.push(`  DRIFTED   ${mine} in ${file}`);
      report.push(`            Pantry: ${refNorm.slice(0, 120)}`);
      report.push(`            ours:   ${got.slice(0, 120)}`);
    }
  }
}

/* Not a failure: Pantry is free to grow code this app has no use for. Worth
 * naming, though, so a new piece of shared behaviour is a decision rather
 * than something nobody noticed. */
const theirNames = [...theirs.matchAll(/^(?:export\s+)?(?:function|const)\s+([A-Za-z_$][\w$]*)/gm)]
  .map((m) => m[1]);
const crdtish = theirNames.filter((n) => /^(merge|prune|set|get|read|fit|state|items|recent|forget|remember)/.test(n));
const unwatched = [...new Set(crdtish)].filter((n) => !SHARED.includes(n));

console.log(`\nchecked ${checked} declarations across ${Object.keys(copies).length} copies`);
if (report.length) console.log('\n' + report.join('\n'));
if (unwatched.length) {
  console.log(`\n  note: Pantry also has ${unwatched.join(', ')} — not vendored here, not watched.`);
}
const bad = drifted + missing;
console.log(bad ? `\nFAIL — ${drifted} drifted, ${missing} missing\n` : '\nPASS — the copies match Pantry\n');
process.exit(bad ? 1 : 0);
