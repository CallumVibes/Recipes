# vendor/

Recipes imports Preact, htm, nostr-tools, @noble/hashes, qrcode and jsQR. They
used to come from esm.sh at runtime. Three reasons they moved in here, the
same three that moved Pantry's:

1. **Supply chain.** A compromised esm.sh could serve code that reads the
   cookbook key. A CSP cannot help, because esm.sh would have to be
   whitelisted for the app to run at all. Self-hosting removes the exposure.
2. **Availability.** The service worker caches the CDN response after the
   first load, so returning visitors were covered — but a cold first visit
   with esm.sh down was a dead app. The target device is a kitchen tablet on
   patchy wifi.
3. **Privacy.** Every cold load sent a user's IP and referer to a third party,
   in an app whose whole pitch is that nobody but you can read your recipes.

No external fonts, so unlike Pantry there is no second origin left to remove.

## Regenerating

`vendor/deps.js`, `vendor/qrcode.js` and `vendor/jsqr.js` are generated.
**Do not edit them.**

Run the **Vendor dependencies** workflow from the Actions tab. It installs the
pinned versions, bundles them with esbuild, rewrites the imports in
`index.html`, precaches `deps.js` in the service worker, bumps both
`window.__BUILD` and `CACHE_VERSION` to the same value, runs the full suite,
and pushes to `main`.

To change a version, edit `DEPS` in `vendor/build.mjs` and run it again. It is
idempotent — running it on an already-vendored tree just regenerates.

`node vendor/build.mjs --dry-run` exercises every rewrite without npm or a
network, which is how you check a change to the script itself. It caught the
guard that fired on a comment.

## Three differences from Pantry's setup

Worth knowing before copying anything back the other way.

- **useMemo.** Recipes uses it; Pantry's bundle does not export it. `NAMES` in
  `build.mjs` and `src/deps.entry.js` have to agree, and `verify()` fails the
  build if a name is missing from the bundle.
- **qrcode stays lazy.** Pantry folds QRCode into its main bundle. Here it has
  one of its own, because only the share sheet needs it and `check-app` pins
  that it is never imported statically.
- **Two versions, not one.** Pantry counts `vN` in one file. Recipes carries
  `YYYY-MM-DD.N` in both `window.__BUILD` and `CACHE_VERSION`, and installed
  tablets keep running the old shell if they disagree, so `build.mjs` writes
  both from one string and refuses to finish if they come out different.

## Only deps.js is precached

`qrcode.js` and `jsqr.js` are left out of the service worker shell on purpose.
Once vendored they are same-origin, so `sw.js`'s cache-first branch stores
them the first time they are used and they work offline from then on. Putting
them in the shell would cost every visitor ~180 KB at install to cache two
things most sessions never open — which is the whole reason they are loaded
lazily in the first place.

## Dead code left behind

`sw.js` still has a cache-first branch for `esm.sh` (`isCdn`) that nothing
hits once this lands. Harmless, and left for a human rather than have a script
edit the worker's fetch logic — that logic has caused one outage already, when
navigation was network-first while modules were cache-first and every deploy
served a new `index.html` against the previous generation of modules.
