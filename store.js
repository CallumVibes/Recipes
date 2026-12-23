/* How a cookbook is laid out on disk.
 *
 * It used to be one IndexedDB record per cookbook, holding every recipe. That
 * is a pleasant shape to read and a bad one to write: every edit rewrote the
 * whole cookbook, and a cold start rewrote it once per arriving event — a
 * sync of twenty-nine recipes wrote the collection twenty-nine times, growing
 * each pass. It works because a recipe box is small; it stops working as one
 * fills up over years, which is what this box is for.
 *
 * So the recipes live one record each, and what is left — the clocks, the
 * sizes, the dirty set, the shopping list, the settings — stays in a single
 * small head record. An edit writes one recipe and the head.
 *
 * The functions here are pure so they can be tested without a browser. This
 * is the layer where a mistake loses somebody's recipes, and it was the only
 * layer with no tests, because IndexedDB does not exist in node.
 */

/* The cookbook id already contains a colon — it is `<pubkey>:recipes` — so
 * the separator is not what makes these unambiguous. The prefix is: every
 * read matches the whole cookbook id, never the part before a colon, and a
 * pubkey is a fixed sixty-four hex characters so no cookbook's id can be a
 * prefix of another's. */
export const recipeKey = (cookbookId, recipeId) => `${cookbookId}:${recipeId}`;

/* The bounds of one cookbook's recipes, for a key range. '\uffff' sorts above
 * any character a key can contain, so this covers exactly the keys that start
 * with this cookbook's id and nothing belonging to another. */
export const recipeRange = (cookbookId) => [`${cookbookId}:`, `${cookbookId}:\uffff`];

export function recipeIdFromKey(cookbookId, key) {
  const prefix = `${cookbookId}:`;
  return typeof key === 'string' && key.startsWith(prefix) ? key.slice(prefix.length) : '';
}

/* Everything in a snapshot except the recipes. Written on every change, so it
 * has to stay small — it is a handful of timestamps and a shopping list. */
export function headOf(snap) {
  const { cookbook, ...head } = snap || {};
  return head;
}

/* Take an old single-record snapshot apart. Used once per cookbook, the first
 * time it is opened after this change. */
export function splitSnapshot(snap) {
  const recipes = Object.values((snap && snap.cookbook) || {})
    .filter((r) => r && typeof r === 'object' && typeof r.id === 'string');
  return { head: headOf(snap), recipes };
}

/* Put a cookbook back together from the head and the per-recipe records.
 *
 * `legacy` is the recipes still inside an old head, which is how an
 * interrupted migration looks: some recipes moved, the old blob not yet
 * cleared. The records win, because they are the newer copy — but the legacy
 * ones fill any gap rather than being dropped, so a migration that died
 * halfway loses nothing and simply finishes next time.
 */
export function assembleCookbook(records, legacy) {
  const out = {};
  for (const r of Object.values(legacy || {})) {
    if (r && typeof r === 'object' && typeof r.id === 'string') out[r.id] = r;
  }
  for (const r of records || []) {
    if (r && typeof r === 'object' && typeof r.id === 'string') out[r.id] = r;
  }
  return out;
}

/* True when an old-shaped snapshot still has recipes inside it. */
export const needsMigration = (snap) =>
  !!(snap && snap.cookbook && Object.keys(snap.cookbook).length);
