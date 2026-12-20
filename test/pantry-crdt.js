/* VERBATIM COPY of Pantry's CRDT block — do not edit.
 *
 * Source: CallumVibes/Pantry index.html @ c3aecb1
 * Extracted between the "--- CRDT" banner and the statesEqual line, which is
 * self-contained: no imports, no DOM.
 *
 * This exists so pantry.test.js can check what the recipe app writes to the
 * shopping list against the code that actually reads it, rather than against
 * my reading of that code. If Pantry's CRDT changes, re-extract and re-run.
 */
const TOMBSTONE_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/* --- CRDT (validated: commutative / idempotent / associative merge) -------- */
const EMPTY_STATE = { v: 1, items: {}, history: {}, settings: {} };
const HISTORY_CAP = 60; // keep the payload bounded — plenty for a household
const TOMBSTONE_CAP = 40;  // and the tombstones, for the same reason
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
function mergeSettings(a = {}, b = {}) { const out = { ...a };
  for (const [k, v] of Object.entries(b)) { observe(v.t); if (!out[k] || v.t > out[k].t) out[k] = v; }
  return out; }
function mergeList(a, b) { const items = { ...a.items };
  for (const [id, bi] of Object.entries(b.items)) { observeItem(bi); items[id] = items[id] ? mergeItem(items[id], bi) : bi; }
  return { v: 1, items, history: mergeHistory(a.history, b.history),
    settings: mergeSettings(a.settings, b.settings) }; }
function addItem(s, c, f) { const id = newItemId(); const name = (f.name || '').trim();
  const item = { id, born: now(), name: reg(name, c), qty: reg(f.qty || '', c),
    note: reg(f.note || '', c), cat: reg(f.cat || '', c), checked: reg(false, c), deleted: reg(false, c), prio: reg('', c) };
  const history = { ...(s.history || {}) };
  if (name) history[name.toLowerCase()] = { name, t: now() }; // remember for quick re-add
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
  for (const [id, i] of Object.entries(s.items)) { if (i.deleted.v && i.deleted.t < cutoff) continue; items[id] = i; }
  // Age alone does not bound the payload: an active household makes a
  // tombstone per shop, so a month of use fills the budget however short the
  // visible list is. Pantry caps the count as well; kept in step here.
  const tombs = Object.entries(items).filter(([, i]) => i.deleted.v);
  if (tombs.length > TOMBSTONE_CAP) {
    tombs.sort((a, b) => b[1].deleted.t - a[1].deleted.t);
    for (const [id] of tombs.slice(TOMBSTONE_CAP)) delete items[id];
  }
  const hist = Object.fromEntries(Object.entries(s.history || {}).sort((a, b) => b[1].t - a[1].t).slice(0, HISTORY_CAP));
  return { v: 1, items, history: hist, settings: s.settings || {} }; }
const PANTRY_MAX_PLAINTEXT_BYTES = 40960;   // Pantry's own cap; the relay cliff edge
const stateBytes = (s) => new TextEncoder().encode(JSON.stringify(s)).length;
/* Vendored from Pantry, like the rest of this file. A delete only sets a
 * tombstone, so it keeps the item's full cost until the TTL expires; when the
 * payload will not fit, Pantry drops tombstones oldest-first until it does,
 * aiming below the cap rather than at it so the next item does not trip the
 * limit again. */
function fitToCap(s, cap = PANTRY_MAX_PLAINTEXT_BYTES) {
  if (stateBytes(s) <= cap) return s;
  const target = Math.floor(cap * 0.9);
  const oldest = Object.entries(s.items)
    .filter(([, i]) => i.deleted.v)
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
  return Object.values(s.history || {}).filter((e) => !e.hidden).sort((a, b) => b.t - a.t).slice(0, cap).map((e) => e.name); }
// Forgetting a suggestion is a hidden-tombstone (LWW by t), so the "forget"
// wins over other devices' copies instead of being resurrected on merge.
function forgetName(s, name) { const key = name.toLowerCase(); const cur = (s.history || {})[key];
  return { v: 1, items: s.items, settings: s.settings || {},
    history: { ...(s.history || {}), [key]: { name: cur ? cur.name : name, t: now(), hidden: true } } }; }
function rememberName(s, name) { const key = name.toLowerCase();
  return { v: 1, items: s.items, settings: s.settings || {},
    history: { ...(s.history || {}), [key]: { name, t: now() } } }; }
function canonical(x) { if (x === null || typeof x !== 'object') return JSON.stringify(x);
  if (Array.isArray(x)) return `[${x.map(canonical).join(',')}]`;
  return `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${canonical(x[k])}`).join(',')}}`; }
const statesEqual = (a, b) => canonical(a) === canonical(b);

export {
  EMPTY_STATE, HISTORY_CAP, NOPRIO, TOMBSTONE_TTL_MS, TOMBSTONE_CAP, mergeSettings,
  PANTRY_MAX_PLAINTEXT_BYTES, fitToCap, stateBytes,
  reg, mergeReg, mergeItem, observeItem, mergeHistory, mergeList,
  addItem, setFields, setChecked, setQty, setName, removeItem,
  liveItems, pruneTombstones, recentNames, canonical, statesEqual,
  newItemId, newClientId, now, observe,
};
