# Recipes

A Nostr-backed recipe box. No accounts, no server, works offline. Forked from
[Pantry](https://github.com/CallumVibes/Pantry), which it shares a key with.

**This is the sync harness, not the app.** The UI is deliberately plain and
there is a diagnostics screen behind the "Sync" button in the header. The point
of this build is to prove replication on the kitchen tablet before any real
interface is written on top of it.

## Why one event per recipe

Pantry keeps the whole list in one state object and publishes it as a single
encrypted event. That does not survive the change from shopping-list items to
recipes. `MAX_PLAINTEXT_BYTES` is 48,000, and modelling recipes in Pantry's own
register shape gives:

| recipe | plaintext | fits in one event |
| --- | --- | --- |
| 8 ingredients, 6 short steps | 1.6 KB | 29 |
| 12 ingredients, 10 steps | 2.8 KB | **17** |
| 18 ingredients, 14 long steps | 4.6 KB | 10 |

Seventeen recipes, and the failure is quiet: `encrypt` throws, the publish is
abandoned, and the local state keeps mutating and saving to IndexedDB — so the
tablet looks correct while nothing reaches the relays.

So each recipe is its own parameterised replaceable event, with its own derived
`d` tag, and the 48 KB ceiling applies per recipe instead of per box. No recipe
will approach it.

There is **no index event**. Recipes are discovered by subscribing to the
author's own events (`{kinds:[30078], authors:[pubkey]}`, no `#d`), which means
there is no second document to keep consistent and no state where the index
lists a recipe whose event is missing. The cost is that Pantry's own grocery
event comes back on the same subscription; it decrypts fine, fails
`isRecipePayload`, and is counted as `foreign` rather than merged.

## One key, two apps

`d` tags are hashed with Pantry's namespace, unchanged:

```
d = sha256("kitchenostr/v1/<pubkey>/<name>").slice(0, 32)
```

Pantry uses `name = "groceries"`. A recipe uses `name = "recipe/<recipeId>"`.
Same key, same namespace, different derived tags — so pasting a Pantry share
link into this app puts the recipe box and the shopping list on one identity
with nothing to link up, and the Pantry handoff becomes a local write to a tag
this app can already derive. Pantry filters its subscription on its own `d`
tag, so it never sees recipe events.

The trade: sharing a recipe means sharing the key, which means sharing the
shopping list too. Fine for a household; not fine for sending one recipe to a
stranger.

## What changed from Pantry's `ListSync`

1. The subscription filters on kind and author only — discovery *is* the filter.
2. `created_at` is tracked **per recipe**. Replaceable events are keyed on
   `(pubkey, kind, d)`, so each tag needs its own high-water mark or a second
   edit gets dropped by the relay as older than what it already holds.
3. `dirty` is a `Set` of recipe ids; a flush publishes one event per id, and one
   failure doesn't block the others.
4. The healing republish is per recipe, not per box.
5. An oversized recipe is dropped from `dirty` and surfaced, rather than
   retried forever.

`mergeReg`, the LWW register, the monotonic clock and the
subscribe → decrypt → merge → republish shape are Pantry's, unchanged.

## Files

| file | what |
| --- | --- |
| `crdt.js` | registers, merge, recipe document, servings scaling, ingredient parsing. Pure, no imports, no DOM |
| `importer.js` | schema.org JSON-LD parsing. Pure, DOM-free |
| `pantry.js` | writing to the Pantry shopping list, on a verbatim copy of Pantry's CRDT |
| `cooking.js` | step grouping and duration parsing for cooking mode. Pure |
| `nav.js` | where "back" goes, as a pure function |
| `test/pantry-crdt.js` | independent extraction of Pantry's CRDT, for compatibility tests |
| `worker/recipe-proxy.js` | the CORS proxy for URL import. Single file, no deps |
| `test.js` | merge-property tests — `node test.js` |
| `importer.test.js` | import tests — `node importer.test.js` |
| `pantry.test.js` | handoff compatibility — `node pantry.test.js` |
| `cooking.test.js` | step grouping, timers — `node cooking.test.js` |
| `nav.test.js` | back-navigation — `node nav.test.js` |
| `check-app.js` | static checks over index.html — `node check-app.js` |
| `vision.js` | photo → schema.org JSON-LD, and household request signing |
| `settings.js` | household settings that travel with the key |
| `vision.test.js` | photo import — `node vision.test.js` |
| `settings.test.js` | synced settings — `node settings.test.js` |
| `tools/preview.js` | renders the layout at tablet sizes — `node tools/preview.js` |
| `worker/recipe-proxy.test.js` | worker tests against a stubbed fetch |
| `index.html` | sync engine, UI, diagnostics |
| `sw.js` | offline shell |

`crdt.js` is a separate file purely so the merge can be tested in node. Still no
build step: both are static files.

## Tests

```
node test.js
```

```
./run-tests.sh
```

501 assertions across nine suites.

`check-app.js` is worth naming separately: the module inside `index.html` can't
be imported under test because it pulls Preact and nostr-tools from esm.sh, so
a reference to an action or a component that doesn't exist survives until
someone taps it. It checks that every `actions.x` and every rendered component
is defined, that local imports resolve and export what's imported, that
**every local module is in the service worker's shell list** (missing one
breaks the app offline, which it caught on its first run), and that `nav.js`
knows how to leave every screen the app can show. The merge suite covers register ties, concurrent field edits, tombstone survival,
associativity and convergence across 200 randomised three-replica histories,
payload validation (including rejecting Pantry's list), servings scaling and
ingredient parsing. The suite has been mutation-checked — breaking the clientId
tie-break or the `born` rule makes it fail.

What the tests **cannot** cover, because it needs live relays: per-tag
`created_at` behaviour, the discovery filter against real relay limits, and the
offline → reconnect → heal path. That is what the tablet run is for.

## Import

Three ways in, behind one segmented control: **Link**, **Photo**, **Paste**.
One input on screen at a time, and the proxy and model settings folded away
behind a `settings` link — adding a recipe shouldn't be three cards of
explanation.

Link import goes through a Cloudflare Worker, because a browser can't fetch
another site's page — CORS: **`worker/recipe-proxy.js`**, one file, no
dependencies, no build step.

The worker is deliberately dumb. It fetches the page, pulls out the
`<script type="application/ld+json">` blocks and returns those; it does not
understand recipes. All parsing is client-side in `importer.js`, so there is one
implementation and nothing to keep in step. Returning only the JSON-LD means a
few KB instead of a megabyte over the kitchen wifi, and makes the worker close
to useless as a general-purpose open proxy.

What it costs: the worker sees which URLs you import. Nothing else — recipes are
encrypted client-side and the key never leaves the device. That's the reason to
run your own rather than use a public CORS proxy.

Deploy it from the Cloudflare dashboard (no terminal needed — Workers & Pages →
Create application → Create Worker → Deploy, then **Edit code**, paste the file,
Deploy), or with wrangler if you have a terminal to hand:

```
npx wrangler deploy worker/recipe-proxy.js --name recipe-proxy --compatibility-date 2024-11-01
```

**CPU budget.** The Workers free plan allows 10 ms of CPU per request; time spent
waiting on `fetch` doesn't count, but parsing does. Measured: ~1.8 ms for a
2.4 MB page with the JSON-LD in the head, ~4 ms for an adversarial page with
20,000 `<script>` tags and no match at all. That's the headroom `MAX_BYTES`
(3 MB) is set against — raise it and the margin goes with it.

The free plan is 100,000 requests a day across the account, which is not a
constraint for importing recipes.

Then put the app's own origin in `ALLOWED_ORIGINS` at the top of the worker, and
paste the worker's address into the app under **+ Recipe → Import from a link →
Import proxy**. It's stored per device, so no code change is needed after deploying.

**Paste-the-page is kept as a fallback, not a consolation.** Big recipe sites
sit behind bot walls and answer an automated fetch with a 403; the worker
reports that as "the site refused an automated request" and the same screen
takes a pasted page source instead. That path needs no proxy and no connection.

`importer.js` handles the variations real pages actually have: `@graph`
wrappers, `@type` as an array, instructions as one HTML blob, `HowToSection`
nesting, legacy `ingredients`, yields as arrays, undecoded entities, vulgar
fractions (`1½` → `1 1/2`) and quantity ranges (`2-3`, `2–3`, `2 to 3`).

## Scaling by people, not multipliers

The control asks **"Cooking for N"** with a − / + stepper, not ×½ / ×2. You
think "there's three of us tonight", not "times nought point seven five", and
the factor comes from the recipe's own yield.

Plenty of recipes state no yield, and the first version fell back to
multipliers there — which meant the control you actually met was often the one
I'd just argued against. Now it asks instead: **"How many does this make?"**
with a Save button. One tap fills in what the recipe was missing, it syncs to
every device, and scaling works from then on. There is one control, not two.

Quantities come out as cooks write them: one onion for six people reads
`1 1/2`, not `1.5`. Anything unparseable ("salt and pepper") passes through
untouched rather than being mangled.

## The Pantry handoff

Open a recipe and every ingredient has a **+ list** button that puts it on the
Pantry shopping list, scaled to whatever the servings control is set to. There
is an **All to list** button for the whole recipe. This is the thing nothing
else does: Mealie needs an integration, Broccoli can't do it at all.

It works because both apps share one key and the recipe app already receives
Pantry's grocery event on its own subscription — it was being counted as
`foreign` and discarded. Now it's the other half of the handoff.

`pantry.js` carries a **verbatim copy** of Pantry's CRDT block rather than a
reimplementation of it, so the semantics are identical by construction.
`test/pantry-crdt.js` is an independent extraction of the same block, and
`pantry.test.js` checks our writes against *that* — so the tests prove what
Pantry's own code does with our events, not what I think it does.

**This app is a guest in that list**, and two rules follow:

1. **Adopt, don't merge.** What Pantry publishes replaces our cached copy,
   unless we're holding an addition that hasn't gone out. Merging a stale cache
   could resurrect an item whose tombstone Pantry has since pruned.
2. **Never heal.** The recipe app does not republish the shopping list to
   correct a behind peer, the way it does for its own recipes. Pantry's devices
   do that. This app writes only what you asked it to add.

Two more safeguards: nothing is written to the list until it has actually been
read once (Pantry publishes the whole list in one event, so writing from an
empty cache would leave the relay holding a list with everything missing), and
`validForPantry()` mirrors Pantry's own decrypt check so a malformed payload
can't reach it.

Adding behaves like a person would: not on the list, add it; on it already,
leave it and say so; ticked off from the last shop, untick it rather than
adding a second line. Names are tidied for the list — `onions, finely sliced`
becomes `Onions`.

## Cooking mode

Full screen, one step at a time, text sized for a 10" tablet propped on a
counter and read at arm's length. **Start cooking** from a recipe.

- **Screen stays on** via the Wake Lock API — and is re-requested on every
  return to the foreground, because the browser releases it whenever the page
  is hidden. Without that it dies silently the first time a notification pulls
  focus, halfway through a recipe. Where the browser has no Wake Lock the app
  says so rather than pretending.
- **Swipe or tap.** Big Next and Back buttons, and a horizontal swipe does the
  same — a knuckle drag works where a precise tap doesn't.
- **Step timers.** "Simmer for 25 minutes" offers a 25 minute timer. Ranges
  take the *lower* bound — checking early is free, burning it isn't. The
  countdown runs against a wall-clock target rather than counting ticks, so a
  throttled background tab can't make it run long, and it keeps running (with a
  pill in the header) if you leave cooking mode to look at something else.
  Oven temperatures and ingredient amounts aren't mistaken for durations, and
  anything over six hours is treated as an overnight prove rather than offered
  as a timer.
