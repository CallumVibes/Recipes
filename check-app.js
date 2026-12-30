/* Static checks on index.html.  node check-app.js
 *
 * The module in index.html can't be imported under test — it pulls Preact and
 * nostr-tools from esm.sh — so nothing catches a reference to an action or a
 * component that doesn't exist until it's tapped on a tablet. These are the
 * cheap checks that would have caught exactly that.
 */
import { readFileSync, existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) pass++; else { fail++; console.log(`  FAIL  ${name}${extra ? `\n        ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

const html = readFileSync('index.html', 'utf8');
const body = html.match(/<script type="module">([\s\S]*?)<\/script>/)[1];

section('the module parses');
{
  const stripped = body.replace(/^import\s[\s\S]*?from\s*'(?:https:\/\/[^']+|\.\/[^']+)';$/gm, '');
  writeFileSync('/tmp/_check.mjs', stripped);
  let err = '';
  try { execFileSync(process.execPath, ['--check', '/tmp/_check.mjs'], { stdio: 'pipe' }); }
  catch (e) { err = String(e.stderr || e); }
  ok('syntax', !err, err.split('\n').slice(0, 3).join('\n        '));
}

section('local imports resolve');
{
  const locals = [...body.matchAll(/from '(\.\/[^']+)'/g)].map((m) => m[1]);
  ok('at least one local module is imported', locals.length > 0);
  for (const l of locals) ok(`${l} exists`, existsSync(l.replace(/^\.\//, '')));

  // Every local module the app imports must also be in the service worker's
  // shell list, or it is missing when the app is opened offline.
  // Comments stripped, as above: the comment explaining this names the call
  // it forbids, and a rule that reads prose fires on its own documentation.
  const sw = readFileSync('sw.js', 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  for (const l of locals) ok(`${l} is cached by the service worker`, sw.includes(`'${l}'`));
}

section('named imports exist in their module');
{
  for (const m of body.matchAll(/import\s*\{([^}]+)\}\s*from\s*'(\.\/[^']+)'/g)) {
    const file = m[2].replace(/^\.\//, '');
    const src = readFileSync(file, 'utf8');
    for (const raw of m[1].split(',')) {
      const name = raw.trim().split(/\s+as\s+/)[0].trim();
      if (!name) continue;
      const exported = new RegExp(`export\\s+(?:async\\s+)?(?:function|const|let|class)\\s+${name}\\b`).test(src)
        || new RegExp(`export\\s*\\{[^}]*\\b${name}\\b`).test(src);
      ok(`${file} exports ${name}`, exported);
    }
  }
}

section('every action referenced is defined');
{
  const used = new Set([...body.matchAll(/actions\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]));
  const block = body.slice(body.indexOf('const actions = {'));
  const defined = new Set([...block.matchAll(/^  ([A-Za-z_$][\w$]*):/gm)].map((m) => m[1]));
  const missing = [...used].filter((u) => !defined.has(u));
  ok('no action is referenced without being defined', missing.length === 0, missing.join(', '));
  ok('actions were actually found', defined.size > 5, `${defined.size} found`);
}

section('every component rendered is defined');
{
  const used = new Set([...body.matchAll(/<\$\{([A-Z][\w$]*)\}/g)].map((m) => m[1]));
  const defined = new Set([...body.matchAll(/^function ([A-Z][\w$]*)\(/gm)].map((m) => m[1]));
  const missing = [...used].filter((u) => !defined.has(u));
  ok('no component is rendered without being defined', missing.length === 0, missing.join(', '));
  ok('components were actually found', defined.size > 3, `${defined.size} found`);

  const unused = [...defined].filter((d) => !used.has(d) && d !== 'App');
  ok('no component is defined but never rendered', unused.length === 0, unused.join(', '));
}

section('screens are reachable and leavable');
{
  const screens = new Set([...body.matchAll(/screen === '(\w+)'/g)].map((m) => m[1]));
  const nav = readFileSync('nav.js', 'utf8');
  for (const s of screens) {
    ok(`nav.js knows how to leave "${s}"`, nav.includes(`'${s}'`), `add a case for '${s}' in nav.js`);
  }
}

/* Where the site is served from. Empty until a custom domain is set, and
 * several rules below change shape when it is. */
const cname = existsSync('CNAME') ? readFileSync('CNAME', 'utf8').trim() : '';

section('the manifest identifies this app, not the origin');
{
  /* Chrome keys an installed app on origin + id, so what a safe id looks like
   * depends entirely on whether the origin is shared.
   *
   * This rule used to require that the id NOT be "/". That was right while
   * the app lived at /Recipes/ on github.io, where "/" would have claimed the
   * whole shared origin and collided with every other PWA there carrying a
   * copied manifest. On its own domain that reasoning inverts: "/" is correct,
   * and it is what Pantry uses.
   *
   * So the rule is now the actual property — the id must match where the app
   * is served from — rather than one domain's answer to it. */
  const mf = JSON.parse(readFileSync('manifest.webmanifest', 'utf8'));
  ok('the manifest has an id', typeof mf.id === 'string' && mf.id.length > 0);
  ok('the id is a path', mf.id.startsWith('/') && mf.id.endsWith('/'), mf.id);
  ok(cname ? 'on its own domain the id is the root' : 'on a shared origin the id is a subpath',
    cname ? mf.id === '/' : mf.id !== '/',
    cname ? `CNAME ${cname}, id ${mf.id}` : `no CNAME, id ${mf.id}`);
  ok('start_url is relative, so it survives any subpath', mf.start_url === './');
  ok('scope is relative too', mf.scope === './');
  ok('the service worker does not let the HTTP cache answer a navigation',
    /fetch\(req,\s*\{\s*cache:\s*'no-store'/.test(readFileSync('sw.js', 'utf8')),
    'a PWA launch never does the cache-bypassing reload a pull-to-refresh does');
}

section('an installed PWA can actually get an update');
{
  // The failure this guards: the website showed the new layout while the
  // installed app kept running old code, because the browser was free to
  // answer the service-worker update check from its own HTTP cache and the
  // modules were served cache-first.
  const sw = readFileSync('sw.js', 'utf8');
  const build = (html.match(/window\.__BUILD = '([^']+)'/) || [])[1];
  const cacheV = (sw.match(/const CACHE_VERSION = '([^']+)'/) || [])[1];
  ok('index.html declares a BUILD', !!build, 'add `window.__BUILD = ...`');
  ok('sw.js declares a CACHE_VERSION', !!cacheV);
  ok('the two match, so a release busts the cache', build === cacheV, `${build} vs ${cacheV}`);
  ok('the build id is shown in diagnostics', /\$\{BUILD\}/.test(body));

  ok('the worker is registered at a URL carrying the build id',
    /register\(\s*`sw\.js\?v=\$\{window\.__BUILD\}`/.test(html),
    'a cached sw.js at a fixed URL hides a new worker from the browser');
  ok('the worker script is never served from the HTTP cache',
    /updateViaCache:\s*'none'/.test(html),
    "pass { updateViaCache: 'none' } to register()");
  ok('an update is checked for when the app comes to the foreground',
    /reg\.update\(\)/.test(html));
  ok('the app reloads when a new worker takes control',
    /controllerchange/.test(html));
  ok('there is a reload guard so it cannot loop', /reloading/.test(html));
  ok('a waiting worker can be told to take over',
    /SKIP_WAITING/.test(html) && /SKIP_WAITING/.test(sw));
  /* This rule used to say the opposite — that modules must refresh in the
   * background — and that was the bug, not the guard against it.
   *
   * Navigation was network-first while modules came from cache, so the first
   * load after every deploy ran a brand new index.html against the previous
   * generation of modules. Not a race: that is simply what happened, every
   * time. It stayed invisible until a page needed something the old modules
   * did not have, and then it read as "crdt.js does not provide an export
   * named difficultyOf" on a phone.
   *
   * Background-refreshing modules into the live cache was the same mistake
   * mirrored: it drops a new module into an old shell.
   *
   * So the shell is one generation, served whole, replaced only when a new
   * worker is applied. A new build is still noticed — the browser
   * revalidates sw.js itself, which is what the rules above are about. */
  ok('the page is served from the shell, not fetched past it',
    /if \(req\.mode === 'navigate'\)[\s\S]{0,420}?caches\.open\(SHELL\)/.test(sw),
    'a network-first page will outrun its own modules');
  ok('and our modules come from that same shell',
    /url\.origin === self\.location\.origin\) event\.respondWith\(cacheFirst\(req, SHELL\)\)/.test(sw));
  ok('nothing swaps a module underneath a running page',
    !/staleWhileRevalidate/.test(sw),
    'a module replaced mid-generation breaks the page the other way round');
  ok('the network is still the fallback for a first visit',
    /if \(hit\) return hit;[\s\S]{0,160}?await fetch\(req/.test(sw));
  ok('there is a manual escape hatch', /forceUpdate/.test(body));
}

section('the back button is wired to the hardware key');
{
  ok('a popstate listener exists', /addEventListener\('popstate'/.test(body));
  ok('it re-pushes so the window is never unloaded',
    /addEventListener\('popstate'[\s\S]{0,200}pushState/.test(body));
  ok('history is armed at boot', /armHistory/.test(body) && /boot\(\)\.then\(armHistory/.test(body));
}

section('a recipe with a picture still fits in one event');
{
  const num = (name) => {
    const m = new RegExp(`const ${name} = (\\d+)`).exec(html);
    return m ? Number(m[1]) : null;
  };
  const image = num('IMAGE_MAX_CHARS');
  const plain = num('MAX_PLAINTEXT_BYTES');
  const wire = num('MAX_WIRE_BYTES');
  ok('all three budgets are declared', image && plain && wire, JSON.stringify({ image, plain, wire }));

  /* A long recipe — twenty-five ingredients and twenty steps — is about
   * eight kilobytes of JSON. One of those plus the largest picture the app
   * will store has to stay inside the plaintext cap, or the two features
   * are fine alone and break together. */
  const LONG_RECIPE = 8000;
  ok('the biggest picture leaves room for the longest recipe',
    image + LONG_RECIPE <= plain, `${image} + ${LONG_RECIPE} > ${plain}`);

  /* The rule above is only true if IMAGE_MAX_CHARS really is the biggest
   * picture stored. It was not: recipeThumbnail accepted 1.3x the budget
   * when the ladder bottomed out, so the real ceiling was 39000 against a
   * 40000 cap, and a twelve-ingredient recipe with such a picture was 784
   * bytes over and could not sync. The rule read the constant; another line
   * set the ceiling.
   *
   * So check the function, not just the number. */
  const thumb = /async function recipeThumbnail\([\s\S]*?\n\}/.exec(html);
  ok('there is a thumbnail ladder', !!thumb);
  ok('and nothing in it accepts a multiple of the budget',
    !!thumb && !/IMAGE_MAX_CHARS\s*\*/.test(thumb[0]),
    'a multiplier here silently raises the real ceiling');

  /* Belt and braces: the editor must enforce the cap on the way in, because
   * no constant can cover an imported recipe or a pathological one. */
  ok('the editor fits a recipe to the cap before saving',
    /fitRecipeToCap\(next, c, measureRecipe, MAX_PLAINTEXT_BYTES\)/.test(html));
  ok('and says so when it had to drop the picture',
    /the picture was too large to sync/.test(html));

  /* Measuring and publishing must agree on the payload, or the editor can
   * pass a recipe the sync layer then refuses. One envelope, two callers. */
  ok('the published envelope is built in exactly one place',
    (html.match(/\{ v: 1, k: 'recipe', r \}/g) || []).length === 1);

  /* NIP-44's padding, as specified — not "round up to a power of two", which
   * is what this used to assume and is far more pessimistic than the real
   * thing. The next power of two sets the chunk size, and the plaintext is
   * padded up to a multiple of that chunk. Base64 then adds a third. The cap
   * has to leave the finished event under the 65536 limit common on relays. */
  const padTo = (n) => {
    if (n <= 32) return 32;
    const next = Math.pow(2, Math.floor(Math.log2(n - 1)) + 1);
    const chunk = next <= 256 ? 32 : next / 8;
    return chunk * (Math.floor((n - 1) / chunk) + 1);
  };
  const padded = 2 + padTo(plain);
  const onWire = Math.ceil((1 + 32 + padded + 32) / 3) * 4;
  ok('a full-size event clears the usual relay limit',
    onWire + 420 < 65536, `${onWire + 420} B on the wire`);
  ok('and the wire guard would catch it first', wire < 65536 - 420, String(wire));
}

section('nothing patches a draft behind the editor');
{
  /* The Edit component copies the draft into its own state and re-reads it
   * only when editing.id changes:
   *
   *   const [d, setD] = useState(editing);
   *   useEffect(() => { setD(editing); }, [editing.id]);
   *
   * So a store write that changes editing without changing its id never
   * reaches the object that gets saved. A fetched picture was written that
   * way and vanished on every import. Anything that needs to reach an
   * unsaved draft has to be picked up by saveDraft instead. */
  const patches = [...html.matchAll(/store\.set\(\{[^}]*editing:\s*\{\s*\.\.\./g)];
  ok('no store.set spreads the current editing draft', patches.length === 0,
    `${patches.length} found — saveDraft has to pick it up instead`);

  /* What matters is the dependency, not the shape of the body: the effect
   * that reloads the draft must still fire on the id alone. Pinning the
   * exact one-line form broke the moment the body grew a second statement,
   * while the property it stood for was untouched. */
  {
    const eff = /useEffect\(\(\) => \{[\s\S]*?setD\(editing\)[\s\S]*?\}, \[([^\]]*)\]\)/.exec(html);
    ok('the editor reloads the draft from an effect', !!eff);
    ok('and that effect depends on the id alone',
      !!eff && eff[1].trim() === 'editing.id', eff && eff[1]);
  }
}

section('the back button cannot escape before the app is ready');
{
  /* The sentinel has to be in the history stack before the user can press
   * anything. Arming it in boot().then(...) meant it waited on a relay
   * connection, and a back press in that window walked off the end of the
   * stack and blanked an installed PWA. */
  /* Comments stripped first: the one above this code in index.html names
   * the arrangement that failed, and a rule that matches prose about a bug
   * is a rule that fires on its own documentation. */
  const code = html.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  ok('armHistory is called synchronously, not only from a promise',
    /^armHistory\(\);$/m.test(code), 'it must run before boot, not after it');
  ok('and is not chained onto boot',
    !/boot\(\)\s*\.then\(\s*armHistory/.test(code),
    'that is the arrangement that failed');
  /* Arming must be idempotent, but never by reading history.state: that
   * belongs to the session history entry and survives a reload or a
   * restored app, while the stack does not. A guard written that way said
   * "already armed" on the second launch when nothing had been pushed, and
   * the first back press left the app. */
  ok('arming is idempotent through a flag of its own', /\blet armed = false;/.test(code));
  ok('and never decides that from history.state',
    !/if \(history\.state[\s\S]{0,60}\breturn\b/.test(code),
    'history.state outlives the stack it is supposed to describe');

  /* The invariant is the order inside the handler, not how close the two
   * lines happen to sit: the stack must be topped up before anything that
   * could throw, or a failure there leaves the app one press from exiting. */
  {
    const h = /addEventListener\('popstate'[\s\S]*?\n\}\);/.exec(code);
    ok('there is a popstate handler', !!h);
    const push = h ? h[0].indexOf('pushState') : -1;
    const back = h ? h[0].indexOf('actions.back()') : -1;
    ok('it re-pushes before handling the press', push > -1 && back > -1 && push < back,
      `pushState at ${push}, actions.back at ${back}`);
  }

  /* A thrown error used to leave a white window and nothing else. */
  ok('there is a last-resort error screen', /addEventListener\('error'/.test(html)
    && /addEventListener\('unhandledrejection'/.test(html));
  ok('and it does not depend on the module that may have failed',
    html.indexOf("addEventListener('error'") < html.indexOf('<script type="module">'),
    'it has to come first, in a plain script');
}

section('the service worker cannot cache a stale shell');
{
  /* A new shell cache filled through the HTTP cache can pick up whatever the
   * CDN edge still holds, which once left a device running a new index.html
   * against an old crdt.js. Every asset has to be fetched past that cache.
   *
   * Comments stripped: the comment in sw.js explaining this names the call it
   * forbids, and a rule that reads prose fires on its own documentation. */
  const sw = readFileSync('sw.js', 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  ok('install does not use cache.add', !/cache\.add\(/.test(sw),
    'cache.add goes through the HTTP cache');
  ok('it fetches with the build in the query', /v=\$\{encodeURIComponent\(CACHE_VERSION\)\}/.test(sw));
  ok('and bypasses the HTTP cache as well', /cache: 'reload'/.test(sw));
  ok('then stores under the clean url, so plain imports still hit it',
    /cache\.put\(url, res\)/.test(sw));
}

section('the header lays out the way it reads');
{
  /* The title was a bare <h1> carrying flex:1, which is what pushed the sync
   * status to the far end of the row. Wrapping it in a button for the cookbook
   * switcher left the flex on the inner element, where it does nothing: the
   * whole row bunched up to the left. It looked fine at desktop widths, which
   * is why only a phone screenshot caught it. Pin the grow on whatever lays
   * out in the header row, not on the text inside it. */
  /* Comments stripped: the note above names the properties this forbids
   * leaving off, and a rule that reads prose fires on its own documentation. */
  const code = html.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const sp = /\.hspacer \{[^}]*\}/.exec(code);
  ok('something in the header row grows', !!sp && /flex:\s*1/.test(sp[0]));
  const btn = /\.h1btn \{[^}]*\}/.exec(code);
  ok('the title may shrink below its text, so a long cookbook name truncates',
    !!btn && /min-width:\s*0/.test(btn[0]));

  /* The grow has to sit between the title group and the status, or the status
   * stops being pinned to the far end. Pin the order, not which element
   * carries it — it has already moved once. */
  const row = /<header>[\s\S]*?<\/header>/.exec(code);
  ok('the header markup is findable', !!row);
  ok('the grow comes after the title and before the status',
    !!row && row[0].indexOf('h1btn') < row[0].indexOf('hspacer')
      && row[0].indexOf('hspacer') < row[0].indexOf('statusbtn'));

  /* A dot coloured green beside the word "synced" beside a button reading
   * "Sync" said one thing three times, and the button opened diagnostics
   * without syncing anything. One control, and no verb it does not perform. */
  const hdr = /function Header\([\s\S]*?\n\}/.exec(code);
  ok('there is a header', !!hdr);
  ok('the status is one control, not a dot plus a label',
    !!hdr && !/<span class="pill">\$\{label\}<\/span>/.test(hdr[0]));
  ok('nothing in the header is labelled with a verb it does not do',
    !!hdr && !/>Sync</.test(hdr[0]),
    'the old Sync button called showDiag');
  ok('the healthy state is the dot alone, with no word to read',
    !!hdr && /cls === 'on' \? null :/.test(hdr[0]));
  ok('and the status control is reachable without sight of the colour',
    !!hdr && /aria-label=\$\{`Sync status/.test(hdr[0]));
}

section('writes to the shopping list stay inside the guest rules');
{
  /* This app is a guest in data Pantry owns. The rules were never "do not
   * write" — they are: write only what the user asked for, never heal a
   * behind peer, and never write before having read the list once. Adding and
   * ticking are both things the user asks for; deleting and renaming are not,
   * so they stay out.
   *
   * An earlier version of this rule pinned a read-only screen instead, which
   * was a design preference dressed up as an invariant. It passed happily
   * while the app grew a tick, which is exactly the failure a rule like this
   * is supposed to prevent.
   *
   * Comments stripped: the note above names the calls it forbids, and a rule
   * that reads prose fires on its own documentation. */
  const code2 = html.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  /* [^}] rather than [\s\S]*? — the lazy version starts at the file's FIRST
   * import and runs to pantry.js, so it swept crdt.js's exports in with it
   * and the rule failed on a name this import does not contain. */
  const imp = /import \{([^}]*)\} from '\.\/pantry\.js';/.exec(code2);
  ok('pantry.js is imported by name', !!imp);
  ok('nothing that deletes or renames an item is imported',
    !!imp && !/\b(removeItem|setName|forgetName|rememberName|pruneTombstones)\b/.test(imp[1]),
    imp ? imp[1].replace(/\s+/g, ' ').trim() : '');
  ok('and the raw register setter is not either, so every write is a named one',
    !!imp && !/\bsetFields\b/.test(imp[1]));

  /* A merge cannot tell a pruned item from an unseen one, so merging our
   * cache into a freshly pruned list resurrects every tombstone Pantry has
   * dropped. Nothing here drops one, so the list grows until it cannot be
   * published at all. Declining to undo Pantry's prune is not the same as
   * pruning, which stays Pantry's call. */
  ok('a dirty merge does not resurrect what Pantry pruned',
    /adoptPrunes\(state, pantryMerge\(state, this\.pantry\.state\)\)/.test(code2),
    'the dirty branch of _onPantry merges the cache back in raw');
  ok('and it keeps live items, so an unsent addition survives',
    /theirs\.items\[id\] \|\| !i\.deleted\.v/.test(code2));

  /* A recipe amount is the cook's; the list needs the shopper's. Sending
   * quantityLabel straight through put "3-4 tbsp" against butter. */
  ok('the list gets a shopping amount, not the recipe one',
    !/addToPantry\([^)]*quantityLabel/.test(code2),
    'quantityLabel goes to the shopping list unfiltered');
  ok('both add paths use shoppingQuantity',
    (code2.match(/addToPantry\(ing\.n, shoppingQuantity\(ing, factor\)\)/g) || []).length === 2);

  /* Both writes must refuse to publish before the list has been read once:
   * Pantry sends the whole list in one event, so writing from an empty cache
   * would leave the relay holding a list with everything else missing. */
  for (const fn of ['addToPantry', 'togglePantry']) {
    const at = code2.indexOf(`\n  ${fn}(`);
    ok(`${fn} exists`, at > -1);
    const body = at > -1 ? code2.slice(at, code2.indexOf('\n  }', at)) : '';
    ok(`${fn} refuses to write before the list has been read`,
      /if \(!this\.pantry\.seen && !this\.pantry\.checked\) return/.test(body));
  }

  ok('the mark comes from pantry.js, not a second set of rules',
    /listStatus/.test(code2) && !/listStatus\s*=\s*\(/.test(code2));
  ok('ticking goes through the vendored copy of Pantry’s own setter',
    /toggleTicked/.test(code2) && !/toggleTicked\s*=\s*\(/.test(code2));

  /* Healing is for this app's own recipes only. Republishing the shopping
   * list to correct a behind peer is Pantry's job, not ours. */
  const heal = /_heal[\s\S]{0,400}/.exec(code2);
  ok('healing never touches the shopping list',
    !heal || !/pantry/i.test(heal[0]));

  /* The mark is derived from what sync already holds. Fetched separately it
   * could disagree with the copy the write path edits. */
  ok('the mark reads the same state the writer uses',
    /shopping: sync \? \{ seen: sync\.pantry\.seen, state: sync\.pantry\.state \}/.test(code2));

  /* The link leaves the app, and its href comes from a settings event any
   * device on the key can write. */
  const link = /function PantryLink\([\s\S]*?\n\}/.exec(code2);
  ok('there is a link to Pantry', !!link);
  ok('its href is validated rather than used raw',
    !!link && /pantryAppUrl\(pantryUrl(, nsec)?\)/.test(link[0]));
  /* Without the key Pantry opens whichever household that device last used,
   * so a tap from this cookbook can land on another cookbook's shopping list. */
  ok('it carries the household key, so Pantry opens this cookbook\u2019s list',
    !!link && /pantryAppUrl\(pantryUrl, nsec\)/.test(link[0]));
  ok('both places that show the link pass the key',
    (code2.match(/<\$\{PantryLink\}/g) || []).length
      === (code2.match(/<\$\{PantryLink\} pantryUrl=\$\{[A-Za-z]+\} nsec=\$\{nsec\}/g) || []).length);
  ok('it opens away from the app, so it cannot replace the PWA window',
    !!link && /target="_blank"/.test(link[0]));
  ok('and hands the opened page no window.opener',
    !!link && /rel="noopener noreferrer"/.test(link[0]));
}

section('a save waits for one relay, not all of them');
{
  /* A relay that is down answers after its own socket timeout, so waiting for
   * every one of them put the slowest in charge of how long "syncing" lasted.
   * One relay holding the event is saved; the rest are redundancy.
   *
   * Comments stripped, as above: firstAck's own note names allSettled to
   * explain why it is gone, and a rule that reads prose fires on its own
   * documentation. */
  const code2 = html.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  ok('no publish waits on every relay', !/allSettled\(this\.pool\.publish/.test(code2),
    'a publish still gates on the slowest relay');
  ok('publishes go through firstAck', (code2.match(/firstAck\(this\.pool\.publish/g) || []).length === 3,
    'every one of the three publish sites should use it');
  ok('firstAck rejects only when all relays do',
    /Promise\.any\(pubs\)\.catch\(\(\) => \{ throw new Error\('all relays rejected'\); \}\)/.test(code2));
  ok('and it is bounded, so hung sockets cannot wedge a flush',
    /PUBLISH_ACK_MS/.test(code2) && /clearTimeout\(timer\)/.test(code2));
  ok('late rejections are absorbed', /pubs\.forEach\(\(p\) => p\.catch\(\(\) => \{\}\)\)/.test(code2));
  /* The relay tally is worth keeping; it just does not belong in front of the
   * user's save. */
  ok('the relay tally still reaches the log',
    (code2.match(/countOk\(rs\)/g) || []).length === 2);
}

section('the shopping list cap is the real cliff edge');
{
  /* NIP-44 pads to a multiple of a chunk — 8192 in this range — so the event
   * size does not grow smoothly: one byte over 40960 jumps a whole chunk and
   * the base64 payload goes from 54704 to 65628, past the 65536 limit a lot
   * of relays run. The cap has to BE that edge, and it is easy to "fix" a
   * too-large error by nudging it up, which would publish events that are
   * accepted locally and dropped by the relay. So compute it here.
   *
   * Pantry's own 48000 is on the wrong side of this and must not be copied. */
  const padded = (n) => {
    if (n <= 32) return 32;
    const next = 1 << (Math.floor(Math.log2(n - 1)) + 1);
    const chunk = next <= 256 ? 32 : next / 8;
    return chunk * (Math.floor((n - 1) / chunk) + 1);
  };
  const wire = (n) => Math.ceil((1 + 32 + 2 + padded(n) + 32) / 3) * 4;

  const code3 = html.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const m = /const MAX_PANTRY_PLAINTEXT_BYTES = (\d+);/.exec(code3);
  ok('the shopping list has a cap of its own', !!m);
  const cap = m ? Number(m[1]) : 0;
  ok('a full list still fits a 65536-byte relay', wire(cap) <= 65536,
    `${cap} B -> ${wire(cap)} B on the wire`);
  ok('and it is the largest size that does, not a round number below it',
    wire(cap + 1) > 65536,
    `${cap + 1} B -> ${wire(cap + 1)} B, so ${cap} is the edge`);
  ok('it is not Pantry’s 48000, which does not fit', cap !== 48000);

  ok('the list is measured against its own cap, not the recipe one',
    /encrypt\(this\.pantry\.state, MAX_PANTRY_PLAINTEXT_BYTES\)/.test(code3));

  /* The error used to be set on failure and cleared by nothing, so one
   * oversized publish left the header reading "error" for good. */
  ok('a successful list publish clears the error',
    /this\.stats\.pantryPublished\+\+;\s*\n\s*this\.status\(\{ error: '' \}\)/.test(code3));
}

section('the search belongs to the cookbook it was typed in');
{
  /* The search moved from List's own state into the store so the header can
   * say "3 of 24" and so it survives opening a recipe. That makes it outlive
   * a cookbook switch too, which would show a count of 0 over what looks like an
   * empty cookbook. Pin the reset on the switch, not just the field. */
  const code4 = html.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const at = code4.indexOf('async function useCookbook(');
  ok('useCookbook exists', at > -1);
  const body = at > -1 ? code4.slice(at, code4.indexOf('\n}', at)) : '';
  ok('switching cookbook clears the search', /query: ''/.test(body));
  ok('and the list it was filtering', /recipes: \[\]/.test(body));
}

section('an unreadable store is not mistaken for a new device');
{
  /* idb() answers undefined whether a record is missing or the database
   * never opened. For the cookbook list those two mean opposite things: "missing"
   * is a first run, and "could not open" is a browser that cleared its data
   * or refused the store. Falling through to setup on the second one asks
   * for a key and then writes a fresh cookbook list over whatever is still down
   * there, so the read has to report which happened and boot has to branch
   * on it.
   *
   * Comments stripped: the note above names the screens it forbids, and a
   * rule that reads prose fires on its own documentation. */
  const code5 = html.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  ok('there is a read that reports failure', /async function readMeta\(/.test(code5));
  ok('and it answers ok plus value, not just a value',
    /return \{ ok: true, value \}/.test(code5) && /return \{ ok: false/.test(code5));

  const at = code5.indexOf('async function boot()');
  ok('boot exists', at > -1);
  const body = at > -1 ? code5.slice(at, code5.indexOf('\n}\n', at)) : '';
  /* The stored key is still 'boxes'. Renaming it would have been a rename of
   * everyone's data, not of a word: a device whose list lives under the old
   * key would read nothing, land on setup, and be told to enter a key it
   * already has. The screen says cookbook; the record keeps its old name. */
  ok('boot reads the cookbooks through it', /readMeta\('boxes'\)/.test(body));
  ok('and does not read them through the forgiving one',
    !/getMeta\('boxes'\)/.test(body));
  ok('a failed read goes to the recovery screen',
    /if \(!cookbookRead\.ok\)[\s\S]{0,200}screen: 'recover'/.test(body));
  ok('and returns before anything can be written',
    /screen: 'recover'[\s\S]{0,200}return;/.test(body));

  /* The other half: the store opened and the cookbooks are genuinely gone. That
   * is only distinguishable from a first run by something kept outside
   * IndexedDB, which is what the breadcrumb is for. */
  ok('a device that had cookbooks is told so rather than shown setup',
    /everHadCookbooks\(\)[\s\S]{0,160}screen: 'recover'/.test(body));
  ok('the breadcrumb is set when cookbooks are saved',
    /if \(cookbooks\.length\) markHadCookbooks\(\)/.test(code5));
  ok('and it holds no key, only the fact there was one',
    /localStorage\.setItem\(HAD_COOKBOOKS, '1'\)/.test(code5));

  ok('the recovery screen exists', /function Recover\(/.test(code5));
  ok('and offers a reload before it offers to take a key',
    code5.indexOf('Reload and try again') < code5.indexOf('Enter a key instead'));
}

section('the two screens have one job each');
{
  /* Help moved to a sheet behind a "?" in the header, which is where Pantry
   * keeps its own. Two apps that sit beside each other should not make you
   * learn where help lives twice.
   *
   * What is left on the screen behind the status dot is the state of things:
   * your backup, and the numbers. */
  const diagAt = html.indexOf('function Diag(');
  ok('the status screen exists', diagAt > -1);
  const screen = diagAt > -1 ? html.slice(diagAt, html.indexOf('\n}\n', diagAt)) : '';

  const backup = screen.indexOf('<h4>Backup</h4>');
  const tech = screen.indexOf('<details class="card tech">');
  ok('backup comes first', backup > -1 && backup < tech);
  ok('then the technical disclosure', tech > -1);
  ok('which is shut until it is opened',
    !/<details class="card tech" open/.test(screen));
  ok('and the guide is no longer on it', !/class="card guide"/.test(screen));

  const helpAt = html.indexOf('function HelpSheet(');
  ok('there is a help sheet', helpAt > -1);
  const sheet = helpAt > -1 ? html.slice(helpAt, html.indexOf('\n}\n', helpAt)) : '';
  ok('reachable from the header rather than buried',
    /function Header\([\s\S]*?openHelp/.test(html));
  ok('it holds the Pantry toggle', /setShowPantryLink/.test(sheet));
  ok('and the credit line', /help-credit/.test(sheet));

  /* Shipped once as "byCallum": htm drops a newline between the text and the
   * link, so the space has to sit on the same line as both. */
  ok('there is a space before the name',
    /by <a href=\$\{PROFILE_URL\}/.test(sheet));
}

section('the tip addresses are the ones Pantry uses');
{
  /* Pinned by value on purpose. These are payment addresses: a typo sends
   * someone's money to nobody, or to somebody else, and nothing else in the
   * app would notice. Copied from Pantry's source rather than read off a
   * screenshot, and a change to either should be deliberate enough to come
   * with a change here. */
  ok('the lightning address is unchanged',
    /const LIGHTNING_ADDRESS = 'cal@cake\.cash';/.test(html));
  ok('the on-chain address is unchanged',
    /const ONCHAIN_ADDRESS = 'bc1qhnvyhlkznnswsptf6vdxuynvszgj8ksx3hy5jg';/.test(html));

  /* And used by name, so there is one copy of each to get wrong. */
  const code6 = html.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  ok('the lightning address appears once, as a constant',
    (code6.match(/cal@cake\.cash/g) || []).length === 1);
  ok('and the on-chain address once',
    (code6.match(/bc1q[a-z0-9]+/g) || []).length === 1);
  ok('the credit links out of the app safely',
    /PROFILE_URL[\s\S]{0,120}rel="noopener noreferrer"/.test(code6));

}

section('photographed pages go up together');
{
  /* A cookbook recipe routinely runs over a spread. The pages have to reach
   * the model in one request: sent one at a time they come back as two half
   * recipes, and nothing downstream could join them — the second page has no
   * title and no ingredients, so it would not even look like a failure.
   *
   * Comments stripped: the note above names what it forbids. */
  const code7 = html.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  ok('pages are collected before anything is sent', /photoPages: \[\]/.test(code7));
  ok('adding a page does not call the model',
    /addPhotoPage[\s\S]{0,600}?\n  \},/.test(code7)
      && !/addPhotoPage[\s\S]{0,600}?visionRequest/.test(code7));
  ok('the whole set is sent in one request',
    /visionRequest\(photoPages, visionModel\)/.test(code7));
  ok('and cleared once it lands, so the next recipe starts empty',
    /visionBusy: false, photoPages: \[\]/.test(code7));

  /* The cap lives in vision.js with the budget reasoning; the screen has to
   * respect it rather than keep its own number. */
  ok('the screen uses the shared cap', /photoPages\.length < MAX_PAGES/.test(code7));
  ok('and does not invent one of its own',
    !/photoPages\.length < [0-9]/.test(code7));

  /* Order is the thing you cannot check from thumbnails alone if they are
   * not numbered: a continuation page read first puts method before
   * ingredients. */
  ok('each page is numbered on screen', /class="num">\$\{i \+ 1\}/.test(code7));
  ok('and can be removed individually', /dropPhotoPage\(i\)/.test(code7));

  /* The picture of the dish is deliberately not one of the pages. Sending it
   * would spend image tokens on a photograph with no text and invite the
   * model to describe a cake it cannot read, and a page of ingredients makes
   * a poor thumbnail in the other direction. */
  ok('the dish photo is held apart from the pages', /dishPhoto: ''/.test(code7));
  ok('and is not sent to the model',
    !/visionRequest\([^)]*dishPhoto/.test(code7));
  ok('it reaches the draft through the parking slot the link import uses',
    /if \(dishPhoto\) pendingPicture = \{ id: draft\.id, dataUrl: dishPhoto \}/.test(code7));
  /* Anchored on the success path, not just on the string: the same pair
   * appears in clearPhotoPages, and the first version of this rule matched
   * there and passed while the import kept the photo for the next recipe. */
  ok('and is cleared with the pages once it lands',
    /visionBusy: false, photoPages: \[\], dishPhoto: ''/.test(code7));
  ok('starting again drops it too',
    /clearPhotoPages: \(\) => store\.set\(\{ photoPages: \[\], dishPhoto: ''/.test(code7));

  /* It is compressed when picked, not at save: "it will not fit" is worth
   * hearing while you still have the book open. */
  ok('the dish photo goes through the same ladder as the editor\u2019s',
    /setDishPhoto[\s\S]{0,400}?recipeThumbnail\(file\)/.test(code7));

  /* A parked picture used to appear only after Save, because the editor
   * seeded its state from the saved recipe alone. */
  ok('the editor shows a parked picture before it is saved',
    /const \[pic, setPic\] = useState\(parked\)/.test(code7));
}

section('changing a recipe happens in the editor');
{
  /* The view screen had its own Retake / Choose another / Remove row, on the
   * reasoning that a picture of the dinner you just made should go straight
   * through without opening the editor. In practice it sat under every
   * recipe you merely opened to read, three buttons wide, offering to
   * replace a picture nobody was editing. The editor has the same controls
   * and is where changing a recipe already happens.
   *
   * The two actions behind it went with it rather than being left for
   * something to call later: nothing else used them. */
  const vAt = html.indexOf('function View(');
  ok('the view screen exists', vAt > -1);
  const view = vAt > -1 ? html.slice(vAt, html.indexOf('\nfunction ', vAt + 10)) : '';
  ok('it takes no file input', !/<input type="file"/.test(view));
  ok('and offers no way to change the picture',
    !/setRecipeImage|clearRecipeImage|picrow/.test(view));

  /* The editor still does both, or this moved the feature rather than the
   * buttons. */
  const eAt = html.indexOf('function Edit(');
  const editor = eAt > -1 ? html.slice(eAt, html.indexOf('\nfunction ', eAt + 10)) : '';
  ok('the editor can add a picture', /<input type="file"/.test(editor));
  ok('and remove one', /dropPic/.test(editor));

  /* Edit moved to the top of the recipe, and must stay reachable for the
   * recipe that needs it most: one with no ingredients and no steps, where
   * both of the blocks it used to sit beside render nothing at all. */
  ok('the recipe has an Edit button', /class="ghost editbtn"/.test(view));
  const topAt = view.indexOf('class="toprow"');
  const ingAt = view.indexOf('${ings.length');
  ok('it is in the top card', topAt > -1 && topAt < view.indexOf('class="auto-cols"'));
  ok('and outside the ingredients test, so an empty recipe can still be opened',
    topAt > -1 && topAt < ingAt);
  ok('Start cooking no longer shares a row with it',
    !/Start cooking<\/button>[\s\S]{0,120}editbtn/.test(view));
}

section('a new screen starts at the top of itself');
{
  /* Screens swap by state rather than by navigation, so the browser never
   * scrolls for us. Opening a recipe from halfway down a long list arrived
   * still scrolled to where the list was, which on a short recipe is the
   * bottom of the page.
   *
   * The list restores its own position on mount — that is deliberate, so you
   * do not lose your place looking something up — so the reset has to skip
   * it or the two effects fight.
   *
   * Comments stripped: the note above names what it requires. */
  const code8 = html.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

  ok('something scrolls a new screen to the top',
    /window\.scrollTo\(0, 0\)/.test(code8));
  ok('and it leaves the list alone',
    /if \(s\.screen !== 'list'\) window\.scrollTo\(0, 0\)/.test(code8));
  ok('the list still restores where it was',
    /if \(listScroll\) window\.scrollTo\(0, listScroll\)/.test(code8));

  /* Opening a second recipe from the first remounts nothing, so the screen
   * name alone is not enough to notice the change. */
  const m = /\}, \[s\.screen([^\]]*)\]\);/.exec(code8);
  ok('the reset notices a change of recipe too', !!m && /s\.viewing/.test(m[1]),
    m ? m[0] : 'no deps found');
}

section('sharing a cookbook in person');
{
  /* Showing a code is the whole feature; a scanner is not. Whoever you are
   * sharing with does not have the app yet, so they cannot scan from inside
   * it — they use their phone's own camera, and the link already joins and
   * offers the install. */
  const code9 = html.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const sh = /function ShareSheet\([\s\S]*?\n\}/.exec(code9);
  ok('there is a share sheet', !!sh);
  ok('it draws a code from the share link', !!sh && /toDataURL\(url/.test(sh[0]));
  ok('and the link is the one the rest of the app uses',
    !!sh && /useState\(shareLink\)/.test(sh[0]));
  ok('it still offers the link itself', !!sh && /copyLink\(\)/.test(sh[0]));

  /* Imported at module level, a dependency that fails to load would take the
   * whole app down instead of one picture.
   *
   * The rule is laziness, not where it is loaded from. It used to name the
   * esm.sh URL, which would have failed the moment vendor/build.mjs rewrote
   * the import to ./vendor/qrcode.js — pinning the current answer rather
   * than the property it was there to protect. Either source satisfies it;
   * a static import of either does not. */
  ok('qrcode is loaded lazily, not at the top of the module',
    /import\('(?:https:\/\/esm\.sh\/qrcode@[^']*|\.\/vendor\/qrcode\.js)'\)/.test(code9));
  ok('and nothing imports it statically',
    !/^import .*qrcode/m.test(code9));
  ok('a failure to draw it says so rather than hanging on a blank square',
    !!sh && /qrFailed/.test(sh[0]));

  /* What is on screen is the key. Saying so is the point, not decoration. */
  ok('the sheet says what scanning it gives away',
    !!sh && /read and change every recipe/.test(sh[0]));

  /* The other half. Argued against at first on the grounds that a joiner has
   * no app to scan with — which misses them being sent the app address and
   * arriving at setup with a code in front of them and nothing to point. */
  const sc = /function ScanSheet\([\s\S]*?\n\}/.exec(code9);
  ok('there is a scanner', !!sc);
  ok('reachable from the first screen someone lands on',
    /function Setup\([\s\S]*?openScan/.test(code9));
  // Lazy is the rule; the source is not. See the qrcode rule above.
  ok('jsqr is lazy too',
    /import\('(?:https:\/\/esm\.sh\/jsqr@[^']*|\.\/vendor\/jsqr\.js)'\)/.test(code9)
      && !/^import .*jsqr/m.test(code9));

  /* Three things that are easy to leave out and only hurt on a real phone. */
  ok('the camera is released when the sheet closes',
    !!sc && /stream\.getTracks\(\)\.forEach\(\(t\) => t\.stop\(\)\)/.test(sc[0]));
  ok('decoding is throttled rather than run every frame',
    !!sc && /ts - last > \d+/.test(sc[0]));
  ok('a refused camera says what to do instead',
    !!sc && /NotAllowedError/.test(sc[0]));

  /* A code that reads but does not join must not close the sheet on a key
   * that was never adopted, so joinWith has to report rather than assume. */
  ok('joining reports whether it worked',
    /joinWith: async \(text\) => \{[\s\S]*?return true;[\s\S]*?return false;/.test(code9));
  ok('and the scanner keeps going when it did not',
    !!sc && /if \(ok\) \{ onClose\(\); return; \}/.test(sc[0]));
}

section('a share link arrives as something readable');
{
  /* A 60-character random string with nothing around it reads as something to
   * be wary of, and that reaction is about framing rather than length — a
   * shorter key looks exactly as alarming. So: a card in the chat app, and a
   * sentence in front of the link. */
  const head = html.slice(0, html.indexOf('</head>'));
  for (const p of ['og:title', 'og:description', 'og:url', 'og:image', 'og:type']) {
    ok(`${p} is set`, new RegExp(`property="${p}" content="[^"]+"`).test(head));
  }
  ok('the page is not still named after the harness it started as',
    !/<title>[^<]*harness/i.test(head));

  /* Absolute, because scrapers vary on resolving relative URLs — which makes
   * them the thing a move to another domain has to change. Failing here is
   * the reminder. */
  const origin = (p) => {
    const m = new RegExp(`property="${p}" content="(https?://[^/]+)`).exec(head);
    return m && m[1];
  };
  ok('og:url and og:image are absolute', !!origin('og:url') && !!origin('og:image'));
  ok('and point at the same place, so a half-done move is caught',
    origin('og:url') === origin('og:image'));

  /* And at the domain the site is actually served from. Absolute tags are
   * the one thing a domain move silently leaves behind: the card goes on
   * working, pointing at the old address, and nothing errors. */
  if (cname) {
    ok('the share card points at the domain in CNAME',
      origin('og:url') === `https://${cname}`, `${origin('og:url')} vs ${cname}`);
  }

  const code10 = html.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  ok('sharing offers a sentence, not only a bare link',
    /navigator\.share\(\{[\s\S]{0,160}text:/.test(code10));
  ok('and still works where the system sheet does not exist',
    /navigator\.share\b[\s\S]{0,400}clipboard\.writeText/.test(code10));
  ok('a cancelled share is not reported as a failure',
    /includes\('Abort'\)/.test(code10));
}

section('stored names survived the rename');
{
  /* "Box" became "cookbook" everywhere a person can read it, and in the code
   * so the two agree. Four names did not move, because they are not words —
   * they are where the data already is. Changing any of them would send
   * every device that has one to the setup screen to be asked for a key it
   * is already holding. */
  ok('the IndexedDB store is still boxes', /createObjectStore\('boxes'\)/.test(html));
  ok('snapshots are still read from it', /idb\('boxes', 'readonly'/.test(html));
  ok('the list of cookbooks is still saved under boxes',
    /setMeta\('boxes', /.test(html));
  ok('and the active one under activeBoxId',
    /setMeta\('activeBoxId', /.test(html) && /getMeta\('activeBoxId'\)/.test(html));
  ok('the eviction breadcrumb keeps its key',
    /'recipes-had-boxes'/.test(html));

  /* And nothing user-facing kept the old word. */
  const visible = (html.match(/>[^<>{}]*\bboxe?s?\b[^<>{}]*</gi) || [])
    .filter((t) => !/box-shadow|box-sizing|checkbox/i.test(t));
  ok('no screen still says box', visible.length === 0, visible.slice(0, 3).join(' | '));
}

section('the stylesheet refers only to things that exist');
{
  /* Two bugs, both silent, both already made once.
   *
   * A colour: `color: var(--bg)` where the palette has no --bg. The
   * declaration is dropped, the text inherits --ink, and a selected button
   * renders black on black. There is a comment in index.html recording this
   * happening before — recorded as prose, never as a rule, so it happened
   * again the next time someone typed --bg from memory.
   *
   * And a keyword: renaming "box" to "cookbook" across the app replaced
   * `box-sizing: border-box` with `border-cookbook`, and `-webkit-box` with
   * `-webkit-cookbook`. The global border-box reset stopped applying, so
   * every padded element was wider than intended, and the line clamping on
   * recipe cards stopped working and clipped text mid-word instead.
   *
   * CSS fails silently by design: an unknown property or value is skipped,
   * not reported. Nothing but a rule like this will catch either. */
  const style = html.match(/<style>([\s\S]*?)<\/style>/);
  ok('there is a stylesheet', !!style);
  const css = (style ? style[1] : '').replace(/\/\*[\s\S]*?\*\//g, ' ');

  /* Declared in the stylesheet, or set inline on an element — .noshot takes
   * its hue that way, from the recipe title. Both count. */
  const declared = new Set([...html.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
  const used = new Set([...css.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]));
  const undeclared = [...used].filter((v) => !declared.has(v));
  ok('every custom property used is declared', undeclared.length === 0, undeclared.join(' '));

  /* "cookbook" is this app's word for a collection of recipes. It is not a
   * CSS keyword and can never legitimately appear in one, so its presence
   * in a declaration means a rename went somewhere it should not have. */
  const inCss = [...css.matchAll(/^[^{}]*\b(cookbook)\b[^{}]*$/gim)]
    .map((m) => m[0].trim()).filter((l) => l.includes(':'));
  ok('no CSS declaration contains the word cookbook', inCss.length === 0, inCss.join(' | '));

  /* The two the rename actually broke, named so a regression says which. */
  ok('the global border-box reset is intact', /box-sizing:\s*border-box/.test(css));
  ok('line clamping still has its display and orient',
    (css.match(/display:\s*-webkit-box\b/g) || []).length
      === (css.match(/-webkit-line-clamp/g) || []).length);
}

section('nothing leaves this device in the clear');
{
  /* The promise the app makes is that a cookbook is readable only by someone
   * holding its nsec. That rests on one property: every event published
   * carries ciphertext in content and nothing identifying in tags.
   *
   * It is pinned here rather than trusted because it fails silently and
   * permanently. A publish path that forgot to encrypt would sync perfectly,
   * look right on every device, and put the household's recipes on a public
   * relay in plain text — and events already sent cannot be recalled.
   *
   * Comments are stripped first: this exact section describes encryption at
   * length and must not be able to satisfy its own rule. */
  const code = html.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/^\s*\/\/.*$/gm, ' ');

  const templates = code.match(/\{\s*kind: KIND,[\s\S]{0,400}?\}/g) || [];
  ok('every published event was found', templates.length === 3, `${templates.length} templates`);

  const unencrypted = templates.filter((t) => !/content,|content: content\b/.test(t));
  ok('every one of them publishes ciphertext', unencrypted.length === 0,
    unencrypted.map((t) => t.slice(0, 60)).join(' | '));

  /* And the ciphertext has to come from the cipher, not from a variable that
   * merely shares its name. Each publish takes content out of an encrypt(). */
  const encrypts = (code.match(/this\.cipher\.encrypt\(/g) || []).length;
  ok('each publish path encrypts', encrypts === templates.length, `${encrypts} calls`);

  /* Tags are not encrypted by NIP-44 and never can be, so what goes in them
   * is the whole of what a relay operator can read. One tag, one hash. */
  const tags = [...code.matchAll(/tags: \[([^\n]*)\]/g)].map((m) => m[1]);
  ok('the only tag on any event is d', tags.every((t) => /^\['d', [^\]]+\]$/.test(t)),
    tags.join(' | '));
  ok('and the d tag is derived, never a title',
    /const deriveDTag = \(pubkey, name\) =>\s*bytesToHex\(sha256\(/.test(html));

  /* Self-encryption: the conversation key is this key to itself, so there is
   * no second party who can read it. */
  ok('the cipher keys to itself',
    /getConversationKey\(sk, pubkey\)/.test(code));

  /* The worker proves membership without being able to read anything. If it
   * ever stored the key itself, a proxy operator could read every cookbook
   * that used it. */
  ok('the proxy secret is a hash of the key, not the key',
    /digest\('SHA-256', enc\.encode\(`recipes-proxy-auth\/v1\/\$\{secretKeyHex\}`\)\)/
      .test(readFileSync('vision.js', 'utf8')));

  /* A key in a query string reaches the server, its logs and its referrers.
   * In a fragment it never leaves the browser. Both links that carry one
   * must use the fragment. */
  ok('the share link puts the key in the fragment',
    /shareLink = \(\) => `\$\{location\.origin\}\$\{location\.pathname\}#k=/.test(html));
  ok('and so does the hand-off to Pantry',
    /u\.hash = frag\.toString\(\);/.test(readFileSync('pantry.js', 'utf8')));
  ok('no key is ever put in a query string',
    !/[?&]k=\$\{/.test(code), 'found ?k= built with a template');
}

section('the list does not flash an empty cookbook on the way in');
{
  /* The boot used to switch to the list screen and then await the snapshot,
   * so a cold open painted "No recipes yet" over a cookbook of twenty-eight
   * and replaced it when IndexedDB answered. On a kitchen tablet that gap is
   * long enough to read, and it looks exactly like the data is gone — next
   * to a user who has already had that scare once, it is worth pinning.
   *
   * start() resolves on the cached read and does not await the network, so
   * waiting for it costs nothing offline. */
  const boot = html.slice(html.indexOf('await sync.start();'));
  ok('the list is shown only after the snapshot is read',
    /await sync\.start\(\);[\s\S]{0,600}?store\.set\(\{ screen: 'list' \}\)/.test(boot));
  ok('and nothing shows it before that',
    !/persisted, screen: 'list' \}/.test(html));

  /* Switching cookbook empties the list and loads another, which is the same
   * flash by another route. */
  ok('switching cookbook goes back to loading, not to an empty list',
    /recipes: \[\], diag: null, screen: 'loading'/.test(html));

  /* And there is no count row at all. It restated what the list shows, and
   * the version that appeared only while filtering shoved the list down on
   * every chip tap — a strip that comes and goes is worse than one that
   * stays. The total is in the search placeholder, the rest is on the
   * chips, and nothing on this screen appears or disappears as you tap. */
  ok('there is no count row', !/class="rcount"/.test(html));
  /* Including in the fixture, which kept rendering "24 recipes" after the
   * row was deleted — the third time it has drifted from the component. */
  ok('and none in the preview fixture',
    !/class="rcount"/.test(readFileSync('tools/preview.js', 'utf8')));
  ok('which draws the chips instead',
    /const chips = \(active = ''[^)]*\) =>/.test(readFileSync('tools/preview.js', 'utf8')));
  /* The total lives on the All chip and nowhere else. It was briefly in the
   * placeholder too, which pushed the useful words off the end of the field
   * on a phone — "Search 29 recipes by name, meal, tag or ingr…". */
  ok('the placeholder says what you can search by, not how many',
    /placeholder="Search by name, meal, tag or ingredient"/.test(html));
  ok('and the total is on the All chip',
    />All <span class="n">\$\{chipCount\(''\)\}<\/span>/.test(html));
}

section('a course is chosen before a recipe is saved');
{
  /* The chips could only sort what the tags and the title gave away, which
   * is nothing for a recipe typed by hand. Asking once, in the editor, is
   * the fix for the cause rather than better guessing. */
  ok('the editor offers the courses', /aria-label="Course"/.test(html));
  ok('built from the same list the chips use', /\$\{COURSES\.map\(\(c\) => \{/.test(html));
  ok('they toggle rather than replace, so a recipe can be two',
    /if \(on\) next\.delete\(c\.key\); else next\.add\(c\.key\);/.test(html));
  ok('Save is refused until one is picked', /disabled=\$\{!courseSet\.size\}/.test(html));
  ok('and says why rather than just going grey',
    /Pick at least one, so it shows up when you filter/.test(html));
  ok('what is saved is validated, not taken as typed',
    /course: asCourses\(draft\.course\)/.test(html));

  /* Prefilled from the tags or the title, so confirming is the usual case
   * and answering is the exception. Unsorted is not a button, so it must
   * never be preselected. */
  ok('a new recipe starts from the guess', /course: guessCourse\(/.test(html));
  ok('and an unplaceable one starts empty rather than Unsorted',
    /c\[0\] === UNSORTED \? '' : c\.join\(','\)/.test(html));
}

section('favourites rise inside a course, not in the whole cookbook');
{
  /* A favourite is only relevant in context. A starred breakfast at the top
   * of the whole list is in the way of looking for dinner, and the top of
   * an unfiltered cookbook becomes a breakfast, a pudding and a main
   * together — not a useful group. Inside Mains they share a context and
   * the order answers a question the list is already asking. */
  ok('the plain list does not float favourites',
    !/favourite.*\? 1 : 0.*favourite/.test(html.replace(/\n/g, ' ')));
  ok('the float is applied only with a course on', /if \(course\) \{/.test(html));
  ok('and it reorders the kept list, not the whole cookbook',
    /favouritesFirst\(kept\)/.test(html));
}

section('a cookbook is stored one recipe at a time');
{
  /* It used to be one record holding every recipe, so an edit rewrote the
   * collection and a cold start rewrote it once per arriving event — a sync
   * of twenty-nine recipes wrote the whole cookbook twenty-nine times. Fine
   * for a small box, wrong for one that fills up over years. */
  ok('an edit writes one recipe and the head',
    /_persistRecipe\(next\.id\)/.test(html) && /_persistRecipe\(incoming\.id\)/.test(html));
  ok('and the head no longer carries the recipes',
    /_persist\(\) \{\s*saveHead\(this\.cookbookId, \{\s*at: this\.at/.test(html)
      && !/saveHead\([^)]*cookbook: this\.cookbook/.test(html));

  /* Reading a cookbook must not read the others. There may be several on a
   * device and the point of this change is that they get large. */
  ok('recipes are read by key range, not by filtering the store',
    /IDBKeyRange\.bound\(lo, hi\)/.test(html));

  /* The migration's safety is entirely in its order: every recipe stored
   * before the old blob is cleared, so an interruption loses nothing. */
  const mig = /async function migrateSnapshot[\s\S]*?\n\}/.exec(html);
  ok('there is a migration', !!mig);
  ok('it writes the recipes before it rewrites the head',
    !!mig && mig[0].indexOf('saveRecipeRecord') < mig[0].indexOf('saveHead'));
  ok('and the loader can read a half-migrated cookbook',
    /assembleCookbook\(records, snap\?\.cookbook\)/.test(html));

  /* The schema bump must not drop what v1 stored. */
  ok('the upgrade only adds stores, never replaces them',
    /if \(!d\.objectStoreNames\.contains\('boxes'\)\)/.test(html)
      && /if \(!d\.objectStoreNames\.contains\('recipes'\)\)/.test(html));
  ok('and the database version went up', /indexedDB\.open\(DBN, 2\)/.test(html));

  ok('removing a cookbook clears its recipes', /dropCookbookRecords\(/.test(html));

  /* Recipes with no head is not a shape we write, but it is what a crash
   * between the two writes leaves, and the recipes are the part worth
   * keeping — a lost dirty set costs a republish, a skipped cookbook looks
   * like the recipes are gone. */
  ok('a cookbook loads from records even with no head',
    /if \(snap \|\| records\.length\)/.test(html));
}

section('the list reads each picture once');
{
  /* imageOf validates the whole data URL, so a picture is tens of thousands
   * of characters walked per call. The card used to call it twice — once to
   * ask whether there was one, once for the src — with a third pass for
   * anyPictures. It is read once, into the row memo, alongside the other
   * per-recipe work that is already kept off the keystroke path. */
  ok('the picture is read in the row memo', /shot: imageOf\(r\),/.test(html));
  ok('and the card uses that, not another call',
    /\{ r, ingredients, steps, hard, shot \}/.test(html)
      && /src=\$\{shot\}/.test(html));
  ok('anyPictures reads the same row, not the recipe again',
    /rows\.some\(\(x\) => x\.shot\)/.test(html));
  ok('and the detail view reads its picture once too',
    /const hero = imageOf\(recipe\);/.test(html) && /src=\$\{hero\}/.test(html));

  /* Nothing in the list should call it per render any more. */
  const list = html.slice(html.indexOf('function List('), html.indexOf('function View('));
  ok('no imageOf call survives in the list render',
    !/imageOf\(/.test(list.replace(/shot: imageOf\(r\),/, '')));
}

section('the favourites star');
{
  /* Appears only once more than one recipe is starred. With a single star
   * the sort has already put it at the top, so the control would save no
   * scrolling whatsoever. */
  ok('it has a threshold', /const FAV_FROM = 2;/.test(html));
  ok('and is drawn only above it', /const showFav = favCount >= FAV_FROM;/.test(html));

  /* A toggle, not another chip: the courses are mutually exclusive and this
   * has to combine with them, or "favourite mains" cannot be asked for. */
  ok('it combines with the course rather than replacing it',
    /const onlyFav = showFav && fav;/.test(html));
  ok('and the course filter is untouched by it',
    /narrow\(recipes, q, course, onlyFav\)/.test(html));

  /* The same stranding trap as a stale chip: unstar everything and the
   * control vanishes, so the filter must go off with it or the list has
   * quietly lost recipes with nothing on screen to explain why. */
  ok('the filter cannot outlive the control that set it',
    /showFav && fav/.test(html));
  ok('it clears on a cookbook switch', /query: '', meal: '', fav: false/.test(html));
  ok('and the empty state clears it too', /actions\.setFav\(false\)/.test(html));
}

section('the course chips cannot strand a recipe');
{
  /* Chips filter the list, so every way they can hide something permanently
   * is a bug that looks like a missing recipe. Three of them: */

  // A chip that no longer exists must not leave the list filtered to nothing.
  ok('an unknown chip falls back to showing everything',
    /chips\.some\(\(c\) => c\.key === meal\) \? meal : ''/.test(html));

  // The chip must not survive a cookbook switch, as the search query once did.
  ok('switching cookbook clears the chip', /viewing: null, query: '', meal: ''/.test(html));

  // And the empty state has to offer a way out of both filters at once,
  // or a chip plus a search is a corner with no exit.
  ok('the empty state clears the search and the chip',
    /setQ\(''\); actions\.setMeal\(''\);/.test(html));

  /* Each chip counts what it would show, against whatever the search has
   * already left — so the numbers follow as you type rather than claiming
   * the whole cookbook. */
  ok('a chip counts what it would show',
    /const chipCount = \(key\) => narrow\(recipes, q, key, onlyFav\)\.length/.test(html));
  ok('counted after the search and the star, not before them',
    /narrow\(recipes, q, key, onlyFav\)/.test(html) && !/narrow\(recipes, '', key/.test(html));
  ok('and the list itself is narrowed the same way',
    /const kept = narrow\(recipes, q, course, onlyFav\)/.test(html));

  /* A chip that would show nothing is disabled rather than removed, or the
   * row reshuffles under your thumb while you are typing. */
  ok('an empty chip is disabled, not dropped', /disabled=\$\{n === 0\}/.test(html));

  /* One row, scrolling sideways. Wrapped, a cookbook with every course in it
   * pushes the first card off a phone screen. */
  ok('the chip row scrolls rather than wraps',
    /\.chips \{[^}]*overflow-x:auto/.test(html) && !/\.chips \{[^}]*flex-wrap/.test(html));
}

section('every difficulty is drawn, Easy included');
{
  /* Easy was hidden for a day, on the reasoning that most recipes in a real
   * cookbook are easy and a badge on every card is a stamp rather than
   * information.
   *
   * Wrong, for a reason only the rendered list showed: the right-hand column
   * is reserved whatever happens, so hiding Easy saved no room and left a
   * hole beside every neighbour that had a label. A gap where the other
   * cards carry a word reads as something that failed to load.
   *
   * The lesson is about the rules, not the badge: this is the second time
   * in two days a decision about the stylesheet could not be judged from the
   * source, and both times the screenshot settled it in one look. */
  ok('the card draws the badge at every level',
    !/hard\.level === 1 \? null/.test(html));
  ok('and the pips fill to the level',
    /n <= hard\.level \? 'on' : ''/.test(html));
  ok('and the word is there beside them',
    /<span class="pips"[\s\S]{0,160}\$\{hard\.label\}/.test(html));

  /* The fixture has to agree, or the preview renders a list the app cannot
   * produce — it hard-coded Medium on every card once already. */
  const pv = readFileSync('tools/preview.js', 'utf8');
  ok('the fixture builds its badge from a level',
    /const badge = \(level[^)]*\) =>/.test(pv));
  ok('and draws one for Easy too',
    !/if \(!level \|\| level === 1\) return '';/.test(pv));
}

section('a difficulty you pick is a difficulty that gets saved');
{
  /* The failure this guards is a control that renders, highlights on tap,
   * and is dropped on the way to the recipe — the form looks right and the
   * card never changes. Four links in that chain, each pinned by what it
   * must carry rather than by how it is written.
   *
   * Pin the chain, not the widget: the row could become a <select> or a
   * slider tomorrow and every rule here should still hold. */
  ok('the editor can set a level',
    /difficulty: String\(i \+ 1\)/.test(html));
  ok('and can put it back to Auto',
    /difficulty: ''/.test(html));
  ok('what is saved comes from the draft, not from the count',
    /difficulty: asLevel\(draft\.difficulty\)/.test(html));
  ok('and reopening the editor shows what was saved',
    /difficulty: asLevel\(r\.difficulty\?\.v\)/.test(html));

  /* The Auto button is one word. It used to read "Auto — Easy", naming the
   * level counting had arrived at, and the first person to see it asked what
   * it meant — two settings in one label. What Auto decided belongs on the
   * card, not in the button offering it. */
  ok('the Auto button carries no computed level',
    />Auto<\/button>/.test(html));
}

section('everything the page calls, the page can reach');
{
  /* This file is a static audit of index.html and it let a ReferenceError
   * ship. difficultyOf was added to crdt.js, called from a recipe card, and
   * never added to the import list — every rule here passed, every suite
   * passed, and the app would not boot.
   *
   * Nothing caught it because nothing was looking. Rules that check for the
   * presence of things cannot see an absence nobody named. So: read what the
   * local modules export, and require that anything index.html calls by one
   * of those names is actually imported from the module that has it. */
  const localImports = {};
  for (const m of html.matchAll(/import \{([^}]*)\} from '\.\/([\w.-]+\.js)';/g)) {
    const names = m[1].split(',').map((x) => x.trim().split(/\s+as\s+/)[0].trim()).filter(Boolean);
    localImports[m[2]] = new Set(names);
  }
  ok('the local module imports were found', Object.keys(localImports).length >= 3);

  const missing = [];
  for (const file of Object.keys(localImports)) {
    let src = '';
    try { src = readFileSync(file, 'utf8'); } catch { continue; }
    const exported = new Set();
    for (const e of src.matchAll(/^export (?:async )?function (\w+)/gm)) exported.add(e[1]);
    for (const e of src.matchAll(/^export const (\w+)/gm)) exported.add(e[1]);
    for (const name of exported) {
      if (localImports[file].has(name)) continue;
      // Imported under another name from this module? Then it is reachable.
      if (new RegExp(`\\b${name} as \\w+`).test(html)) continue;
      // Defined in the page itself under the same name? Also reachable.
      if (new RegExp(`(?:function|const|let|var|class) ${name}\\b`).test(html)) continue;
      // Not preceded by a dot: Date.now() is not a call to crdt's now().
      if (new RegExp(`(?<![.\\w$])${name}\\s*\\(`).test(html)) missing.push(`${name} (${file})`);
    }
  }
  ok('nothing is called that was never imported', missing.length === 0, missing.join(', '));
}

section('suggesting a dinner');
{
  const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const app = strip(html);
  const lib = strip(readFileSync('crdt.js', 'utf8'));

  /* Three bad suggestions are worse than no button, and the one documented
   * failure of this design was a pool the user had not chosen. Pin that the
   * pool is filtered by course, wherever that filtering ends up living. */
  ok('the dinner pool is restricted by course', /function mains[\s\S]{0,400}?coursesOf/.test(lib));
  ok('the suggester draws from the tested pool', /dinnerPool\(/.test(app));
  ok('the picking is the tested function, not an ad-hoc shuffle',
    /pickThree\(/.test(app) && !/Math\.random\(\)\s*\*\s*(pool|mains)/.test(app));

  /* Snooze affects suggestions only. A recipe that quietly stopped appearing
   * in the list or in search would be state with no way out. */
  /* Read the two function bodies, not the file: dinnerPool legitimately
   * mentions both visibleRecipes and isSnoozed a line apart, and a looser
   * match fired on that. */
  const body = (name) => {
    const m = lib.match(new RegExp(`export function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`));
    return m ? m[0] : '';
  };
  ok('visibleRecipes exists to be checked', !!body('visibleRecipes'));
  ok('snooze does not reach the visible list', !/[sS]nooz/.test(body('visibleRecipes')));
  ok('snooze does not reach the search', !/[sS]nooz/.test(body('filterRecipes')));
  ok('a snooze is reversible from the recipe', /unsnooze/.test(app) && /snoozebar/.test(app));

  /* The shopping list records what was bought, not what is in the cupboard,
   * so the app must never claim a recipe is cookable tonight. */
  ok('nothing claims a recipe can be made',
    !/you can make|can make (this|it) (tonight|now)|everything you need/i.test(app));

  /* A field absent from RECIPE_FIELDS is a field that never syncs. */
  ok('the snooze field is replicated', /RECIPE_FIELDS = \[[^\]]*'snoozedUntil'/.test(lib));
  ok('the snooze field is validated', /COERCE = \{[^}]*snoozedUntil/.test(lib));
}

section('staples');
{
  const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const app = strip(html);
  const lib = strip(readFileSync('crdt.js', 'utf8'));

  /* Derived from the cookbook, not asked for: setup cost is what kills these
   * features, and the app already knows which ingredients recur. */
  ok('the staples list is derived from the recipes', /function suggestedStaples/.test(lib));
  ok('the screen uses the derived list', /suggestedStaples\(/.test(app));
  /* tidyName, so the names agree with the shopping list by construction —
   * the same normaliser addIngredientToList runs. */
  ok('staples are normalised the way the list is', /suggestedStaples\(recipes, tidyName\)/.test(app));

  /* Writing to Pantry's list is a guest action: adds only, through the one
   * path, never a direct write, a delete or a rename. */
  const add = app.match(/addStaplesToList:[\s\S]*?\n  \},/);
  ok('the staples action exists', !!add);
  if (add) {
    ok('staples reach the list through the add path', /sync\.addToPantry\(/.test(add[0]));
    ok('staples never delete or rename on the list',
      !/removeItem|renameItem|setFields|\.state\s*=/.test(add[0]), add[0].slice(0, 200));
  }

  /* A staple is a standing fact, never a stock level: the app cannot know
   * how much is left and must not imply it does. */
  ok('nothing claims to know what is in the cupboard',
    !/in stock|you have \d|in the cupboard\b(?![^.]*cannot)/i.test(app));
}

section('sending one recipe');
{
  const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const app = strip(html);

  /* The cookbook's Share screen hands over a link carrying the secret key.
   * Sending one recipe goes to people outside the household, so it must hand
   * over words and nothing else. Pin the absence, narrowly: the body of the
   * action that does the sending, not the file, which is full of legitimate
   * links. */
  const body = app.match(/sendRecipeText:[\s\S]*?\n  \},/);
  ok('the recipe-sending action exists', !!body);
  if (body) {
    ok('sending a recipe never attaches a url', !/\burl\b/.test(body[0]), body[0].slice(0, 200));
    ok('sending a recipe never reaches for the share link', !/shareLink/.test(body[0]));
    ok('sending a recipe never reaches for a key', !/nsec|sk\b|identity/.test(body[0]));
  }
  ok('the share text is built by the tested function', /recipeShareText\(/.test(app));
}

section('offline reliability');
{
  /* Comments stripped: each rule below forbids something its own comment has
   * to name, and an unstripped rule fires on its own documentation. */
  const strip = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const sw = strip(readFileSync('sw.js', 'utf8'));
  const app = strip(html);

  /* A cached IndexedDB handle outlives the connection on iOS, so a save after
   * the tab was backgrounded went nowhere. Pin the recovery, not the shape of
   * it: the handle must be dropped somewhere, and a transaction must be able
   * to run again afterwards. */
  ok('a closed database drops the cached handle', /onclose\s*=/.test(app) && /_db = null/.test(app));
  ok('a failed open is not remembered', (app.match(/_db = null/g) || []).length >= 2);
  /* The bug was counting a write as done on request success while the
   * transaction went on to abort. Pin the commit, not the helper's name. */
  ok('a write waits for the transaction to commit', /oncomplete\s*=/.test(app));
  ok('an aborted transaction is a failure', /onabort\s*=/.test(app));

  /* A half-downloaded version used to take over and then delete the only
   * working copy. Pin that something is awaited all-or-nothing before
   * skipWaiting — allSettled alone cannot fail an install. */
  ok('the service worker has a required set', /REQUIRED_ASSETS/.test(sw));
  ok('the required set is all-or-nothing', /Promise\.all\(/.test(sw));
  for (const need of ['./index.html', './vendor/deps.js']) {
    ok(`${need} is required, not optional`,
      new RegExp(`REQUIRED_ASSETS[\\s\\S]*?'${need.replace(/[.\/]/g, '\\$&')}'[\\s\\S]*?\\]`).test(sw));
  }

  /* Loaded on demand, so cacheFirst only ever cached it after first use — and
   * activate wipes that cache on every version bump, which took QR sharing
   * offline one release later. */
  ok('vendor/qrcode.js is in the shell', sw.includes("'./vendor/qrcode.js'"));

  /* "syncing" with no network is a claim about something that cannot be
   * happening. Whatever carries it, offline has to be tested before pending. */
  const label = app.match(/const label = status\.[^;]+;/);
  ok('the status label is honest offline', !!label
    && label[0].indexOf('online') < label[0].indexOf('pending'),
    label ? label[0] : 'no status label found');
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
