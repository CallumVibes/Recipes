/* Cooking mode tests.  node cooking.test.js */
import { groupSteps, parseStepDuration, formatClock, durationLabel, timerRows, timerLabelFor,
} from './cooking.js';
import { canonical } from './crdt.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) pass++; else { fail++; console.log(`  FAIL  ${name}${extra ? `\n        ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);
const eq = (a, b) => canonical(a) === canonical(b);

section('grouping steps');
{
  const g = groupSteps([
    'For the sauce:',
    'Blend the tomatoes.',
    'Season well.',
    'To assemble',
    'Layer it up.',
  ]);
  ok('headings do not become steps', g.length === 3, JSON.stringify(g.map((x) => x.text)));
  ok('first heading attaches to its steps', g[0].label === 'For the sauce' && g[1].label === 'For the sauce');
  ok('second heading takes over', g[2].label === 'To assemble');
  ok('trailing colon stripped', !g[0].label.endsWith(':'));

  ok('steps with no headings are untouched',
    eq(groupSteps(['Heat the oil.', 'Add the onion.']).map((x) => x.label), ['', '']));
  ok('blank entries dropped', groupSteps(['Heat the oil.', '', '   ', 'Serve.']).length === 2);

  // A long sentence ending in a colon is a step, not a heading.
  const long = 'Combine everything in the bowl and mix until you have a smooth batter with no lumps:';
  ok('a long line ending in a colon is still a step', groupSteps([long]).length === 1);
  // "Fold the mixture." starts with F but is a sentence.
  ok('a sentence beginning with "to" is not a heading',
    groupSteps(['To the pan, add the garlic and cook briefly.']).length === 1);

  ok('a recipe of nothing but headings still shows something',
    groupSteps(['For the sauce:', 'To serve:']).length === 2);
  ok('empty in, empty out', groupSteps([]).length === 0 && groupSteps(null).length === 0);
}

section('finding a timer in a step');
{
  const d = parseStepDuration;
  ok('minutes', d('Simmer for 25 minutes.') === 25 * 60);
  ok('mins abbreviated', d('Cook 10 mins until soft') === 600);
  ok('a single minute', d('Fry for 1 minute') === 60);
  ok('seconds', d('Blitz for 30 seconds') === 30);
  ok('hours', d('Bake for 2 hours') === 7200);
  ok('hr abbreviated', d('Rest 1 hr') === 3600);
  ok('decimal hours', d('Cook for 1.5 hours') === 5400);
  ok('vulgar fraction', d('Simmer for 1½ hours') === 5400);
  ok('range takes the lower bound', d('Cook for 20-25 minutes') === 20 * 60);
  ok('en-dash range', d('Cook for 20–25 minutes') === 20 * 60);
  ok('"to" range', d('Bake 25 to 30 minutes') === 25 * 60);
  ok('"or" range', d('Fry 3 or 4 minutes') === 180);
  ok('half an hour', d('Leave for half an hour') === 1800);
  ok('an hour', d('Prove for an hour') === 3600);
  ok('an hour and a half', d('Leave for an hour and a half') === 5400);

  ok('oven temperature is not a duration', d('Preheat the oven to 200C') === null);
  ok('temperature then time finds the time', d('Heat the oven to 180C and bake for 25 minutes') === 25 * 60);
  ok('a quantity is not a duration', d('Add 200g of flour') === null);
  ok('no time at all', d('Season to taste.') === null);
  ok('empty', d('') === null && d(null) === null);
  ok('overnight proving is not offered as a timer', d('Leave to prove for 12 hours') === null);
  ok('six hours is still offered', d('Cook for 6 hours') === 6 * 3600);
  ok('zero is refused', d('Cook for 0 minutes') === null);
  ok('the first duration wins', d('Fry 2 minutes, then simmer 40 minutes') === 120);
}

section('clock formatting');
{
  ok('under an hour', formatClock(1500) === '25:00');
  ok('seconds padded', formatClock(65) === '1:05');
  ok('over an hour', formatClock(5400) === '1:30:00');
  ok('zero', formatClock(0) === '0:00');
  ok('negative clamps', formatClock(-5) === '0:00');

  ok('label minutes', durationLabel(1500) === '25 min');
  ok('label hours', durationLabel(7200) === '2 hr');
  ok('label mixed', durationLabel(5400) === '1 hr 30 min');
  ok('label seconds', durationLabel(30) === '30 sec');
}

section('section labels that are not steps');
{
  // Straight off the tablet: "Method" was showing as step 1 of 6.
  const g = groupSteps([
    'Method',
    'Soften the vegetables. Heat the oil in a large saucepan.',
    'Simmer for 25 minutes.',
  ]);
  ok('"Method" is not a step', g.length === 2, JSON.stringify(g.map((x) => x.text)));
  ok('the real first step is first', g[0].text.startsWith('Soften'));
  ok('and it carries no stray label', g[0].label === '');

  for (const h of ['Ingredients', 'INSTRUCTIONS', 'Directions:', 'Preparation', 'You will need', 'Notes', 'Tips']) {
    ok(`"${h}" is treated as a heading`, groupSteps([h, 'Do the thing.']).length === 1, h);
  }
  ok('a heading with a full stop is still a heading', groupSteps(['Method.', 'Do it.']).length === 1);
  ok('"Note the colour as it cooks." is a real step',
    groupSteps(['Note the colour as it cooks.']).length === 1);
  ok('"Steps" alone is a heading but "Steep the tea" is not',
    groupSteps(['Steps', 'Steep the tea for 4 minutes.']).length === 1);
}

section('more than one timer at a time');
{
  const T0 = 1_000_000;
  const at = (id, secs, label) => ({ id, endsAt: T0 + secs * 1000, label });

  let rows = timerRows([at('a', 600, '10 min'), at('b', 120, '2 min')], T0);
  ok('the one finishing soonest comes first', rows.map((r) => r.id).join() === 'b,a');
  ok('seconds left are counted from the target', rows[0].left === 120 && rows[1].left === 600);
  ok('neither is ringing yet', !rows[0].ringing && !rows[1].ringing);
  ok('labels survive', rows[0].label === '2 min');

  rows = timerRows([at('a', 600, '10 min'), at('b', -5, '2 min')], T0);
  ok('a finished timer rings', rows[0].ringing && rows[0].id === 'b');
  ok('and never counts past zero', rows[0].left === 0);
  ok('a ringing timer sorts above a running one', rows.map((r) => r.id).join() === 'b,a');

  ok('nothing in, nothing out', timerRows([], T0).length === 0 && timerRows(null, T0).length === 0);
  ok('equal timers are still ordered the same way every tick',
    timerRows([at('b', 60), at('a', 60)], T0).map((r) => r.id).join() === 'a,b');

  // Labels
  ok('the duration is label enough on its own', timerLabelFor(600, 2, []) === '10 min');
  ok('a second timer of the same length says which step it came from',
    timerLabelFor(600, 2, [{ label: '10 min' }]) === '10 min \u00b7 step 3');
  ok('a different length needs no disambiguating',
    timerLabelFor(120, 2, [{ label: '10 min' }]) === '2 min');
  ok('no step to name means no suffix', timerLabelFor(600, null, [{ label: '10 min' }]) === '10 min');
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