- **Ingredients drawer** with the scaled quantities and the **+ list** buttons,
  because noticing you're short of flour happens mid-step, not before you start.
- **Section headings** are handled in two kinds. A generic one — "Method",
  "Ingredients", "Directions" — is dropped: it was showing up as *step 1 of 6*,
  a screen telling you to do nothing while holding a pan. A real section label
  ("For the sauce") attaches to the steps beneath it instead of taking a screen
  of its own.
- **Landscape layout.** The kitchen tablet is wide and short, and the portrait
  stack wasted the width while squeezing the height until the ingredients
  drawer showed a single row. In landscape the step and the ingredients sit
  side by side, with the ingredients always open so they need no tap at all,
  and the step text is capped at a readable measure instead of running the full
  width.

## Laying out for the tablet

Every screen uses the width: the recipe list, the recipe view, the edit form's
two big text areas, and the diagnostics cards all fall into columns when there
is room, and stack when there isn't.

**No pixel breakpoints, and a low threshold.** A tablet's CSS viewport width
depends on its pixel density, not its panel: a 1280×800 screen can report 1280,
853 or 640 CSS pixels depending on how the system scales it, and an installed
PWA can differ from a browser tab on the same device. Guessing at that cost
several rounds. Columns come from
`grid-template-columns: repeat(auto-fit, minmax(17rem, 1fr))`, which needs no
breakpoint and starts working around 600px; cooking mode's side-by-side split
keys off aspect ratio with a low width floor.

