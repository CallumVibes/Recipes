/* Service worker for Recipes.
 *
 * Same strategy as Pantry: the app shell and the versioned CDN modules are
 * cached so the cookbook opens and reads from IndexedDB with no network at all.
 * Relay WebSocket traffic is never touched — it isn't a fetch, and recipe data
 * must always come from IndexedDB plus a live merge, never from this cache.
 *
 * No orientation lock and no share target yet; neither is needed by the
 * harness. Bump CACHE_VERSION to push a new shell to installed clients.
 */
const CACHE_VERSION = '2026-12-23.90';
const SHELL = `shell-${CACHE_VERSION}`;
/* Deliberately not versioned. Every esm.sh URL carries its package version in
 * the path, so what is in here can never be stale. Naming it after the build
 * meant each release threw the lot away and the kitchen tablet re-downloaded
 * every dependency — the one moment it is most likely to be offline. */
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

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL);
    const results = await Promise.allSettled(SHELL_ASSETS.map((u) => addFresh(cache, u)));
    const failed = results.filter((r) => r.status === 'rejected');
    if (failed.length) console.warn('[sw] shell incomplete', failed.map((f) => String(f.reason)));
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
  // esm.sh URLs carry their version in the path and never change: cache-first.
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
