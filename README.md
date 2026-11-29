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
| `test.js` | merge-property tests — `node test.js` |
| `index.html` | sync engine, UI, diagnostics |
| `sw.js` | offline shell |

`crdt.js` is a separate file purely so the merge can be tested in node. Still no
build step: both are static files.

## Tests

```
node test.js
```

52 assertions: register ties, concurrent field edits, tombstone survival,
associativity and convergence across 200 randomised three-replica histories,
payload validation (including rejecting Pantry's list), servings scaling and
ingredient parsing. The suite has been mutation-checked — breaking the clientId
tie-break or the `born` rule makes it fail.

What the tests **cannot** cover, because it needs live relays: per-tag
`created_at` behaviour, the discovery filter against real relay limits, and the
offline → reconnect → heal path. That is what the tablet run is for.

## Not built yet

Cooking mode (Wake Lock), servings scaling in the UI (the maths is in `crdt.js`
and tested), Pantry handoff, recipe import.

## Open questions

- **Import:** proxy or paste. Leaning paste — the JSON-LD parsing is identical
  either way, so pasting costs nothing now and avoids hosting a proxy.
- **Photos:** skipped. Blossom on 2 GB of RAM and 32-bit ARM is real cost.
- **Element-wise step merge:** `ingredients` and `steps` are whole-array
  registers, so two devices editing different steps of one recipe at the same
  time means one edit wins outright. Deliberate; revisit only if it bites.