**Diagnostics reports the viewport** — CSS pixel size, device pixel ratio,
computed rem, how many columns fit, and whether it's the installed app or a
browser tab. Read it off the device rather than reasoning about the hardware. `tools/preview.js` renders every screen at both
sizes plus a phone, so the assumption is checked rather than trusted.

## Updating an installed PWA

This went wrong in a way worth recording: the site showed the new layout while
the **installed** app kept running old code. Three causes, all fixed.

0. `manifest.webmanifest` had `"id": "/"`, copied from Pantry — correct there,
   because Pantry sits at the root of its own domain. This app is at
   `/Recipes/` on the shared `callumvibes.github.io` origin, so that line
   declared the app's identity as the **origin**, which every other PWA on that
   origin with a copied manifest also claims. Chrome keys an installed app on
   its `id`, so same id means same app. It is now `"/Recipes/"`. **Any other
   project using a copied manifest on that origin has the same bug.**

1. `sw.js` was registered without `updateViaCache: 'none'`, so the browser was
   free to answer the update check from its own HTTP cache. The `_headers` file
   sets `no-cache` for it — but that's a Netlify file and **GitHub Pages ignores
   it**, so the worker could go unnoticed for as long as the CDN cached it.
2. Same-origin assets were served cache-first, so even after a new worker
   installed, the modules came from the old cache.
