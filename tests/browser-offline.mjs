/*
 * Offline behaviour, in a real browser.
 *
 * Pantry failed in a supermarket with no signal and was fixed in its PR #19.
 * Recipes shares the shape of that code, so these reproduce the same failures
 * here before anything is changed:
 *
 *   1. iOS drops an installed app's IndexedDB connection in the background.
 *      The dead handle is kept forever, so later saves fail silently.
 *   2. The same dropped connection in readMeta() must never read as
 *      "no cookbooks" and send someone to the setup screen on top of their
 *      own data.
 *   3. A half-downloaded update must not replace a working offline copy.
 *   4. Sharing must work offline — qrcode.js is loaded on demand.
 *   5. With no signal: open, read, cook, edit, reopen. The edit survives and
 *      the sync label does not claim to be syncing.
 *
 * Driven over CDP rather than Playwright: see cdp.mjs.
 */
import { createServer } from 'node:http';
import { readFileSync, existsSync } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch } from './cdp.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png' };

let mode = 'ok';     // ok | offline | partial
let swSuffix = '';   // changes sw.js bytes so the browser sees an update

const server = createServer((req, res) => {
  const path = decodeURIComponent(req.url.split('?')[0]);
  // 'offline' destroys the socket: no network at all, for the page AND the
  // service worker, which is a separate target with its own connection.
  if (mode === 'offline') { res.socket?.destroy(); return; }
  const name = path === '/' ? 'index.html' : path.replace(/^\//, '');
  // 'partial' answers only sw.js, so an update downloads a broken shell.
  if (mode === 'partial' && name !== 'sw.js') { res.writeHead(503); return res.end(); }
  const file = join(root, name);
  if (!file.startsWith(root) || !existsSync(file)) { res.writeHead(404); return res.end(); }
  let body = readFileSync(file);
  if (name === 'index.html') {
    body = body.toString().replace(/const DEFAULT_RELAYS = \[[^\]]*\]/,
      "const DEFAULT_RELAYS = ['ws://127.0.0.1:9']");
  }
  if (name === 'sw.js' && swSuffix) {
    body = body.toString().replace(/(CACHE_VERSION = '[^']*)'/, `$1${swSuffix}'`);
  }
  res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream',
    'cache-control': 'no-store' });
  res.end(body);
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const origin = `http://127.0.0.1:${server.address().port}`;

const browser = await launch();
let failed = 0;

const booted = (pg) => pg.waitFor('the app to mount',
  () => window.__booted === true && !document.querySelector('.boot'), { timeout: 30000 });

const onList = (pg) => pg.waitFor('the recipe list',
  () => !!document.querySelector('.statusbtn') && !!document.querySelector('.fab'));

/** A device with the worker installed and one cookbook started. */
async function device() {
  mode = 'ok'; swSuffix = '';
  const pg = await browser.newPage();
  await pg.goto(origin + '/');
  await booted(pg);
  await pg.waitFor('the service worker to control the page',
    () => !!navigator.serviceWorker.controller, { timeout: 30000 });
  await pg.waitFor('the first-run screen',
    () => [...document.querySelectorAll('a')]
      .some((x) => /recipes only/i.test(x.textContent)), { timeout: 20000 });
  /* First run offers to connect a Pantry list first; this is the "recipes
   * only" path, which is the one a fresh phone takes when there is nothing
   * to paste. */
  await pg.evaluate(() => [...document.querySelectorAll('a')]
    .find((x) => /recipes only/i.test(x.textContent)).click());
  await onList(pg);
  return pg;
}

/** Add a recipe through the editor, as a person would. */
/* `full` adds ingredients and steps. A recipe with no steps has no "Start
 * cooking" button, so anything that walks into cook mode needs one. */

async function addRecipe(pg, title, { full = false, course = '', ingredients = '' } = {}) {
  await pg.evaluate(() => document.querySelector('.fab').click());
  await pg.waitFor('the editor', () => !!document.querySelector('[aria-label="Course"]'));
  await setField(pg, 'input[placeholder="Tomato and red lentil soup"]', title);
  if (ingredients) await setField(pg, 'textarea[placeholder^="2 tbsp olive oil"]', ingredients);
  if (full) {
    await setField(pg, 'textarea[placeholder^="2 tbsp olive oil"]', '1 onion, diced\n200g red lentils');
    await setField(pg, 'textarea[placeholder^="Heat the oil"]', 'Soften the onion.\nAdd the lentils.\nSimmer 25 minutes.');
  }
  await pg.evaluate((want) => {
    const bs = [...document.querySelectorAll('[aria-label="Course"] button')];
    (bs.find((b) => b.textContent.trim() === want) || bs[0]).click();
  }, course);
  await pg.waitFor('Save to be allowed', () => {
    const s = [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save');
    return s && !s.disabled;
  });
  await pg.evaluate(() => {
    [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save').click();
  });
  await pg.waitFor(`"${title}" in the list`,
    (t) => [...document.querySelectorAll('h3')].some((h) => h.textContent.includes(t)),
    { timeout: 10000, arg: title });
  await onList(pg);
}

const titles = (pg) => pg.evaluate(() =>
  [...document.querySelectorAll('h3')].map((h) => h.textContent.trim()));

/* Type, then check it stuck, and type again if it did not.
 *
 * The editor seeds its draft from state after it mounts, so a value typed in
 * the gap is overwritten and Save then reads a blank title — saveDraft treats
 * a blank recipe as a cancel and goes back without creating anything. On a
 * loaded machine that happened often enough to look like random data loss. */
async function setField(pg, selector, value) {
  for (let attempt = 0; attempt < 4; attempt++) {
    await pg.type(selector, value);
    try {
      await pg.waitFor(`${selector} to hold its value`,
        (a) => document.querySelector(a.sel)?.value === a.v,
        { timeout: 1500, every: 100, arg: { sel: selector, v: value } });
      return;
    } catch { /* overwritten by a re-render; type it again */ }
  }
  throw new Error(`could not get a value to stick in ${selector}`);
}

async function reopen(pg) {
  /* A short settle before navigating, and the one duration in this file.
   *
   * mutate() starts its IndexedDB write synchronously, but a reload can abort
   * a transaction that has not committed, and the harness was racing it — a
   * recipe would be missing after a reopen perhaps one run in twenty, which
   * reads exactly like the data loss these tests exist to catch.
   *
   * The commit is not observable from here without harm: a probe connection
   * that opens this database competes with the writes being measured, and if
   * it wins the race to create it, it creates it with no object stores at all
   * and breaks the app outright. Both were tried. Waiting is the honest
   * option, so it waits, and says why. */
  await new Promise((r) => setTimeout(r, 600));
  await pg.goto(origin + '/');
  await booted(pg);
}

/* What iOS does when an installed app comes back from the background: the
 * connection is gone and every use of the old handle throws. */
const dropConnectionOnce = (pg) => pg.evaluate(() => {
  const real = IDBDatabase.prototype.transaction;
  const dead = new WeakSet(); let armed = true;
  IDBDatabase.prototype.transaction = function (...a) {
    if (armed) { dead.add(this); armed = false; }
    if (dead.has(this)) throw new DOMException('Connection to Indexed Database server lost', 'UnknownError');
    return real.apply(this, a);
  };
});

const ONLY = process.env.ONLY;
async function check(name, fn) {
  if (ONLY && !name.includes(ONLY)) return;
  let pg;
  try {
    pg = await device();
    await fn(pg);
    console.log(`  ok   ${name}`);
  } catch (e) {
    failed++;
    console.log(`  FAIL ${name}\n       ${String(e.message).split('\n')[0]}`);
    if (pg?.errors?.length) console.log(`       page errors: ${pg.errors.slice(0, 2).join(' | ').slice(0, 300)}`);
    if (process.env.DEBUG) {
      try { console.log('       screen: ' + (await pg.evaluate(() => document.body.innerText)).slice(0, 300).replace(/\n+/g, ' | ')); } catch {}
    }
  }
  mode = 'ok'; swSuffix = '';
  await pg?.close();
}

console.log('\noffline behaviour');

await check('an edit survives a dropped database connection', async (pg) => {
  mode = 'offline';
  await pg.setOffline(true);
  await dropConnectionOnce(pg);
  await addRecipe(pg, 'Dropped Connection Pie');
  mode = 'ok'; await pg.setOffline(false);
  await reopen(pg);
  await pg.waitFor('the recipe after reopening',
    () => [...document.querySelectorAll('h3')].some((h) => /Dropped Connection Pie/.test(h.textContent)),
    { timeout: 10000 });
});

await check('a dropped connection never looks like a first run', async (pg) => {
  await addRecipe(pg, 'Already Here Soup');
  await reopen(pg);
  // Arm the drop, then force the cookbook read to happen again.
  await dropConnectionOnce(pg);
  await reopen(pg);
  const screen = await pg.evaluate(() => ({
    setup: /add a new cookbook/i.test(document.body.textContent || ''),
    list: !!document.querySelector('.fab'),
  }));
  if (screen.setup && !screen.list) throw new Error('showed the setup screen over an existing cookbook');
});

await check('a half-downloaded update leaves the working copy alone', async (pg) => {
  await addRecipe(pg, 'Survivor Stew');
  mode = 'partial'; swSuffix = '-next';
  await pg.evaluate(async () => {
    const r = await navigator.serviceWorker.getRegistration();
    await r?.update().catch(() => {});
  });
  await new Promise((r) => setTimeout(r, 2500));
  mode = 'offline';
  await pg.setOffline(true);
  await reopen(pg);
  await onList(pg);
  await pg.waitFor('the recipe still there',
    () => [...document.querySelectorAll('h3')].some((h) => /Survivor Stew/.test(h.textContent)),
    { timeout: 10000 });
});

await check('sharing works with no signal', async (pg) => {
  mode = 'offline';
  await pg.setOffline(true);
  await reopen(pg);
  await onList(pg);
  await pg.evaluate(() => {
    [...document.querySelectorAll('button')].find((b) => /^share$/i.test(b.textContent.trim()))?.click();
  });
  await pg.waitFor('a QR code, not the fallback',
    () => !!document.querySelector('.qr img'), { timeout: 12000 });
});

await check('offline: open, read, cook, edit, reopen', async (pg) => {
  await addRecipe(pg, 'Airplane Mode Dahl', { full: true });
  mode = 'offline';
  await pg.setOffline(true);
  await reopen(pg);
  await onList(pg);

  // read it
  await pg.evaluate(() => [...document.querySelectorAll('h3')]
    .find((h) => /Airplane Mode Dahl/.test(h.textContent)).closest('[role="button"],.rcard,article,div').click());
  await pg.waitFor('the recipe page', () => /Ingredients/.test(document.body.textContent || ''), { timeout: 10000 });

  // cook mode, offline
  await pg.evaluate(() => {
    const b = [...document.querySelectorAll('button')]
      .find((x) => /cook/i.test(x.textContent.trim()));
    if (!b) throw new Error('no way into cook mode from the recipe');
    b.click();
  });
  await pg.waitFor('cook mode', () => /step 1|Step 1/i.test(document.body.textContent || '')
    || /of \d+/.test(document.body.textContent || ''), { timeout: 10000 });
  await pg.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => /back|done|‹/i.test(x.textContent.trim()));
    b?.click();
  });
  await pg.waitFor('the recipe page again',
    () => [...document.querySelectorAll('button')].some((b) => /^edit$/i.test(b.textContent.trim())),
    { timeout: 10000 });

  // edit it, offline
  await pg.evaluate(() => {
    [...document.querySelectorAll('button')].find((b) => /^edit$/i.test(b.textContent.trim()))?.click();
  });
  await pg.waitFor('the editor', () => !!document.querySelector('[aria-label="Course"]'), { timeout: 10000 });
  /* The editor seeds its draft from the recipe after it mounts. Type before
   * that lands and the seed overwrites what was typed, so wait for the
   * existing title to be in the field before touching it. */
  await pg.waitFor('the editor to be seeded with the recipe',
    () => /Airplane Mode Dahl/.test(
      document.querySelector('input[placeholder="Tomato and red lentil soup"]')?.value || ''),
    { timeout: 10000 });
  // type() selects the field first, so give it the whole new title.
  await setField(pg, 'input[placeholder="Tomato and red lentil soup"]', 'Airplane Mode Dahl, edited');
  await pg.evaluate(() => {
    [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save').click();
  });
  await pg.waitFor('the edited title on the recipe page',
    () => /Airplane Mode Dahl, edited/.test(document.body.textContent || ''), { timeout: 10000 });
  await reopen(pg);
  await pg.waitFor('the offline edit after reopening',
    () => [...document.querySelectorAll('h3')].some((h) => /Dahl, edited/.test(h.textContent)),
    { timeout: 10000 });
});

/* All local computation over state already in memory, so it has to work with
 * the server refusing to answer — a kitchen with the wifi down is exactly
 * when "what shall we have" gets asked. */
await check('suggesting a dinner works with no signal', async (pg) => {
  for (const name of ['Pool Stew', 'Pool Dahl', 'Pool Pie', 'Pool Curry',
    'Pool Pasta', 'Pool Chilli', 'Pool Bake', 'Pool Soup']) {
    await addRecipe(pg, name, { course: 'Mains' });
  }
  mode = 'offline';
  await pg.setOffline(true);
  await reopen(pg);
  await onList(pg);
  await pg.waitFor('the dinner button', () => !!document.querySelector('.tonight'), { timeout: 10000 });
  await pg.evaluate(() => document.querySelector('.tonight').click());
  await pg.waitFor('three suggestions',
    () => document.querySelectorAll('.pick .ptitle').length === 3, { timeout: 10000 });

  const first = await pg.evaluate(() => [...document.querySelectorAll('.pick .ptitle')].map((e) => e.textContent));
  if (new Set(first).size !== 3) throw new Error(`a recipe was offered twice: ${first.join(', ')}`);

  // Knocking one out must replace it, not leave a gap, and not repeat.
  await pg.evaluate(() => document.querySelector('.pick .nope').click());
  await pg.waitFor('a replacement', (prev) => {
    const now = [...document.querySelectorAll('.pick .ptitle')].map((e) => e.textContent);
    return now.length === 3 && now[2] !== prev[2] || now.join() !== prev.join();
  }, { timeout: 10000, arg: first });
  const after = await pg.evaluate(() => [...document.querySelectorAll('.pick .ptitle')].map((e) => e.textContent));
  if (new Set(after).size !== after.length) throw new Error(`duplicate after re-roll: ${after.join(', ')}`);

  // A snooze survives a reopen and never hides the recipe from the list.
  const gone = await pg.evaluate(() => {
    const p = document.querySelector('.pick');
    const t = p.querySelector('.ptitle').textContent;
    p.querySelector('.forawhile').click();
    return t;
  });
  await reopen(pg);
  await onList(pg);
  const inList = await pg.evaluate((t) => [...document.querySelectorAll('h3')]
    .some((h) => h.textContent === t), gone);
  if (!inList) throw new Error(`snoozing hid "${gone}" from the list`);
  await pg.evaluate(() => document.querySelector('.tonight').click());
  await pg.waitFor('suggestions again', () => !!document.querySelector('.pick'), { timeout: 10000 });
  const offered = await pg.evaluate((t) => [...document.querySelectorAll('.pick .ptitle')]
    .some((e) => e.textContent === t), gone);
  if (offered) throw new Error(`"${gone}" was snoozed and offered anyway`);
});

/* Deriving staples reads the cookbook that is already in memory, so it has
 * to work with the server refusing to answer. Adding them to the shopping
 * list does need the list to have been read once, and says so. */
await check('staples can be set with no signal', async (pg) => {
  for (const name of ['Keep Stew', 'Keep Dahl', 'Keep Pie', 'Keep Curry',
    'Keep Pasta', 'Keep Chilli', 'Keep Bake', 'Keep Soup']) {
    await addRecipe(pg, name, { course: 'Mains', ingredients: '3 tbsp olive oil\n1 onion, chopped' });
  }
  mode = 'offline';
  await pg.setOffline(true);
  await reopen(pg);
  await onList(pg);
  await pg.waitFor('the staples link', () => !!document.querySelector('.staplelink'), { timeout: 10000 });
  await pg.evaluate(() => document.querySelector('.staplelink').click());
  await pg.waitFor('the derived picker',
    () => /always keep in/i.test(document.body.textContent || ''), { timeout: 10000 });

  const derived = await pg.evaluate(() => [...document.querySelectorAll('.staple .sname')].map((e) => e.textContent));
  if (!derived.includes('olive oil')) throw new Error(`nothing derived: ${derived.join(', ')}`);
  const allTicked = await pg.evaluate(() =>
    [...document.querySelectorAll('.staple input')].every((i) => i.checked));
  if (!allTicked) throw new Error('the derived list arrived unticked, so it is a questionnaire');

  await pg.evaluate(() => [...document.querySelectorAll('button')]
    .find((b) => b.textContent.trim() === 'Save').click());
  await pg.waitFor('the running-low list',
    () => /Running low/i.test(document.body.textContent || ''), { timeout: 10000 });

  // Survives a reopen, and the add button is honest about needing the list.
  await reopen(pg);
  await onList(pg);
  await pg.evaluate(() => document.querySelector('.staplelink').click());
  await pg.waitFor('the saved staples',
    () => /Running low/i.test(document.body.textContent || ''), { timeout: 10000 });
  const kept = await pg.evaluate(() => [...document.querySelectorAll('.staple .sname')].map((e) => e.textContent));
  if (!kept.includes('olive oil')) throw new Error(`staples did not survive a reopen: ${kept.join(', ')}`);
  const honest = await pg.evaluate(() => /hasn\u2019t been read yet/.test(document.body.textContent || ''));
  if (!honest) throw new Error('offered to add to a shopping list it has never read');
});

await check('the sync label does not claim to be syncing with no network', async (pg) => {
  await addRecipe(pg, 'Honest Label Tart');
  mode = 'offline';
  await pg.setOffline(true);
  await reopen(pg);
  await onList(pg);
  const label = await pg.waitFor('an offline label', () => {
    const b = document.querySelector('.statusbtn');
    return b && /offline/i.test(b.getAttribute('aria-label') || '') ? true : false;
  }, { timeout: 20000 }).then(() => 'offline').catch(async () =>
    await pg.evaluate(() => document.querySelector('.statusbtn')?.getAttribute('aria-label')));
  if (label !== 'offline') throw new Error(`status said: ${label}`);
});

await browser.close();
server.closeAllConnections();
server.close();
console.log(failed ? `\n${failed} failed\n` : '\nall passed\n');
process.exit(failed ? 1 : 0);
