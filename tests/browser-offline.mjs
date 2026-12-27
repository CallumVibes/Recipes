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
/* "Wait for a condition, never for a duration." A sleep after Save passed on
 * an idle machine and dropped the edit on a busy one, which is the harness
 * inventing the very bug it is here to catch. Ask the database instead: the
 * record is on disk when the title is in the recipes store. */
async function persisted(pg, text) {
  await pg.waitFor(`"${text}" to be written to IndexedDB`, (t) => new Promise((res) => {
    const r = indexedDB.open('recipebox', 2);
    r.onsuccess = () => {
      const d = r.result;
      let tx;
      try { tx = d.transaction('recipes', 'readonly'); } catch { return res(false); }
      const rq = tx.objectStore('recipes').getAll();
      rq.onsuccess = () => res(JSON.stringify(rq.result || []).includes(t));
      rq.onerror = () => res(false);
    };
    r.onerror = () => res(false);
  }), { timeout: 15000, arg: text });
}

async function addRecipe(pg, title, { full = false } = {}) {
  await pg.evaluate(() => document.querySelector('.fab').click());
  await pg.waitFor('the editor', () => !!document.querySelector('[aria-label="Course"]'));
  await pg.type('input[placeholder="Tomato and red lentil soup"]', title);
  if (full) {
    await pg.type('textarea[placeholder^="2 tbsp olive oil"]', '1 onion, diced\n200g red lentils');
    await pg.type('textarea[placeholder^="Heat the oil"]', 'Soften the onion.\nAdd the lentils.\nSimmer 25 minutes.');
  }
  await pg.evaluate(() => document.querySelector('[aria-label="Course"] button').click());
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
  await persisted(pg, title);
}

const titles = (pg) => pg.evaluate(() =>
  [...document.querySelectorAll('h3')].map((h) => h.textContent.trim()));

async function reopen(pg) {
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
  await pg.type('input[placeholder="Tomato and red lentil soup"]', 'Airplane Mode Dahl, edited');
  await pg.evaluate(() => {
    [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Save').click();
  });
  await persisted(pg, 'Airplane Mode Dahl, edited');
  await reopen(pg);
  await pg.waitFor('the offline edit after reopening',
    () => [...document.querySelectorAll('h3')].some((h) => /Dahl, edited/.test(h.textContent)),
    { timeout: 10000 });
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
