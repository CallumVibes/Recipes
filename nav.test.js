/* Back-navigation tests.  node nav.test.js */
import { backFrom } from './nav.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) pass++; else { fail++; console.log(`  FAIL  ${name}${extra ? `\n        ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

section('back never leaves the app');
{
  // The bug: in an installed PWA there is nothing behind the window, so a back
  // press that is not handled here unloads the document and leaves a white
  // screen that only a force-close recovers from.
  for (const screen of ['list', 'setup', 'loading']) {
    ok(`${screen} stays put`, backFrom({ screen }) === null);
  }
  ok('an unknown screen stays put rather than guessing', backFrom({ screen: 'wat' }) === null);
  ok('no state at all stays put', backFrom(null) === null && backFrom({}) === null);
}

section('from cooking mode');
{
  const open = backFrom({ screen: 'cook', drawerOpen: true, viewing: 'r1' });
  ok('the drawer closes first', open.drawerOpen === false && open.screen === undefined,
    JSON.stringify(open));
  ok('and the screen stays awake while it does', !open.releaseWake);

  const out = backFrom({ screen: 'cook', drawerOpen: false, viewing: 'r1' });
  ok('then back leaves cooking for the recipe', out.screen === 'view');
  ok('and releases the wake lock', out.releaseWake === true);
  ok('the recipe is not cleared on the way out', out.viewing === undefined);
}

section('from import');
{
  const fromNew = backFrom({ screen: 'import', cameFrom: 'edit', editing: { id: 'd1' } });
  ok('import opened from a new recipe returns to it', fromNew.screen === 'edit');
  ok('and clears the marker', fromNew.cameFrom === null);

  const standalone = backFrom({ screen: 'import', cameFrom: null, editing: null });
  ok('otherwise it returns to the list', standalone.screen === 'list');
  ok('import with a marker but no draft still goes to the list',
    backFrom({ screen: 'import', cameFrom: 'edit', editing: null }).screen === 'list');
}

section('from edit');
{
  const fromView = backFrom({ screen: 'edit', returnTo: 'view', viewing: 'r1' });
  ok('editing a recipe returns to that recipe', fromView.screen === 'view');
  ok('and drops the draft', fromView.editing === null);

  ok('a new recipe returns to the list',
    backFrom({ screen: 'edit', returnTo: 'list' }).screen === 'list');
  ok('returnTo view with nothing to return to falls back to the list',
    backFrom({ screen: 'edit', returnTo: 'view', viewing: null }).screen === 'list');
}

section('from view and diagnostics');
{
  for (const screen of ['view', 'diag']) {
    const p = backFrom({ screen, viewing: 'r1', editing: { id: 'x' } });
    ok(`${screen} goes to the list`, p.screen === 'list');
    ok(`${screen} clears the open recipe`, p.viewing === null);
    ok(`${screen} clears any draft`, p.editing === null);
  }
}

section('repeated presses settle');
{
  // Mash it, the way anyone does when an app has just eaten itself.
  let st = { screen: 'cook', drawerOpen: true, viewing: 'r1', returnTo: 'view' };
  const seen = [];
  for (let i = 0; i < 8; i++) {
    const patch = backFrom(st);
    if (patch === null) { seen.push('stay'); continue; }
    st = { ...st, ...patch };
    seen.push(patch.drawerOpen === false && !patch.screen ? 'drawer-closed' : st.screen);
  }
  ok('cook -> drawer closed -> view -> list, then nothing',
    seen.join(' > ') === 'drawer-closed > view > list > stay > stay > stay > stay > stay', seen.join(' > '));
}

/* The shopping list is a leaf like the recipe view: it hangs off the list and
 * has nothing below it, so back from it goes home rather than deeper. */
ok('back from the shopping list goes to the list',
  backFrom({ screen: 'shop' }).screen === 'list');
ok('and clears whatever was being viewed',
  backFrom({ screen: 'shop', viewing: 'abc' }).viewing === null);


/* The recovery screen is terminal like setup: there is nothing above it, and
 * walking off the end of the stack is what blanked the app in a PWA. */
ok('back from the recovery screen stays put', backFrom({ screen: 'recover' }) === null);


console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
