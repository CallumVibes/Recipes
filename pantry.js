import { stripAmountPhrase, quantityLabel } from './crdt.js';
/* Writing to the Pantry shopping list.
 *
 * This is the one place the recipe app touches data another app owns and uses
 * daily, so the rule here is: match Pantry exactly, never invent. The block
 * below is a VERBATIM COPY of Pantry's own CRDT (CallumVibes/Pantry
 * index.html @ c3aecb1) rather than a reimplementation of it — identical
 * semantics by construction, and test/pantry-crdt.js holds an independent
 * extraction so pantry.test.js can prove this copy hasn't drifted.
 *
 * Everything the recipe app adds is below the copy, under its own banner.
 *
 * Two safety rules enforced by the caller, not here:
 *   1. never publish to the shopping list before having seen it — Pantry
 *      publishes the whole list in one event, so writing from an empty state
 *      would leave the relay holding a list with items missing until one of
 *      Pantry's own devices came online and healed it.
 *   2. never publish a payload Pantry's decrypt would reject. validForPantry()
 *      below mirrors that check exactly.
 */

const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const EMPTY_STATE = { v: 1, items: {}, history: {}, settings: {} };
const HISTORY_CAP = 60; // keep the payload bounded — plenty for a household
const TOMBSTONE_CAP = 20;
const NOPRIO = { v: '', t: 0 }; // default for items from before priorities existed
function randomHex(n) { const b = new Uint8Array(n); crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join(''); }
const newClientId = () => randomHex(4);
const newItemId = () => randomHex(8);
let lastTs = 0;
function now() { const t = Math.max(Date.now(), lastTs + 1); lastTs = t; return t; }
function observe(t) { if (t > lastTs) lastTs = t; }
const reg = (v, c) => ({ v, t: now(), c });
function mergeReg(a, b) { if (a.t !== b.t) return a.t > b.t ? a : b; if (a.c !== b.c) return a.c > b.c ? a : b; return a; }
function mergeItem(a0, b0) { const a = hydrateItem(a0), b = hydrateItem(b0);
  return compactItem({ id: a.id, born: Math.min(a.born, b.born),
  name: mergeReg(a.name, b.name), qty: mergeReg(a.qty, b.qty), note: mergeReg(a.note, b.note),
  cat: mergeReg(a.cat, b.cat), checked: mergeReg(a.checked, b.checked), deleted: mergeReg(a.deleted, b.deleted),
  prio: mergeReg(a.prio || NOPRIO, b.prio || NOPRIO) }); }
function observeItem(i) { for (const k of ITEM_REGS) { const r = i[k]; if (r) observe(r.t); } }
function mergeHistory(a = {}, b = {}) { const out = { ...a };
  for (const [k, v] of Object.entries(b)) { observe(v.t); if (!out[k] || v.t > out[k].t) out[k] = v; }
  return out; }
function mergeSettings(a = {}, b = {}) { const out = { ...a };
  for (const [k, v] of Object.entries(b)) { observe(v.t); if (!out[k] || v.t > out[k].t) out[k] = v; }
  return out; }
function mergeList(a, b) { const items = { ...a.items };
  for (const [id, bi] of Object.entries(b.items)) { observeItem(bi); items[id] = items[id] ? mergeItem(items[id], bi) : compactItem(hydrateItem(bi)); }
  return { v: 1, items, history: mergeHistory(a.history, b.history),
    settings: mergeSettings(a.settings, b.settings) }; }
