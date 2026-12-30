/* Service worker for Recipes.
 *
 * Same strategy as Pantry: the whole app shell is cached so the cookbook opens
 * and reads from IndexedDB with no network at all. Nothing comes from a CDN any
 * more — every dependency is vendored under ./vendor/ and shipped with the app.
 * Relay WebSocket traffic is never touched — it isn't a fetch, and recipe data
 * must always come from IndexedDB plus a live merge, never from this cache.
 *
 * No orientation lock and no share target yet; neither is needed by the
 * harness. Bump CACHE_VERSION to push a new shell to installed clients.
 */
const CACHE_VERSION = '2026-12-30.2';
const SHELL = `shell-${CACHE_VERSION}`;
/* Kept, unversioned, only so that activate does not delete a cache older
 * clients may still be reading from mid-update. Nothing is written to it now
 * that the dependencies are vendored; it can go once no installed client is
 * running a build from before vendoring. */
const RUNTIME = 'runtime-cdn-v1';

const SHELL_ASSETS = [
  './vendor/deps.js',
  './',
  './index.html',
  './crdt.js',
  './store.js',
  './importer.js',
  './pantry.js',
  './cooking.js',
  './nav.js',
  './install.js',
  './vision.js',
  './settings.js',
  './manifest.webmanifest',
  './icon-192.png',
  './icon-512.png',
  './icon-512-maskable.png',
  './apple-touch-icon.png',
  /* Loaded on demand, not at startup, but they must be in the shell all the
   * same: cacheFirst would otherwise only cache them on first use, and
   * activate wipes that cache on every version bump — so sharing a cookbook
   * by QR code worked until the next release and then went quiet offline. */
  './vendor/qrcode.js',
  './vendor/jsqr.js',
].map((p) => new URL(p, self.registration.scope).toString());

/* Without these the app does not start, so a version that is missing any of
 * them is not a version — it is a white screen. Every module here is a static
 * import of index.html; the rest of the shell (icons, the manifest, the two
 * lazily imported vendor modules) can arrive late without breaking a launch. */
const REQUIRED_ASSETS = [
  './',
  './index.html',
  './vendor/deps.js',
  './crdt.js',
  './store.js',
  './importer.js',
  './pantry.js',
  './cooking.js',
  './nav.js',
  './install.js',
  './vision.js',
  './settings.js',
].map((p) => new URL(p, self.registration.scope).toString());

/* cache.add() goes through the HTTP cache, so a new shell cache was being
 * filled with whatever the CDN edge still held — which is how a device ended
 * up running a new index.html against an old crdt.js and died on an import
 * that no longer existed. The same staleness that once served a stale sw.js,
 * one level down.
 *
 * Each asset is fetched with the build in the query, so the CDN has to treat
 * it as something it has never seen, and stored under its clean URL so the
 * page's plain './crdt.js' still finds it. */
async function addFresh(cache, url) {
  const bust = `${url}${url.includes('?') ? '&' : '?'}v=${encodeURIComponent(CACHE_VERSION)}`;
  const res = await fetch(bust, { cache: 'reload' });
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  await cache.put(url, res);
}

/* An install that half-succeeded used to take over anyway: skipWaiting ran
 * whatever was missing, and activate then deleted the old cache — so a tablet
 * that lost signal mid-download lost the working copy too and came up blank.
 *
 * Now the required set has to land in full before this version is allowed to
 * replace anything. If any of it fails, the install fails, nothing is claimed,
 * nothing is deleted, and the previous version keeps running offline until
 * there is enough signal to fetch a whole one. */
self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    await Promise.all(REQUIRED_ASSETS.map((u) => addFresh(cache, u)));
    const rest = SHELL_ASSETS.filter((u) => !REQUIRED_ASSETS.includes(u));
    const results = await Promise.allSettled(rest.map((u) => addFresh(cache, u)));
    const failed = results.filter((r) => r.status === 'rejected');
    if (failed.length) console.warn('[sw] optional shell assets missing', failed.map((f) => String(f.reason)));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keep = new Set([SHELL, RUNTIME]);
    for (const key of await caches.keys()) if (!keep.has(key)) await caches.delete(key);
    await self.clients.claim();
  })());
});

const scopeUrl = () => self.registration.scope;
/* Nothing is fetched from esm.sh any more. Kept only to keep serving a client
 * still running a pre-vendoring build out of RUNTIME; it never matches now. */
const isCdn = (url) => url.hostname === 'esm.sh';

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);

  /* index.html and the modules it imports have to come from the same place.
   *
   * They did not. Navigation was network-first and the modules were served
   * from cache, so every release ran a brand new index.html against the
   * previous generation of modules. That is not a race — it is what happened
   * on the first load after every single deploy. It only showed when the new
   * page needed something the old modules did not have, and then it showed as
   * "crdt.js does not provide an export named difficultyOf" on a phone.
   *
   * So the shell is one generation, served whole, and it changes only when a
   * new worker installs and is applied. Background-refreshing modules into
   * the live cache was the other half of the same mistake: it mixed a new
   * module into an old shell, which breaks the same way round the other way.
   *
   * Discovery does not depend on this. The browser revalidates sw.js itself,
   * so a new build is still noticed and still offers "Update ready". */
  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      const cache = await caches.open(SHELL);
      const hit = (await cache.match(new URL('./index.html', scopeUrl()).toString()))
        || (await cache.match(new URL('./', scopeUrl()).toString()));
      if (hit) return hit;
      try { return await fetch(req, { cache: 'no-store' }); }
      catch { return Response.error(); }
    })());
    return;
  }
  // Legacy: only a pre-vendoring client can still ask for one of these.
  if (isCdn(url)) { event.respondWith(cacheFirst(req, RUNTIME)); return; }
  // Same generation as the page above, so cache-first with no background
  // refresh: a module quietly replaced underneath a page is the bug.
  if (url.origin === self.location.origin) event.respondWith(cacheFirst(req, SHELL));
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});


async function cacheFirst(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  if (hit) return hit;
  try {
    const res = await fetch(req);
    if (res && (res.ok || res.type === 'opaque')) cache.put(req, res.clone());
    return res;
  } catch { return hit || Response.error(); }
}
