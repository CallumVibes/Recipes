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
const CACHE_VERSION = '2026-12-20.65';
const SHELL = `shell-${CACHE_VERSION}`;
/* Deliberately not versioned. Every esm.sh URL carries its package version in
 * the path, so what is in here can never be stale. Naming it after the build
 * meant each release threw the lot away and the kitchen tablet re-downloaded
 * every dependency — the one moment it is most likely to be offline. */
const RUNTIME = 'runtime-cdn-v1';

const SHELL_ASSETS = [
  './',
  './index.html',
  './crdt.js',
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

  if (req.mode === 'navigate') {
    event.respondWith((async () => {
      try { return await fetch(req, { cache: 'no-store' }); }
      catch {
        const cache = await caches.open(SHELL);
        return (await cache.match(new URL('./index.html', scopeUrl()).toString()))
          || (await cache.match(new URL('./', scopeUrl()).toString()))
          || Response.error();
      }
    })());
    return;
  }
  // esm.sh URLs carry their version in the path and never change: cache-first.
  if (isCdn(url)) { event.respondWith(cacheFirst(req, RUNTIME)); return; }
  // Our own modules DO change. Serve the cached copy for speed, but always
  // refetch in the background so the next load is current — cache-first here
  // left the installed app running old code long after a release.
  if (url.origin === self.location.origin) event.respondWith(staleWhileRevalidate(req, SHELL));
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') self.skipWaiting();
});

async function staleWhileRevalidate(req, cacheName) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(req);
  const fresh = fetch(req)
    .then((res) => { if (res && res.ok) cache.put(req, res.clone()); return res; })
    .catch(() => null);
  return hit || (await fresh) || Response.error();
}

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