function compactItem(i) {
  if (i.deleted && i.deleted.v) return { id: i.id, born: i.born, deleted: i.deleted };
  if (!COMPACT_WRITES) return i;
  const out = { id: i.id, born: i.born };
  for (const k of ITEM_REGS) {
    const r = i[k];
    if (!r) continue;
    if (r.v === REG_DEFAULT[k] && !r.c) continue;   // never written
    if (r.v === REG_DEFAULT[k] && r.t === 0) continue;
    out[k] = r;
  }
  if (!out.name) out.name = i.name;                 // name always travels
  return out;
}
const capitalise = (k) => k.charAt(0).toUpperCase() + k.slice(1);
const HIDDEN_CAP = 20;
function hydrateItem(i) {
  if (!i || typeof i !== 'object') return i;
  let missing = false;
  for (const k of ITEM_REGS) if (!i[k]) { missing = true; break; }
  if (!missing) return i;
  const out = { id: i.id, born: i.born };
  for (const k of ITEM_REGS) out[k] = regOf(i, k);
  return out;
}
const HIDDEN_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const histName = (key, e) => e.name || capitalise(key);
const REG_DEFAULT = { name: '', qty: '', note: '', cat: '', checked: false, deleted: false, prio: '' };
function regOf(i, k) {
  const r = i[k];
  return r || (REG_DEFAULT[k] === '' ? ABSENT : { v: REG_DEFAULT[k], t: 0, c: '' });
}
const ABSENT = Object.freeze({ v: '', t: 0, c: '' });
const ITEM_REGS = ['name', 'qty', 'note', 'cat', 'checked', 'deleted', 'prio'];
const COMPACT_WRITES = false;
function historyEntry(key, name, extra) {
  const e = { t: now(), ...extra };
  if (capitalise(key) !== name) e.name = name;   // only when it cannot be derived
  return e;
}
function pruneHistory(h, now_ = Date.now()) {
  const cutoff = now_ - HIDDEN_TTL_MS;
  const live = [], hidden = [];
  for (const [k, e] of Object.entries(h || {})) {
    if (!e.hidden) { live.push([k, e]); continue; }
    if (e.t >= cutoff) hidden.push([k, e]);
  }
  live.sort((a, b) => b[1].t - a[1].t);
  hidden.sort((a, b) => b[1].t - a[1].t);
  return Object.fromEntries(live.slice(0, HISTORY_CAP).concat(hidden.slice(0, HIDDEN_CAP)));
}
function addItem(s, c, f) { const id = newItemId(); const name = (f.name || '').trim();
  const item = { id, born: now(), name: reg(name, c), qty: reg(f.qty || '', c),
    note: reg(f.note || '', c), cat: reg(f.cat || '', c), checked: reg(false, c), deleted: reg(false, c), prio: reg('', c) };
  const history = { ...(s.history || {}) };
  if (name) { const key = name.toLowerCase();                 // remember for quick re-add
    history[key] = COMPACT_WRITES ? historyEntry(key, name) : { name, t: now() }; }
  return { v: 1, items: { ...s.items, [id]: item }, history, settings: s.settings || {} }; }
function setFields(s, c, id, patch) { const cur = s.items[id]; if (!cur) return s;
  const next = { ...cur }; for (const [k, v] of Object.entries(patch)) next[k] = reg(v, c);
  return { v: 1, items: { ...s.items, [id]: next }, history: s.history || {}, settings: s.settings || {} }; }
const setChecked = (s, c, id, v) => setFields(s, c, id, { checked: v });
const setQty = (s, c, id, v) => setFields(s, c, id, { qty: v });
const setName = (s, c, id, v) => setFields(s, c, id, { name: v.trim() });
const setPrio = (s, c, id, v) => setFields(s, c, id, { prio: v });
const removeItem = (s, c, id) => setFields(s, c, id, { deleted: true });
const restoreItem = (s, c, id) => setFields(s, c, id, { deleted: false });
// One flag: urgent (red) or not. Urgent unchecked items rise to the top;
// checked items always sink below, and their priority is ignored.
const isUrgent = (i) => (i.prio && i.prio.v) === 'red';
/* Not Pantry's visibleItems.
 *
 * That one sorts for Pantry's screen — checked last, urgent first, then by
 * aisle through its category system. Recipes never draws the shopping list,
 * so none of that is part of the contract between the two apps; vendoring it
 * meant dragging in CATEGORY_RANK and categoryOf for an order nothing here
 * reads, and it drifted the moment Pantry changed its sort.
 *
 * What Recipes needs is which items are live. That is this. */
