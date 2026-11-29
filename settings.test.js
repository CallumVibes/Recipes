/* Household settings tests.  node settings.test.js */
import {
  setSetting, mergeSettings, settingValue, isSettingsPayload, observeSettings,
  EMPTY_SETTINGS, SETTINGS_FIELDS,
} from './settings.js';
import { canonical, equal } from './crdt.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) pass++; else { fail++; console.log(`  FAIL  ${name}${extra ? `\n        ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

section('setting and reading');
{
  const d = setSetting(EMPTY_SETTINGS, 'aaaa', 'proxyUrl', 'https://p.example');
  ok('stores the value', settingValue(d, 'proxyUrl') === 'https://p.example');
  ok('unset fields read as empty', settingValue(d, 'visionModel') === '');
  ok('an unknown key is ignored', equal(setSetting(d, 'aaaa', 'nonsense', 'x'), d));
  ok('null becomes empty, not "null"', settingValue(setSetting(d, 'a', 'proxyUrl', null), 'proxyUrl') === '');
  ok('reading from nothing is safe', settingValue(null, 'proxyUrl') === '' && settingValue({}, 'x') === '');
}

section('merging across devices');
{
  const base = setSetting(EMPTY_SETTINGS, 'tablet', 'proxyUrl', 'https://old.example');
  const phone = setSetting(base, 'phone', 'proxyUrl', 'https://new.example');
  const m1 = mergeSettings(base, phone), m2 = mergeSettings(phone, base);
  ok('the later write wins', settingValue(m1, 'proxyUrl') === 'https://new.example');
  ok('commutative', equal(m1, m2), canonical(m1));
  ok('idempotent', equal(mergeSettings(m1, m1), m1));

  // Different devices setting different fields must not clobber each other.
  const a = setSetting(EMPTY_SETTINGS, 'tablet', 'proxyUrl', 'https://p.example');
  const b = setSetting(EMPTY_SETTINGS, 'phone', 'visionModel', 'some/model');
  const both = mergeSettings(a, b);
  ok('concurrent edits to different fields both survive',
    settingValue(both, 'proxyUrl') === 'https://p.example' && settingValue(both, 'visionModel') === 'some/model');
  ok('and in either order', equal(both, mergeSettings(b, a)));
  ok('merging with nothing is safe',
    equal(mergeSettings(a, null), a) && equal(mergeSettings(null, a), a));

  // A device whose clock is behind must not win just by writing later.
  const future = { proxyUrl: { v: 'https://theirs.example', t: Date.now() + 3600_000, c: 'phone' } };
  observeSettings(future);
  const ours = setSetting(future, 'tablet', 'proxyUrl', 'https://ours.example');
  ok('a local write after observing a future document still wins',
    settingValue(mergeSettings(future, ours), 'proxyUrl') === 'https://ours.example');
}

section('payload validation');
{
  const d = setSetting(EMPTY_SETTINGS, 'aaaa', 'proxyUrl', 'https://p.example');
  ok('accepts a settings payload', isSettingsPayload({ v: 1, k: 'settings', s: d }));
  ok('rejects a recipe', !isSettingsPayload({ v: 1, k: 'recipe', r: {} }));
  ok("rejects Pantry's list", !isSettingsPayload({ v: 1, items: {}, history: {} }));
  ok('rejects a mangled register', !isSettingsPayload({ v: 1, k: 'settings', s: { proxyUrl: 'x' } }));
  ok('rejects a non-string value', !isSettingsPayload({ v: 1, k: 'settings', s: { proxyUrl: { v: 5, t: 1, c: 'a' } } }));
  ok('an empty settings document is valid', isSettingsPayload({ v: 1, k: 'settings', s: {} }));
  ok('rejects null', !isSettingsPayload(null));
  ok('tolerates a field added in a later build',
    isSettingsPayload({ v: 1, k: 'settings', s: { ...d, somethingNew: { v: 'x', t: 1, c: 'a' } } }));
}

section('the fields are the ones the app uses');
{
  ok('proxy address syncs', SETTINGS_FIELDS.includes('proxyUrl'));
  ok('model choice syncs', SETTINGS_FIELDS.includes('visionModel'));
  // The auth secret is derived from the household key, so every device already
  // has it. Syncing it would be storing a credential for no reason.
  ok('the auth secret is not a synced setting', !SETTINGS_FIELDS.includes('authSecret'));
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
