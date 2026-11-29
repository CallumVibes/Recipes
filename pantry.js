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

const EMPTY_STATE = { v: 1, items: {}, history: {} };
const HISTORY_CAP = 60; // keep the payload bounded — plenty for a household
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
function mergeItem(a, b) { return { id: a.id, born: Math.min(a.born, b.born),
  name: mergeReg(a.name, b.name), qty: mergeReg(a.qty, b.qty), note: mergeReg(a.note, b.note),
  cat: mergeReg(a.cat, b.cat), checked: mergeReg(a.checked, b.checked), deleted: mergeReg(a.deleted, b.deleted),
  prio: mergeReg(a.prio || NOPRIO, b.prio || NOPRIO) }; }
function observeItem(i) { for (const k of ['name','qty','note','cat','checked','deleted','prio']) { const r = i[k]; if (r) observe(r.t); } }
function mergeHistory(a = {}, b = {}) { const out = { ...a };
  for (const [k, v] of Object.entries(b)) { observe(v.t); if (!out[k] || v.t > out[k].t) out[k] = v; }
  return out; }
function mergeList(a, b) { const items = { ...a.items };
  for (const [id, bi] of Object.entries(b.items)) { observeItem(bi); items[id] = items[id] ? mergeItem(items[id], bi) : bi; }
  return { v: 1, items, history: mergeHistory(a.history, b.history) }; }
function addItem(s, c, f) { const id = newItemId(); const name = (f.name || '').trim();
  const item = { id, born: now(), name: reg(name, c), qty: reg(f.qty || '', c),
    note: reg(f.note || '', c), cat: reg(f.cat || '', c), checked: reg(false, c), deleted: reg(false, c), prio: reg('', c) };
  const history = { ...(s.history || {}) };
  if (name) history[name.toLowerCase()] = { name, t: now() }; // remember for quick re-add
  return { v: 1, items: { ...s.items, [id]: item }, history }; }
function setFields(s, c, id, patch) { const cur = s.items[id]; if (!cur) return s;
  const next = { ...cur }; for (const [k, v] of Object.entries(patch)) next[k] = reg(v, c);
  return { v: 1, items: { ...s.items, [id]: next }, history: s.history || {} }; }
const setChecked = (s, c, id, v) => setFields(s, c, id, { checked: v });
const setQty = (s, c, id, v) => setFields(s, c, id, { qty: v });
const setName = (s, c, id, v) => setFields(s, c, id, { name: v.trim() });
const setPrio = (s, c, id, v) => setFields(s, c, id, { prio: v });
const removeItem = (s, c, id) => setFields(s, c, id, { deleted: true });
const restoreItem = (s, c, id) => setFields(s, c, id, { deleted: false });
// One flag: urgent (red) or not. Urgent unchecked items rise to the top;
// checked items always sink below, and their priority is ignored.
const isUrgent = (i) => (i.prio && i.prio.v) === 'red';
function visibleItems(s) { return Object.values(s.items).filter((i) => !i.deleted.v).sort((a, b) => {
  if (a.checked.v !== b.checked.v) return a.checked.v ? 1 : -1;
  const u = (b.checked.v ? 0 : (isUrgent(b) ? 1 : 0)) - (a.checked.v ? 0 : (isUrgent(a) ? 1 : 0));
  if (u) return u;
  const cat = a.cat.v.localeCompare(b.cat.v); if (cat) return cat; return a.born - b.born; }); }
function pruneTombstones(s, ttl = TOMBSTONE_TTL_MS) { const cutoff = Date.now() - ttl; const items = {};
  for (const [id, i] of Object.entries(s.items)) { if (i.deleted.v && i.deleted.t < cutoff) continue; items[id] = i; }
  const hist = Object.fromEntries(Object.entries(s.history || {}).sort((a, b) => b[1].t - a[1].t).slice(0, HISTORY_CAP));
  return { v: 1, items, history: hist }; }
function recentNames(s, cap = 40) {
  return Object.values(s.history || {}).filter((e) => !e.hidden).sort((a, b) => b.t - a.t).slice(0, cap).map((e) => e.name); }
// Forgetting a suggestion is a hidden-tombstone (LWW by t), so the "forget"
// wins over other devices' copies instead of being resurrected on merge.
function forgetName(s, name) { const key = name.toLowerCase(); const cur = (s.history || {})[key];
  return { v: 1, items: s.items, history: { ...(s.history || {}), [key]: { name: cur ? cur.name : name, t: now(), hidden: true } } }; }
function rememberName(s, name) { const key = name.toLowerCase();
  return { v: 1, items: s.items, history: { ...(s.history || {}), [key]: { name, t: now() } } }; }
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

/* Pantry capitalises its built-in vocabulary; ingredient names off a recipe
 * arrive lowercase mid-sentence ("plain flour"). Sentence-case them so the
 * list doesn't end up a mix of both. Anything already capitalised is left be. */
export function tidyName(name) {
  const s = String(name == null ? '' : name).trim().replace(/\s+/g, ' ');
  if (!s) return '';
  // Drop trailing preparation notes — "onions, finely sliced" is "onions" on a
  // shopping list. Take the first segment that has anything in it, so a
  // leading comma does not win.
  const head = s.split(',').map((x) => x.trim()).find(Boolean) || '';
  if (!head) return '';
  if (/[A-Z]/.test(head[0])) return head;
  return head[0].toUpperCase() + head.slice(1);
}

export {
  EMPTY_STATE, TOMBSTONE_TTL_MS, mergeList, mergeItem, mergeReg, addItem, setFields,
  visibleItems, pruneTombstones, canonical, statesEqual, observe, observeItem, now, newClientId,
};
