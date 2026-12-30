/* Household settings that travel with the key.
 *
 * The proxy address was kept in IndexedDB, so every device had to be told it
 * separately — which is odd in an app whose whole premise is that the key
 * carries everything. These live in their own replaceable event under a
 * derived d tag, exactly like a recipe, and merge with the same LWW register.
 *
 * What goes in here: things that describe the household's setup, not the
 * device's. The proxy address and the chosen model qualify. The auth secret
 * does NOT — it is derived from the key, so every device already has it, and
 * writing it anywhere would be storing a credential for no reason.
 */
import { reg, mergeReg, observe } from './crdt.js';

/* 'suggestions' is 'off' or absent-meaning-on. Household state like the rest
 * of these, so turning the dinner suggestions off for a cookbook turns them
 * off on every device holding that key — the same contract proxyUrl has. */
export const SETTINGS_FIELDS = ['proxyUrl', 'visionModel', 'pantryUrl', 'suggestions', 'staples'];
const MISSING = { v: '', t: 0, c: '' };

export const EMPTY_SETTINGS = {};

export function settingValue(doc, key) {
  const f = doc && doc[key];
  return f && typeof f.v === 'string' ? f.v : '';
}

export function setSetting(doc, clientId, key, value) {
  if (!SETTINGS_FIELDS.includes(key)) return doc || {};
  return { ...(doc || {}), [key]: reg(String(value == null ? '' : value), clientId) };
}

export function mergeSettings(a, b) {
  const out = { ...(a || {}) };
  for (const k of SETTINGS_FIELDS) {
    const x = (a || {})[k], y = (b || {})[k];
    if (!x && !y) continue;
    out[k] = mergeReg(x || MISSING, y || MISSING);
  }
  return out;
}

/* Pull our clock past a document we did not write, so the next local change
 * beats it rather than silently losing — the same trap as the shopping list. */
export function observeSettings(doc) {
  for (const k of SETTINGS_FIELDS) {
    const f = (doc || {})[k];
    if (f && typeof f.t === 'number') observe(f.t);
  }
}

export function isSettingsPayload(p) {
  if (!p || p.v !== 1 || p.k !== 'settings' || !p.s || typeof p.s !== 'object') return false;
  for (const k of SETTINGS_FIELDS) {
    const f = p.s[k];
    if (f === undefined) continue;
    if (!f || typeof f !== 'object' || typeof f.t !== 'number' || typeof f.v !== 'string') return false;
  }
  return true;
}