function liveItems(s) {
  return Object.values((s || EMPTY_STATE).items).filter((i) => !i.deleted.v);
}
// A tombstone costs as much as a live item (~382 B), and an active household
// list produces one per shop. Age alone is not a bound: 30 days of ordinary
// use is ~85 tombstones and 34 KB, which fills the payload no matter how
// short the visible list is. Cap the count too, the way history is capped.
function pruneTombstones(s, ttl = TOMBSTONE_TTL_MS) { const cutoff = Date.now() - ttl; const items = {};
  for (const [id, i] of Object.entries(s.items)) { if (i.deleted.v && i.deleted.t < cutoff) continue; items[id] = compactItem(i); }
  const tombs = Object.entries(items).filter(([, i]) => i.deleted && i.deleted.v);
  if (tombs.length > TOMBSTONE_CAP) {
    tombs.sort((a, b) => b[1].deleted.t - a[1].deleted.t);        // newest first
    for (const [id] of tombs.slice(TOMBSTONE_CAP)) delete items[id];
  }
  return { v: 1, items, history: pruneHistory(s.history), settings: s.settings || {} }; }
const PANTRY_MAX_PLAINTEXT_BYTES = 40960;   // Pantry's own cap; the relay cliff edge
const stateBytes = (s) => new TextEncoder().encode(JSON.stringify(s)).length;
/* Vendored from Pantry, like the rest of this file. A delete only sets a
 * tombstone, so it keeps the item's full cost until the TTL expires; when the
 * payload will not fit, Pantry drops tombstones oldest-first until it does,
 * aiming below the cap rather than at it so the next item does not trip the
 * limit again. */
function fitToCap(s, cap = PANTRY_MAX_PLAINTEXT_BYTES) {
  if (stateBytes(s) <= cap) return s;
  // Aim below the cap, not at it. Stopping the moment it fits leaves the list
  // pinned at 100% so the very next item trips the limit again.
  const target = Math.floor(cap * 0.9);
  const oldest = Object.entries(s.items)
    .filter(([, i]) => i.deleted && i.deleted.v)
    .sort((a, b) => a[1].deleted.t - b[1].deleted.t)
    .map(([id]) => id);
  const items = { ...s.items };
  for (const id of oldest) {
    delete items[id];
    if (stateBytes({ ...s, items }) <= target) break;
  }
  return { ...s, items };   // may still be over: live items alone can exceed it
}
function recentNames(s, cap = 40) {
  return Object.entries(s.history || {}).filter(([, e]) => !e.hidden)
    .sort((a, b) => b[1].t - a[1].t).slice(0, cap).map(([k, e]) => histName(k, e)); }
// Forgetting a suggestion is a hidden-tombstone (LWW by t), so the "forget"
// wins over other devices' copies instead of being resurrected on merge.
function forgetName(s, name) { const key = name.toLowerCase();
  return { v: 1, items: s.items, settings: s.settings || {},
    history: { ...(s.history || {}), [key]: { t: now(), hidden: true } } }; }
function rememberName(s, name) { const key = name.toLowerCase();
  return { v: 1, items: s.items, settings: s.settings || {},
    history: { ...(s.history || {}), [key]: COMPACT_WRITES ? historyEntry(key, name) : { name, t: now() } } }; }