3. `fetch(req)` inside a service worker still goes through the browser's HTTP
   cache, and GitHub Pages sets a max-age. A browser tab bypasses that on
   pull-to-refresh; a PWA launch never does, so the installed app could keep
   being handed stale HTML. Navigations now use `cache: 'no-store'`.

Now the worker script is never served from cache, an update is checked for
every time the app comes to the foreground, our own modules are
stale-while-revalidate, and when a new version is waiting the app says
**Update ready** in the header instead of silently running the old one.

`index.html` carries a `BUILD` id shown in diagnostics, and `check-app.js`
asserts it matches `sw.js`'s `CACHE_VERSION` — so a release can't ship with a
stale cache name. If an installed app ever wedges anyway, **Force update** in
diagnostics drops every cache, unregisters the worker and reloads.

## The back button

Installed as a PWA the app owns a window with nothing behind it, so a hardware
back press walked off the end of its own history, unloaded the document and
left a white screen that only a force-close recovered from.

The app now keeps two history entries — a sentinel it never shows, and the one
it lives on. A back press pops to the sentinel; the app immediately re-pushes
and handles the press internally. Back therefore cannot leave the window, which
also means it cannot close the app. That's the deliberate trade: the home
button closes it, and a dead window is far worse.

Where back *goes* lives in `nav.js` as a pure function with its own tests,
shared by the hardware key, the on-screen Back button and cooking mode's Done,
so the three can't disagree.

## Checking the layout

```
node tools/preview.js
```

Builds mock pages that pull the live `<style>` block out of `index.html` and
screenshots all six screens at 1280×800, at 800×500, and at a phone size. The
first two are the same shape at different densities and must look the same; the
third proves the stacked path survives. The markup in there is a stand-in and
will drift from the components — it is for judging layout without the app
running, not for testing behaviour.

## Open questions

- **Photos:** skipped. Blossom on 2 GB of RAM and 32-bit ARM is real cost.
- **Element-wise step merge:** `ingredients` and `steps` are whole-array
  registers, so two devices editing different steps of one recipe at the same
  time means one edit wins outright. Deliberate; revisit only if it bites.