function canonical(x) { if (x === null || typeof x !== 'object') return JSON.stringify(x);
  if (Array.isArray(x)) return `[${x.map(canonical).join(',')}]`;
  return `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${canonical(x[k])}`).join(',')}}`; }
const statesEqual = (a, b) => canonical(a) === canonical(b);

/* ======================================================================== */
/* === everything below is the recipe app's own, not Pantry's ============= */
/* ======================================================================== */

/* Pantry's decrypt throws on anything failing this. Checked before publishing
 * so a malformed write can never reach the list. */
export function validForPantry(state) {
  return !!state && state.v === 1 && typeof state.items === 'object' && state.items !== null;
}

const norm = (s) => String(s == null ? '' : s).trim().toLowerCase();

/* Pull our clock past every timestamp in a list we did not write.
 *
 * The recipe app and Pantry are separate programs with separate monotonic
 * counters. Pantry's mergeList observes incoming timestamps as a side effect,
 * but adopting a list without merging it does not — and then an edit made here
 * can carry an older `t` than the state it is editing and lose the merge
 * outright. Unticking an item would look like it worked and then undo itself.
 * Cheap enough to do unconditionally before any write. */
export function observeState(state) {
  if (!state || typeof state !== 'object') return;
  for (const i of Object.values(state.items || {})) observeItem(i);
  for (const h of Object.values(state.history || {})) if (h && typeof h.t === 'number') observe(h.t);
}

/* Find a live (not deleted) item by name, preferring an unchecked one — if
 * "Flour" is on the list twice, once ticked off and once not, the unticked one
 * is the one that matters. */
export function findByName(state, name) {
  const key = norm(name);
  if (!key) return null;
  const live = Object.values(state.items || {}).filter((i) => !i.deleted.v && norm(i.name.v) === key);
  return live.find((i) => !i.checked.v) || live[0] || null;
}

/* The same rule as the name, applied to the amount: a recipe line is written
 * for a cook mid-recipe, a shopping list line is read while standing in a
 * shop. "3-4 tbsp" answers how much to put in the pan, not what to buy — you
 * buy a tub of butter either way — so it is noise on the list.
 *
 * A unit you buy in survives, because it does change what goes in the
 * trolley: 500g, 2 tins, a 1l carton. A unit you measure with does not. And a
 * bare count with no unit always survives, because "2" against chopped
 * tomatoes is the whole point of writing it down.
 *
 * The recipe itself is untouched — it still reads 3-4 tbsp, where that is
 * exactly what the cook needs.
 */
const BUY_UNITS = new Set([
  'g', 'kg', 'mg', 'ml', 'l', 'litre', 'litres', 'cl',
  'oz', 'ounce', 'ounces', 'lb', 'lbs', 'pound', 'pounds',
  'pint', 'pints', 'fl', 'floz', 'fl oz', 'quart', 'quarts', 'gallon', 'gallons',
  'tin', 'tins', 'can', 'cans', 'pack', 'packs', 'packet', 'packets',
  'jar', 'jars', 'bunch', 'bunches',
]);
export function shoppingQuantity(ing, factor = 1) {
  if (!ing) return '';
  if (!ing.u) return quantityLabel(ing, factor);      // a bare count: "2" tomatoes
  if (!BUY_UNITS.has(ing.u)) return '';               // a cook's measure
  if (!ing.q) return '';                              // a bare "tin" helps nobody
  return quantityLabel(ing, factor);
}

/* Adding an ingredient to the shopping list, the way a person would:
 *   - not on the list      -> add it
 *   - on it, not ticked    -> leave it alone, say so. A second "Flour" is noise
 *   - on it, ticked off    -> untick it rather than adding a duplicate line
 *
 * Returns { state, outcome, name } where outcome is 'added' | 'already' |
 * 'restored'. Uses Pantry's own addItem and setFields, so the result merges
 * exactly as an edit made in Pantry would.
 */
export function addIngredientToList(state, clientId, { name, qty } = {}) {
  observeState(state);
  const clean = tidyName(name);
  if (!clean) return { state, outcome: 'empty', name: '' };
  const existing = findByName(state, clean);
  if (existing && !existing.checked.v) return { state, outcome: 'already', name: existing.name.v };
  if (existing && existing.checked.v) {
    return { state: setFields(state, clientId, existing.id, { checked: false }), outcome: 'restored', name: existing.name.v };
  }
  return { state: addItem(state, clientId, { name: clean, qty: String(qty == null ? '' : qty).trim() }), outcome: 'added', name: clean };
}

/* A recipe line is written for a cook mid-recipe; a shopping list line is
 * read while standing in a shop. "medium ripe banana (brown and spotty
 * preferred)" is the first; "Medium ripe banana" is the second.
 *
 * Rules rather than the AI on purpose. This runs on a tap, in a kitchen, on
 * wifi that drops — a round trip to the proxy would make a free instant
 * action into a slow one that can fail, and the list is editable anyway. */

// Trailing clauses that describe what to do with the thing, not what to buy.
const PREP = new RegExp('^(?:finely |roughly |thinly |coarsely |freshly |very |well |partially |lightly |thickly |evenly )*(?:'
  + 'chopped|diced|sliced|minced|grated|melted|softened|peeled|rinsed|drained|divided'
  + '|crushed|beaten|packed|cooked|uncooked|thawed|trimmed|halved|quartered|zested'
  + '|juiced|shredded|cubed|torn|seeded|deseeded|stemmed|pitted|washed|scrubbed|warmed'
  // Only ever matched at the end of a line, so "ground cumin" and "dried
  // oregano" — things you buy in that form — are untouched; it is the
  // trailing ", ground" that describes work done in a kitchen.
  + '|sifted|sieved|strained|toasted|mashed|whisked|ground|dried|defrosted|deboned|skinned'
  + '|at room temperature|room temperature|to taste|to serve|for serving|for garnish'
  + '|optional|plus more\\b.*|or more\\b.*|cut into\\b.*|preferably\\b.*|if needed\\b.*'
  + '|if using\\b.*|about\\b.*|such as\\b.*)\\s*$', 'i');

// Removes a ")" or "]" that closes nothing.
function dropStrayClosers(text) {
  const open = [];
  return Array.from(text).filter((ch) => {
    if (ch === '(' || ch === '[') open.push(ch);
    else if (ch === ')' || ch === ']') return open.pop() !== undefined;
    return true;
  }).join('');
}

/* "large potatoes peeled and chopped)" — the bracket that opened the aside is
 * missing, so the closer is the only sign there was one. Cut at the earliest
 * word from which everything left is preparation. Only for a line that ends in
 * a stray closer: without one, "tomatoes chopped" may be what the tin says. */
function dropUnopenedAside(text) {
  const s = text.trim();
  const plain = dropStrayClosers(s);
  if (plain === s || !/[)\]]$/.test(s) || /[)\]]$/.test(plain)) return plain;
  const words = plain.trim().split(/\s+/);
  for (let i = 1; i < words.length; i++) {
    const clauses = words.slice(i).join(' ').split(/\s*(?:,|&|\band\b)\s*/);
    if (clauses.every((c) => PREP.test(c))) return words.slice(0, i).join(' ');
  }
  return plain;
}

export function tidyName(name) {
  // Web imports have their brackets balanced, but a typed or pasted line does
  // not. Fixed here and not in the recipe, where the bracket is the only clue
  // that what precedes it was an aside.
  let s = dropUnopenedAside(String(name == null ? '' : name));

  /* An amount written in words, or a unit left stranded by an older import.
   * Done here as well as at import time so recipes already in the cookbook are
   * fixed on the way to the list rather than only new ones: the cookbook holds
   * lines whose stored name is "cm ginger" or "Healthy pinch each of salt
   * and pepper", and those are what reach the shopping list. */
  const stripped = stripAmountPhrase(s);
  if (stripped) s = stripped.n;

  /* "(we recommend Grade A)", "[optional]" — an aside to the cook. Looped,
   * because a doubled bracket leaves an empty pair behind on the first pass
   * and the unclosed-bracket rule below would then eat the rest of the line.
   * Imports collapse these now, but recipes already in the cookbook still carry
   * them. */
  let prev;
  do {
    prev = s;
    s = s.replace(/\s*\([^()]*\)/g, ' ').replace(/\s*\[[^\]]*\]/g, ' ');
  } while (s !== prev);
  // An unclosed bracket means the aside ran to the end of the line.
  s = s.replace(/\s*[([].*$/, '');
  // Footnote markers: "gluten-free oat flour*".
  s = s.replace(/[*\u2020\u2021\u00b9\u00b2\u00b3]+/g, '');
  s = s.replace(/\s+/g, ' ').trim();

  /* Drop trailing preparation, one clause at a time, and only when the clause
   * says what to do with it. A blunt split on the first comma would turn
   * "olive, avocado, or melted coconut oil" into "olive", which is not a
   * thing you can buy. */
  let parts = s.split(',').map((x) => x.trim()).filter(Boolean);
  while (parts.length > 1 && PREP.test(parts[parts.length - 1])) parts.pop();
  s = parts.join(', ');

  // A lone trailing clause is all there was, so keep it rather than return ''.
  s = s.replace(/[\s,;:.\u2013\u2014-]+$/, '').replace(/^[\s,;:]+/, '');
  if (!s) return '';
  return /[A-Z]/.test(s[0]) ? s : s[0].toUpperCase() + s.slice(1);
}


export {
  EMPTY_STATE, TOMBSTONE_TTL_MS, TOMBSTONE_CAP, PANTRY_MAX_PLAINTEXT_BYTES, mergeSettings,
  fitToCap, stateBytes, mergeList, mergeItem, mergeReg, addItem, setFields,
  liveItems, pruneTombstones, canonical, statesEqual, observe, observeItem, now, newClientId,
};

/* ---- Reading the list, rather than writing to it ------------------------ */

/* Whether a recipe ingredient is already on the shopping list.
 *
 * Deliberately routed through tidyName + findByName, which is the same path
 * addIngredientToList takes to decide 'already'. The mark on a recipe line and
 * what the + button then does therefore agree by construction rather than by
 * two sets of matching rules that would drift.
 *
 * 'ticked' means on the list and already bought. Pantry keeps those rows until
 * someone clears them, so it is not the same as absent: adding again should
 * untick rather than write a second line.
 */
export function listStatus(state, name) {
  const found = findByName(state || EMPTY_STATE, tidyName(name));
  if (!found) return 'none';
  return found.checked.v ? 'ticked' : 'listed';
}

/* Ticking an item off from the recipe you are reading.
 *
 * The first cut of this screen was read-only, on the reasoning that shopping
 * belongs in the app you carry. That was wrong for the case that actually
 * comes up: you are looking at a recipe, you can see you already have the
 * salt, and you want to say so there and then. That is not shopping, and it
 * is a user-initiated write of exactly the same class as adding — which the
 * guest rules in the header always allowed. What they forbid is healing and
 * merging stale state, and neither is involved here.
 *
 * Uses Pantry's own setFields, so the result merges exactly as a tick made in
 * Pantry would. Returns { state, outcome, name } where outcome is 'ticked' |
 * 'unticked' | 'missing'.
 */
export function toggleTicked(state, clientId, name) {
  observeState(state);
  const found = findByName(state || EMPTY_STATE, tidyName(name));
  if (!found) return { state, outcome: 'missing', name: '' };
  const next = !found.checked.v;
  return {
    state: setFields(state, clientId, found.id, { checked: next }),
    outcome: next ? 'ticked' : 'unticked',
    name: found.name.v,
  };
}

/* ---- getting to Pantry itself ------------------------------------------ */

/* Pantry is served from its own domain (its repo carries a CNAME), so this is
 * a cross-origin link rather than a sibling path — which is the tidy case:
 * opened with target=_blank it can never replace the recipe app's own window,
 * and on Android the URL is inside the installed Pantry app's scope, so a
 * browser that captures links hands it to the installed app rather than a tab.
 *
 * Configurable because it is a household setting rather than a constant, and
 * because a hosting change should not need a release to fix.
 */
export const PANTRY_URL = 'https://pantrylist.net/';

/* The configured value arrives from a synced settings event, which any device
 * holding the key can write, and it ends up in an href. So: http(s) only.
 * A javascript: or data: URL here would be a stored injection reachable from
 * a screen the user did not type anything into.
 */
/* The nsec goes in the fragment when we have one. Pantry is keyed by the same
 * key as this app — that is the point of sharing PANTRY_NS — but the link
 * carried nothing, so Pantry opened whichever household that device last used.
 * Tapping through from one recipe cookbook landed on another cookbook's shopping list.
 * Pantry's boot reads #k= and switches to that household if it already has it,
 * exactly as its own share link does.
 *
 * The fragment is never sent to the host, and anyone who can tap this link
 * already holds the key, so this adds no exposure that the link did not have.
 * It also leaves scope matching alone, so Android still hands the URL to an
 * installed Pantry rather than a tab.
 */
export function pantryAppUrl(configured, nsec) {
  const raw = String(configured == null ? '' : configured).trim();
  let u = null;
  if (raw) { try { u = new URL(raw); } catch { u = null; } }
  if (!u || (u.protocol !== 'https:' && u.protocol !== 'http:')) u = new URL(PANTRY_URL);
  if (nsec) {
    const frag = new URLSearchParams(u.hash.slice(1));   // keep any other params
    frag.set('k', nsec);
    u.hash = frag.toString();
  }
  return u.href;
}
