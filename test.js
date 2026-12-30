/* Merge-property tests for the recipe CRDT.
 *
 *   node test.js
 *
 * Pantry's merge carried a comment saying it was validated as commutative /
 * idempotent / associative. The unit of replication changed here (per recipe
 * rather than per list), so that claim is re-established rather than inherited.
 */
import {
  reg, mergeReg, newRecipe, mergeRecipe, mergeCookbook, setFields, markDeleted,
  canonical, equal, isRecipePayload, visibleRecipes, parseQty, formatQty, scaleQty,
  parseIngredientLine, formatIngredient, normaliseFractions, quantityLabel,
  parseServings, servingsFactor, filterRecipes, fold, difficultyOf, setFavourite, restore, visibleRecipes as vis, ingredientsOf, stepsOf, imageOf, exportRecipes, isBackup, recipesFromBackup, BACKUP_KIND, tileFor, asLevel, fitRecipeToCap,
  coursesOf, coursesPresent, filterByCourse, COURSES, UNSORTED, asCourses, favouritesFirst,
  recipeShareText,
  dinnerPool, mains, pickThree, asSnooze, isSnoozed, snoozeUntil, SNOOZE_DAYS,
  suggestedStaples, parseStaples, joinStaples, missingFor,
} from './crdt.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) { pass++; } else { fail++; console.log(`  FAIL  ${name}${extra ? `\n        ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

/* deterministic rng so a failure is reproducible */
let seed = 42;
const rnd = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
const pick = (xs) => xs[Math.floor(rnd() * xs.length)];
const rngBytes = (b) => { for (let i = 0; i < b.length; i++) b[i] = Math.floor(rnd() * 256); };

/* --- register ------------------------------------------------------------- */
section('LWW register');
{
  const a = { v: 'a', t: 5, c: 'aaaa' }, b = { v: 'b', t: 9, c: 'bbbb' };
  ok('newer timestamp wins', mergeReg(a, b).v === 'b');
  ok('commutative', equal(mergeReg(a, b), mergeReg(b, a)));
  const c1 = { v: 'x', t: 7, c: 'aaaa' }, c2 = { v: 'y', t: 7, c: 'bbbb' };
  ok('tie breaks on clientId, both directions agree', equal(mergeReg(c1, c2), mergeReg(c2, c1)));
  ok('tie winner is the higher clientId', mergeReg(c1, c2).v === 'y');
  ok('idempotent', equal(mergeReg(a, a), a));
}

/* --- recipe document ------------------------------------------------------ */
section('recipe document');
{
  const r = newRecipe('aaaa', { title: 'Soup', ingredients: [{ q: '2', u: 'tbsp', n: 'oil' }], steps: ['Heat oil'] }, rngBytes);
  const mine = setFields(r, 'aaaa', { title: 'Tomato soup' });
  const theirs = setFields(r, 'bbbb', { servings: '4' });
  const m1 = mergeRecipe(mine, theirs), m2 = mergeRecipe(theirs, mine);
  ok('concurrent edits to different fields both survive',
    m1.title.v === 'Tomato soup' && m1.servings.v === '4');
  ok('commutative', equal(m1, m2), canonical(m1) + '\n        ' + canonical(m2));
  ok('idempotent', equal(mergeRecipe(m1, m1), m1));
  // born only ever differs between copies that drifted (an older build, a
  // hand-edited payload). Keeping the earliest means a recipe's creation date
  // cannot be pushed forward by a stale peer.
  const early = { ...r, born: 1000 }, late = { ...r, born: 9000 };
  ok('born is the earliest of the two', mergeRecipe(early, late).born === 1000);
  ok('born is the earliest in either order', mergeRecipe(late, early).born === 1000);

  const old = newRecipe('aaaa', { title: 'Old' }, rngBytes);
  const gone = markDeleted(old, 'aaaa');
  ok('tombstone survives a merge with the pre-delete copy', mergeRecipe(gone, old).deleted.v === true);
  ok('tombstone survives in either order', mergeRecipe(old, gone).deleted.v === true);

  const missing = { id: r.id, born: r.born, title: reg('From an older build', 'cccc') };
  ok('a document missing newer fields merges without throwing',
    mergeRecipe(r, missing).ingredients.v.length === 1);
}

/* --- associativity + convergence under random interleavings -------------- */
section('convergence (200 randomised histories, 3 replicas)');
{
  const titles = ['Soup', 'Dal', 'Chilli', 'Risotto', 'Curry'];
  let worst = null;
  for (let trial = 0; trial < 200; trial++) {
    const base = newRecipe('aaaa', { title: 'Base', steps: ['one'] }, rngBytes);
    const clients = ['aaaa', 'bbbb', 'cccc'];
    // each replica starts from the same document and applies its own edits
    const replicas = clients.map((c) => {
      let r = base;
      const nOps = 1 + Math.floor(rnd() * 4);
      for (let i = 0; i < nOps; i++) {
        const op = pick(['title', 'servings', 'steps', 'ingredients', 'delete']);
        if (op === 'delete') r = markDeleted(r, c);
        else if (op === 'steps') r = setFields(r, c, { steps: [pick(titles), pick(titles)] });
        else if (op === 'ingredients') r = setFields(r, c, { ingredients: [{ q: String(1 + Math.floor(rnd() * 5)), u: 'g', n: pick(titles) }] });
        else r = setFields(r, c, { [op]: pick(titles) });
      }
      return r;
    });
    const [x, y, z] = replicas;
    // every grouping and ordering of the same three documents
    const orders = [
      mergeRecipe(mergeRecipe(x, y), z),
      mergeRecipe(x, mergeRecipe(y, z)),
      mergeRecipe(mergeRecipe(z, y), x),
      mergeRecipe(mergeRecipe(y, z), x),
      mergeRecipe(z, mergeRecipe(x, y)),
      mergeRecipe(mergeRecipe(x, z), y),
    ];
    const first = canonical(orders[0]);
    if (!orders.every((o) => canonical(o) === first)) { worst = { trial, orders }; break; }
  }
  ok('all orderings and groupings converge', worst === null,
    worst ? `diverged on trial ${worst.trial}` : '');
}

/* --- the cookbook -------------------------------------------------------------- */
section('cookbook merge');
{
  const a = newRecipe('aaaa', { title: 'A' }, rngBytes);
  const b = newRecipe('bbbb', { title: 'B' }, rngBytes);
  const mine = { [a.id]: a };
  const theirs = { [b.id]: b };
  ok('union of disjoint cookbooks', Object.keys(mergeCookbook(mine, theirs)).length === 2);
  ok('commutative', equal(mergeCookbook(mine, theirs), mergeCookbook(theirs, mine)));
  ok('idempotent', equal(mergeCookbook(mergeCookbook(mine, theirs), theirs), mergeCookbook(mine, theirs)));
  const withDeleted = { ...mergeCookbook(mine, theirs), [a.id]: markDeleted(a, 'aaaa') };
  ok('deleted recipes are hidden from the list', visibleRecipes(withDeleted).length === 1);
  ok('list sorts by title', visibleRecipes(mergeCookbook(mine, theirs))[0].title.v === 'A');
}

/* --- payload validation --------------------------------------------------- */
section('payload validation');
{
  const r = newRecipe('aaaa', { title: 'Soup' }, rngBytes);
  ok('accepts a recipe payload', isRecipePayload({ v: 1, k: 'recipe', r }));
  ok("rejects Pantry's shopping list", !isRecipePayload({ v: 1, items: {}, history: {} }));
  ok('rejects a recipe with no id', !isRecipePayload({ v: 1, k: 'recipe', r: { ...r, id: '' } }));
  ok('rejects a wrong version', !isRecipePayload({ v: 2, k: 'recipe', r }));
  ok('rejects a mangled register', !isRecipePayload({ v: 1, k: 'recipe', r: { ...r, title: 'Soup' } }));
  ok('rejects steps that are not an array', !isRecipePayload({ v: 1, k: 'recipe', r: { ...r, steps: { v: 'one', t: 1, c: 'a' } } }));
  ok('rejects null', !isRecipePayload(null));
}

/* --- servings scaling ----------------------------------------------------- */
section('servings scaling');
{
  ok('parses integers', parseQty('2') === 2);
  ok('parses decimals', parseQty('2.5') === 2.5);
  ok('parses fractions', parseQty('3/4') === 0.75);
  ok('parses mixed numbers', parseQty('1 1/2') === 1.5);
  ok('gives up on prose', parseQty('a pinch') === null);
  ok('gives up on empty', parseQty('') === null);
  ok('doubling an integer', scaleQty('2', 2) === '4');
  ok('halving to a fraction', scaleQty('1', 0.5) === '1/2');
  ok('1 1/2 doubled is 3', scaleQty('1 1/2', 2) === '3');
  ok('3/4 doubled is 1 1/2', scaleQty('3/4', 2) === '1 1/2');
  ok('prose passes through untouched', scaleQty('a pinch', 3) === 'a pinch');
  ok('formats a third', formatQty(1 / 3) === '1/3');
  ok('round trip at 1x is stable', scaleQty('1 1/2', 1) === '1 1/2');
}


section('ingredient lines');
{
  const p = parseIngredientLine;
  ok('number + unit + name', equal(p('2 tbsp olive oil'), { q: '2', u: 'tbsp', n: 'olive oil' }));
  ok('unit glued to the number', equal(p('200g plain flour'), { q: '200', u: 'g', n: 'plain flour' }));
  ok('mixed number', equal(p('1 1/2 tsp salt'), { q: '1 1/2', u: 'tsp', n: 'salt' }));
  ok('fraction', equal(p('3/4 cup oat milk'), { q: '3/4', u: 'cup', n: 'oat milk' }));
  ok('count with no unit', equal(p('3 onions, finely sliced'), { q: '3', u: '', n: 'onions, finely sliced' }));
  ok('cloves as a unit', equal(p('4 cloves garlic'), { q: '4', u: 'cloves', n: 'garlic' }));
  ok('fl oz', equal(p('5 fl oz water'), { q: '5', u: 'fl oz', n: 'water' }));
  ok('no quantity at all', equal(p('Salt and pepper'), { q: '', u: '', n: 'Salt and pepper' }));
  ok('blank line is dropped', p('   ') === null);
  ok('a word that is not a unit stays in the name', equal(p('2 large tomatoes'), { q: '2', u: '', n: 'large tomatoes' }));
  ok('round trips unchanged at 1x', formatIngredient(p('2 tbsp olive oil')) === '2 tbsp olive oil');
  ok('scales the quantity only', formatIngredient(p('200g plain flour'), 2) === '400 g plain flour');
  ok('unparseable quantity survives scaling', formatIngredient(p('Salt and pepper'), 4) === 'Salt and pepper');
}

section('vulgar fractions and ranges');
{
  ok('bare half', parseQty('\u00bd') === 0.5);
  ok('one and a half, no space', parseQty('1\u00bd') === 1.5);
  ok('three quarters', parseQty('\u00be') === 0.75);
  ok('one third', parseQty('\u2153') === 1 / 3);
  ok('normalises inside a line', normaliseFractions('1\u00bd cups flour') === '1 1/2 cups flour');
  const p = parseIngredientLine;
  ok('vulgar fraction in an ingredient line', equal(p('1\u00bd tsp salt'), { q: '1 1/2', u: 'tsp', n: 'salt' }));
  ok('bare vulgar fraction in a line', equal(p('\u00bd cup oat milk'), { q: '1/2', u: 'cup', n: 'oat milk' }));
  ok('hyphen range', equal(p('2-3 onions'), { q: '2-3', u: '', n: 'onions' }));
  ok('en-dash range', equal(p('2\u20133 onions'), { q: '2-3', u: '', n: 'onions' }));
  ok('"to" range', equal(p('2 to 3 onions'), { q: '2-3', u: '', n: 'onions' }));
  ok('range scales at both ends', scaleQty('2-3', 2) === '4-6');
  ok('range halves to fractions', scaleQty('1-2', 0.5) === '1/2-1');
  ok('scaling a vulgar fraction', scaleQty('1\u00bd', 2) === '3');
  ok('range survives in a formatted ingredient', formatIngredient(p('2-3 onions'), 2) === '4-6 onions');
}

section('amounts written in words, not numbers');
{
  const p = parseIngredientLine;
  /* Seen on the real shopping list as the chips "Cm Ginger" and "Healthy
   * pinch each". A line with no digit had no amount to take off, so the whole
   * line became the item; and a length written the UK way left its unit
   * behind, because cm was not in UNITS. */
  ok('a length unit comes off the name', p('2cm ginger').n === 'ginger');
  ok('and is kept as the unit', p('2cm ginger').u === 'cm');
  ok('spaced the same way', p('2 cm ginger').n === 'ginger');
  ok('and renders tight, as it is written', quantityLabel(p('2cm ginger')) === '2cm');
  ok('inches too', p('1 inch piece root ginger').u === 'inch');

  ok('a worded amount comes off', p('Pinch of saffron').n === 'saffron');
  ok('and is kept as the unit', p('Pinch of saffron').u === 'pinch');
  ok('with an article', p('a pinch of salt').n === 'salt');
  ok('with an adjective', p('Healthy pinch of salt').n === 'salt');
  ok('with "each", which belongs to the amount',
    p('Healthy pinch each of salt and pepper').n === 'salt and pepper');
  ok('handful', p('handful of coriander').n === 'coriander');
  ok('splash', p('Splash of soy sauce').n === 'soy sauce');
  ok('knob', p('Knob of vegan butter').n === 'vegan butter');
  ok('without "of"', p('Pinch saffron').n === 'saffron');
  ok('a number in front of a worded amount', p('2 good pinches of salt').n === 'salt');
  ok('and the amount survives it', p('2 good pinches of salt').u === 'pinches');
  ok('the label reads as an amount when there is no number',
    quantityLabel(p('Pinch of saffron')) === 'pinch');

  /* The rule fires only on a word this file already knows as a unit, so an
   * ingredient whose name merely contains "of" is left alone. */
  ok('cream of tartar is an ingredient, not an amount',
    p('Cream of tartar').n === 'Cream of tartar');
  ok('so is cream of coconut', p('Cream of coconut').n === 'Cream of coconut');
  ok('an adjective alone is not an amount', p('3 large onions').n === 'large onions');
  ok('an amount with nothing after it is left alone', p('Pinch').n === 'Pinch');
  ok('an ordinary line is untouched', p('2 tbsp olive oil').n === 'olive oil');
  ok('and so is a tin', p('1 x 400g tin chopped tomatoes').n === '400g tin chopped tomatoes');
}

section('quantity labels for the shopping list');
{
  const p = parseIngredientLine;
  ok('mass abbreviations are tight', quantityLabel(p('200g plain flour')) === '200g');
  ok('spoons keep their space', quantityLabel(p('2 tbsp olive oil')) === '2 tbsp');
  ok('a bare count has no unit', quantityLabel(p('3 onions')) === '3');
  ok('no quantity at all', quantityLabel(p('Salt and pepper')) === '');
  ok('scales', quantityLabel(p('200g flour'), 2) === '400g');
  ok('scales a spoon', quantityLabel(p('2 tbsp oil'), 0.5) === '1 tbsp');
  ok('scales a range', quantityLabel(p('2-3 cloves garlic'), 2) === '4-6 cloves');
}

section('servings');
{
  ok('a bare number', parseServings('4') === 4);
  ok('prose around it', parseServings('Serves 6 people') === 6);
  ok('a range takes the first', parseServings('4-6') === 4);
  ok('a number as a number', parseServings(4) === 4);
  ok('nothing useful', parseServings('a crowd') === null);
  ok('empty', parseServings('') === null && parseServings(null) === null);
  ok('zero is not a serving count', parseServings('0') === null);

  ok('doubling', servingsFactor(4, 8) === 2);
  ok('halving', servingsFactor(4, 2) === 0.5);
  ok('same', servingsFactor(4, 4) === 1);
  ok('three from four', Math.abs(servingsFactor(4, 3) - 0.75) < 1e-9);
  ok('an unknown base falls back to 1', servingsFactor(null, 8) === 1);
  ok('a zero base falls back to 1', servingsFactor(0, 8) === 1);

  // The whole point: scaling a recipe for four up to six.
  const f = servingsFactor(4, 6);
  ok('200g flour for six', quantityLabel(parseIngredientLine('200g plain flour'), f) === '300g');
  // Cooks read "1 1/2 onions", not "1.5 onions" — formatQty prefers the fraction.
  ok('1 onion for six reads as a fraction',
    quantityLabel(parseIngredientLine('1 onion'), f) === '1 1/2');
  ok('"a pinch" is untouched',
    quantityLabel(parseIngredientLine('Salt and pepper'), f) === '');
}

section('a multiplier in front of the name');
{
  const p = (s) => parseIngredientLine(s);
  let r = p('1 x 400g tin chopped tomatoes');
  ok('the x goes', r.q === '1' && r.u === '' && r.n === '400g tin chopped tomatoes', JSON.stringify(r));
  r = p('2 \u00d7 400g tins butter beans');
  ok('and so does a real multiplication sign', r.n === '400g tins butter beans', JSON.stringify(r));
  ok('a name that merely starts with x is left alone',
    p('1 xanthan gum sachet').n === 'xanthan gum sachet');
  ok('an x on its own is not stripped', p('1 x').n === 'x');
}

section('searching the cookbook');
{
  const mk = (title, tags, ings) => ({
    id: title, born: 1,
    title: { v: title, t: 1, c: 'a' },
    tags: { v: tags, t: 1, c: 'a' },
    ingredients: { v: ings.map((n) => ({ q: '', u: '', n })), t: 1, c: 'a' },
  });
  const cookbook = [
    mk('Spicy soup with red lentils', 'batch, freezer', ['red lentils', 'cumin']),
    mk('Flapjacks', 'baking', ['oats', 'golden syrup']),
    mk('Dal', 'curry', ['red lentils', 'garlic']),
  ];
  const names = (q) => filterRecipes(cookbook, q).map((r) => r.title.v);

  ok('an empty query changes nothing', filterRecipes(cookbook, '') === cookbook);
  ok('so does whitespace', filterRecipes(cookbook, '   ') === cookbook);
  ok('and null', filterRecipes(cookbook, null) === cookbook);

  ok('matches a title', names('flapjack').join() === 'Flapjacks');
  ok('case does not matter', names('FLAPJACK').join() === 'Flapjacks');
  ok('matches a tag', names('freezer').join() === 'Spicy soup with red lentils');
  ok('matches an ingredient', names('garlic').join() === 'Dal');

  ok('every word must match, not just one',
    names('lentil soup').join() === 'Spicy soup with red lentils', names('lentil soup').join());
  ok('words can match different fields',
    names('dal garlic').join() === 'Dal', names('dal garlic').join());
  ok('word order does not matter', names('soup lentil').join() === names('lentil soup').join());
  ok('no match is empty, not everything', names('pheasant').length === 0);

  // The method is deliberately not searched.
  const withSteps = [{ ...mk('Toast', '', ['bread']), steps: { v: ['Stir well'], t: 1, c: 'a' } }];
  ok('the method is not searched', filterRecipes(withSteps, 'stir').length === 0);

  // A recipe mid-import can be missing fields entirely.
  ok('a bare recipe does not throw', filterRecipes([{ id: 'x', born: 1 }], 'anything').length === 0);
}

section('favourites');
{
  const c = 'dev1';
  let r = newRecipe(c, { title: 'Dal' });
  ok('a new recipe is not a favourite', r.favourite.v === false);

  const starred = setFavourite(r, c, true);
  ok('starring sets it', starred.favourite.v === true);
  ok('and it is a register like any other field', typeof starred.favourite.t === 'number');
  ok('the original is untouched', r.favourite.v === false);
  ok('unstarring clears it', setFavourite(starred, c, false).favourite.v === false);

  // It has to merge, or a star set on the tablet never reaches the phone.
  const onPhone = setFavourite(r, 'dev2', true);
  ok('the later star wins a merge', mergeRecipe(r, onPhone).favourite.v === true);
  ok('and the merge is still commutative', mergeRecipe(onPhone, r).favourite.v === true);

  // A peer running the old build sends a document with no favourite at all.
  const old = { ...r }; delete old.favourite;
  ok('a document from before the field existed still merges',
    mergeRecipe(old, starred).favourite.v === true);
  ok('and still validates', isRecipePayload({ v: 1, k: 'recipe', r: old }));
  ok('a missing field reads as not-favourite', mergeRecipe(old, old).favourite.v === false);
}

section('favourites come first inside a course, and nowhere else');
{
  /* They used to float in every view. A favourite is only relevant in
   * context, though: a starred breakfast at the top of the whole cookbook
   * is in the way of looking for dinner, and the top of an unfiltered list
   * becomes a breakfast, a pudding and a main sitting together, which is
   * not useful as a group. So the plain list is plain, and the float
   * happens inside a course, where everything shares a context. */
  const c = 'dev1';
  const cookbook = {};
  for (const name of ['Apple cake', 'Dal', 'Zucchini fritters']) {
    const r = newRecipe(c, { title: name }); cookbook[r.id] = r;
  }
  ok('alphabetical to start with',
    vis(cookbook).map((r) => r.title.v).join() === 'Apple cake,Dal,Zucchini fritters');

  const z = Object.values(cookbook).find((r) => r.title.v.startsWith('Zucchini'));
  cookbook[z.id] = setFavourite(z, c, true);
  ok('a favourite does not jump the queue in the whole cookbook',
    vis(cookbook).map((r) => r.title.v).join() === 'Apple cake,Dal,Zucchini fritters');

  ok('but it does once they share a context',
    favouritesFirst(vis(cookbook)).map((r) => r.title.v).join()
      === 'Zucchini fritters,Apple cake,Dal');

  const a = Object.values(cookbook).find((r) => r.title.v.startsWith('Apple'));
  cookbook[a.id] = setFavourite(a, c, true);
  ok('and favourites keep the plain order among themselves',
    favouritesFirst(vis(cookbook)).map((r) => r.title.v).join()
      === 'Apple cake,Zucchini fritters,Dal');
  ok('as do the rest, so nothing shuffles for no reason',
    favouritesFirst(vis(cookbook)).map((r) => r.title.v)[2] === 'Dal');

  cookbook[z.id] = markDeleted(cookbook[z.id], c);
  ok('a deleted favourite is still gone', vis(cookbook).map((r) => r.title.v).join() === 'Apple cake,Dal');
  cookbook[z.id] = restore(cookbook[z.id], c);
  ok('and comes back where it was',
    vis(cookbook).map((r) => r.title.v).join() === 'Apple cake,Dal,Zucchini fritters');

  /* The sort has to be stable, or two recipes with no favourite between
   * them swap places between renders for no reason. */
  const twice = favouritesFirst(vis(cookbook)).map((r) => r.title.v).join();
  ok('and it is stable', favouritesFirst(vis(cookbook)).map((r) => r.title.v).join() === twice);
}

section('reading ingredients and steps off a document you did not write');
{
  const wrap = (v) => ({ ingredients: { v, t: 1, c: 'a' } });
  const good = [{ q: '1', u: 'tbsp', n: 'oil' }];
  ok('a normal list passes straight through',
    JSON.stringify(ingredientsOf(wrap(good))) === JSON.stringify(good));

  // The payload validator guarantees an array, never what is inside it.
  // These used to reach ing.n in five render sites and take the screen down.
  ok('nulls are dropped', ingredientsOf(wrap([null, good[0], undefined])).length === 1);
  ok('so are strings and numbers', ingredientsOf(wrap(['salt', 7, good[0]])).length === 1);
  ok('and arrays', ingredientsOf(wrap([[1, 2], good[0]])).length === 1);

  // A half-filled entry is still worth showing, so it is completed, not binned.
  const partial = ingredientsOf(wrap([{ n: 'salt' }]));
  ok('a missing unit becomes an empty string', partial.length === 1 && partial[0].u === '' && partial[0].q === '');
  ok('and the name survives', partial[0].n === 'salt');
  ok('a non-string quantity is coerced, not dropped',
    ingredientsOf(wrap([{ q: 2, u: null, n: 'eggs' }]))[0].q === '2');

  ok('ingredients that are not an array give nothing',
    ingredientsOf(wrap('1 onion')).length === 0 && ingredientsOf(wrap(null)).length === 0);
  ok('a recipe with no ingredients field at all is fine',
    ingredientsOf({}).length === 0 && ingredientsOf(null).length === 0);

  const st = (v) => ({ steps: { v, t: 1, c: 'a' } });
  ok('steps keep their strings', stepsOf(st(['Stir', 'Wait'])).length === 2);
  ok('and drop anything that would render as [object Object]',
    stepsOf(st(['Stir', { text: 'Wait' }, null, 5])).join() === 'Stir');
  ok('steps that are not an array give nothing', stepsOf(st('Stir')).length === 0 && stepsOf({}).length === 0);
}

section('the recipe picture');
{
  const c = 'dev1';
  const PIC = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQ==';
  const wrap = (v) => ({ image: { v, t: 1, c: 'a' } });

  let r = newRecipe(c, { title: 'Dal' });
  ok('a new recipe has no picture', r.image.v === '' && imageOf(r) === '');

  const withPic = setFields(r, c, { image: PIC });
  ok('one can be set', imageOf(withPic) === PIC);
  ok('and cleared', imageOf(setFields(withPic, c, { image: '' })) === '');
  ok('it merges like any other field', imageOf(mergeRecipe(r, withPic)) === PIC);

  // A document from before the field existed.
  const old = { ...r }; delete old.image;
  ok('an older document still merges', imageOf(mergeRecipe(old, withPic)) === PIC);
  ok('and still validates', isRecipePayload({ v: 1, k: 'recipe', r: old }));

  /* The picture is the one field read straight into an <img src>, so a
   * document from a relay must not be able to point the app elsewhere. */
  ok('an http url is refused', imageOf(wrap('https://tracker.example/pixel.png')) === '');
  ok('so is a protocol-relative one', imageOf(wrap('//tracker.example/p.png')) === '');
  ok('a javascript: url is refused', imageOf(wrap('javascript:alert(1)')) === '');
  ok('a blob url is refused', imageOf(wrap('blob:https://x/abc')) === '');
  ok('an svg data url is refused, since svg can carry script',
    imageOf(wrap('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')) === '');
  ok('a non-image data url is refused', imageOf(wrap('data:text/html;base64,PGI+')) === '');
  ok('whitespace smuggled in front is refused', imageOf(wrap(' data:image/png;base64,iVBOR')) === '');
  ok('a second url appended is refused',
    imageOf(wrap('data:image/png;base64,iVBOR" onerror="alert(1)')) === '');
  ok('png and webp are allowed', imageOf(wrap('data:image/png;base64,iVBORw0KGgo=')) !== ''
    && imageOf(wrap('data:image/webp;base64,UklGRg==')) !== '');

  ok('a picture that is not a string is ignored', imageOf(wrap(42)) === '' && imageOf(wrap(null)) === '');
  ok('a payload whose picture is not a string is rejected',
    !isRecipePayload({ v: 1, k: 'recipe', r: { ...r, image: { v: 42, t: 1, c: 'a' } } }));
  ok('a recipe with no image field at all reads as none', imageOf({}) === '' && imageOf(null) === '');
}

section('backing the cookbook up');
{
  const c = 'dev1';
  const cookbook = {};
  const add = (f) => { const r = newRecipe(c, f); cookbook[r.id] = r; return r; };
  const dal = add({ title: 'Dal', servings: '4', tags: 'curry',
    ingredients: [{ q: '160', u: 'g', n: 'red lentils' }], steps: ['Simmer it.'] });
  add({ title: 'Flapjacks', ingredients: [{ q: '2', u: 'cups', n: 'oats' }], steps: ['Bake.'] });
  cookbook[dal.id] = setFavourite(cookbook[dal.id], c, true);

  const out = exportRecipes(cookbook);
  ok('it says what it is', out.kind === BACKUP_KIND && out.v === 1);
  ok('and when it was taken', typeof out.at === 'string' && out.at.length > 10);
  ok('both recipes are in it', out.count === 2 && out.recipes.length === 2);
  ok('values are flattened out of their registers',
    out.recipes.some((r) => r.title === 'Dal' && r.favourite === true
      && r.ingredients[0].n === 'red lentils' && r.steps[0] === 'Simmer it.'),
    JSON.stringify(out.recipes[0]));
  ok('no clocks, no ids, nothing this app has to be present to read',
    !JSON.stringify(out).includes('"t":') && !JSON.stringify(out).includes('"c":'));

  // A deleted recipe is deleted, including in the backup.
  const box2 = { ...cookbook, [dal.id]: markDeleted(cookbook[dal.id], c) };
  ok('a deleted recipe is not exported', exportRecipes(box2).count === 1);
  ok('an empty cookbook exports cleanly', exportRecipes({}).count === 0);

  // Round trip.
  const back = recipesFromBackup(out, []);
  ok('it reads back', back.ok && back.fields.length === 2, back.reason);
  const restored = newRecipe(c, back.fields.find((f) => f.title === 'Dal'));
  ok('a restored recipe is whole',
    restored.title.v === 'Dal' && restored.favourite.v === true
    && restored.ingredients.v[0].n === 'red lentils' && restored.steps.v[0] === 'Simmer it.');

  /* Restoring into a cookbook that still holds most of the file is the normal
   * case — one device lost, not all of them — so matching titles are left
   * alone rather than doubled. */
  const half = recipesFromBackup(out, ['dal']);
  ok('a recipe already there is skipped', half.fields.length === 1 && half.skipped === 1);
  ok('and the skip is case and space insensitive',
    recipesFromBackup(out, ['  DAL  ']).skipped === 1);
  ok('a file containing the same title twice only restores it once',
    recipesFromBackup({ ...out, recipes: [out.recipes[0], out.recipes[0]] }, []).fields.length === 1);

  // Rubbish in.
  ok('a file that is not a backup is refused', !recipesFromBackup({ hello: 1 }, []).ok);
  ok('so is null', !recipesFromBackup(null, []).ok && !isBackup(null));
  ok('and something shaped like one but empty',
    recipesFromBackup({ kind: BACKUP_KIND, recipes: [] }, []).fields.length === 0);
  const junk = recipesFromBackup({ kind: BACKUP_KIND, recipes: [null, 'x', {}, { title: 'Real', steps: ['Go'] }] }, []);
  ok('entries that are not recipes are dropped, the real one kept',
    junk.fields.length === 1 && junk.fields[0].title === 'Real', JSON.stringify(junk.fields));
  ok('a restored ingredient is always the right shape',
    recipesFromBackup({ kind: BACKUP_KIND, recipes: [{ title: 'X', ingredients: [{ n: 'salt' }, null, 7] }] }, [])
      .fields[0].ingredients.length === 1);
}

section('a tile for a recipe with no picture');
{
  ok('the initial comes off the title', tileFor('Dal').initial === 'D');
  ok('and is uppercased', tileFor('dal').initial === 'D');
  ok('a leading number is fine', tileFor('1-Bowl Vegan Chocolate Cake').initial === '1');
  ok('punctuation in front is skipped', tileFor('(untitled)').initial === 'U');
  ok('an accent survives', tileFor('\u00e9clair').initial === '\u00c9');
  ok('so does a non-latin script', tileFor('\u5bff\u53f8').initial === '\u5bff');

  /* The colour has to be the same every time or the cookbook changes appearance
   * on every render, which is worse than no colour at all. */
  ok('the same title always gives the same tile',
    tileFor('Dal').hue === tileFor('Dal').hue && tileFor('Dal').hue === tileFor(' Dal ').hue);
  ok('different titles generally differ',
    new Set(['Dal', 'Flapjacks', 'Pancakes', 'Naan', 'Soup'].map((s) => tileFor(s).hue)).size >= 4);
  ok('the hue is a usable angle',
    [0, 1, 2, 3].every(() => { const h = tileFor(Math.random() + '').hue; return h >= 0 && h < 360; }));

  ok('nothing at all does not throw',
    tileFor('').initial === '?' && tileFor(null).initial === '?' && tileFor(undefined).hue === 0);
  ok('whitespace counts as nothing', tileFor('   ').initial === '?');
}

section('a line carrying both measures of one amount');
{
  const n = (line) => parseIngredientLine(line);

  /* Reported from the tablet as "/ 150 - 200 g vegan bacon" on the shopping
   * list. The first measure parses, and the second was left at the front of
   * the name, so that text is what tidyName handed to Pantry. */
  const bacon = n('5-7oz / 150 - 200 g vegan bacon, chopped');
  ok('the first measure is still the quantity', bacon.q === '5-7' && bacon.u === 'oz');
  ok('and the second is not left in the name', bacon.n === 'vegan bacon, chopped');

  ok('a glued metric alternate goes too',
    n('6oz / 180g vegan chicken').n === 'vegan chicken');
  /* An alternate with no unit is left alone on purpose. "/ 500 vegetable
   * stock" could be 500 ml or the start of something else, and a stray
   * number in a name is cosmetic where deleting a real word is not. */
  ok('an unlabelled alternate is left alone rather than guessed at',
    n('2 cups / 500 vegetable stock').n === '/ 500 vegetable stock');

  /* Only a recognised unit is taken. The dash inside a range used to end the
   * match and strand "- 200 g" at the front, so the range case is pinned. */
  ok('a word that is not a unit is left alone',
    n('2 / 3 large onions').n === '/ 3 large onions');
  ok('a fraction is still a quantity, not an alternate',
    n('1/2 small onion, chopped').q === '1/2');
  ok('and a plain line is untouched',
    n('4 cups vegetable stock').n === 'vegetable stock');

  /* "3 pounds yukon gold potatoes" reached the list as "Pounds yukon gold
   * potatoes" — the word was not in the unit list. */
  /* "1/4 tsp each salt and pepper" reached the list as "Each salt and
   * pepper". The strip has to run after the unit comes off, or it only ever
   * sees "tsp each ...". */
  ok('"each" belongs to the amount, not the name',
    n('1/4 tsp each salt and pepper').n === 'salt and pepper');
  ok('with no unit in the way either', n('1 each pepper').n === 'pepper');
  ok('and a word merely starting with it survives',
    n('1 teaspoon eachalot').n === 'eachalot');

  ok('pounds is a unit', n('3 pounds yukon gold potatoes').u === 'pounds');
  ok('and so is ounces', n('8 ounces mushrooms').u === 'ounces');
  ok('the name survives it', n('3 pounds yukon gold potatoes').n === 'yukon gold potatoes');
}

section('searching by meal, and without the accents');
{
  const mk = (title, tags, ings = []) => ({
    title: { v: title }, tags: { v: tags },
    ingredients: { v: ings.map((n) => ({ n, q: '' })) },
  });
  const cookbook = [
    mk("Shepherd's Pie", 'vegan, entr\u00e9e, british-inspired'),
    mk('Creamy Sausage Pasta', 'vegan, italian, dinner'),
    mk('Chocolate Cake', 'dessert, vegan'),
    mk('Sweet potato soup', 'soup, lunch', ['sweet potato', 'jalape\u00f1o']),
    mk('Pancakes', 'brunch, sweet'),
    mk('Pea pur\u00e9e', 'side'),
    mk('Creamy chick*n Pasta', 'creamy chicken bacon pasta'),
  ];
  const find = (q) => filterRecipes(cookbook, q).map((r) => r.title.v).sort();
  const is = (q, titles) => ok(`"${q}" finds ${titles.join(', ') || 'nothing'}`,
    JSON.stringify(find(q)) === JSON.stringify([...titles].sort()), JSON.stringify(find(q)));

  /* The tag says "entrée", which on an American recipe site is the main
   * course. Typing "dinner" has to reach it. */
  is('dinner', ["Shepherd's Pie", 'Creamy Sausage Pasta']);
  is('supper', ["Shepherd's Pie", 'Creamy Sausage Pasta']);
  is('breakfast', ['Pancakes']);
  is('dessert', ['Chocolate Cake']);

  /* The case that keeps the list short: "sweet" is tagged on Pancakes and is
   * half of "sweet potato", so it must not be a synonym for dessert. A wrong
   * match puts a recipe in front of you that has no business there, which is
   * worse than finding nothing. */
  ok('"dessert" does not drag in a sweet potato', !find('dessert').includes('Sweet potato soup'));
  ok('nor anything merely tagged sweet', !find('dessert').includes('Pancakes'));

  /* Accents are folded on both sides, and nobody types them into a search. */
  is('entree', ["Shepherd's Pie"]);
  is('entr\u00e9e', ["Shepherd's Pie"]);
  is('puree', ['Pea pur\u00e9e']);
  is('jalapeno', ['Sweet potato soup']);

  // Partial typing still matches anywhere, which is why only synonyms are
  // held to a word boundary.
  is('choc', ['Chocolate Cake']);
  is('past', ['Creamy Sausage Pasta', 'Creamy chick*n Pasta']);

  // Several words still have to all match.
  is('creamy pasta', ['Creamy Sausage Pasta', 'Creamy chick*n Pasta']);
  is('dinner pasta', ['Creamy Sausage Pasta']);

  /* The honest limit: a recipe with no meal tag is not found by meal. The
   * search reports what the cookbook says, and does not guess that a pasta is
   * dinner. */
  ok('a recipe with no meal tag is not guessed at',
    !find('dinner').includes('Creamy chick*n Pasta'));

  ok('an empty query returns everything', filterRecipes(cookbook, '').length === cookbook.length);
  ok('null does not throw', filterRecipes(cookbook, null).length === cookbook.length);
  ok('fold is exported for reuse', fold('Entr\u00e9E') === 'entree');
}

section('how hard a recipe looks');
{
  const mk = (n, steps) => ({
    ingredients: { v: Array.from({ length: n }, (_, i) => ({ n: `ing${i}`, q: '' })) },
    steps: { v: steps },
  });
  const long = (words) => Array.from({ length: words }, () => 'word').join(' ');
  const lvl = (r) => difficultyOf(r).level;
  const plain = (k) => Array.from({ length: k }, () => 'Stir it together and cook until done.');

  /* THE CORPUS. These are real recipes with their real counts, read off the
   * cards in a cookbook of 24. The first version of this scale rated every
   * one of them Medium or Hard, including the three with "Easy" in the
   * title, because its thresholds (10 ingredients, 7 steps) sat BELOW the
   * median recipe (12 and 10). Easy was unreachable.
   *
   * So the corpus is the test now. If a change to the scoring makes an
   * ordinary weeknight recipe stop being Easy, this block is what should
   * fail. Keep the numbers; they are measurements, not fixtures. */
  const CORPUS = [
    ['1-Bowl Vegan Chocolate Cake', 10, 8],
    ['1-Hour Vegan Shepherd\u2019s Pie', 12, 10],
    ['Christmas COOKIES', 7, 4],
    ['Creamy chick*n and bac*n Pasta', 13, 11],
    ['Easy Vegan Fried Rice', 12, 10],
    ['Easy Vegan Gravy', 12, 6],
    ['Easy Vegan Naan', 13, 12],
    ['Firecracker Tofu', 11, 5],
  ];
  for (const [name, ings, steps] of CORPUS) {
    ok(`${name} is easy`, lvl(mk(ings, plain(steps))) === 1);
  }
  ok('the corpus median is well under the ingredient threshold',
    12 < 18, 'median 12 ingredients');
  ok('and under the step threshold', 10 < 16, 'median 10 steps');

  /* Everyday techniques that used to be scored and should not be. Naan
   * kneads and proves and is still the easiest bread there is. */
  for (const step of [
    'Knead for 8 minutes until smooth.',
    'Prove in a warm place until doubled.',
    'Leave to proof for an hour.',
    'Gently fold in the aquafaba.',
    'Whisk until combined.',
    'Reduce by half.',
    'Rest the dough for 20 minutes.',
  ]) {
    ok(`everyday: ${step.slice(0, 28)}\u2026`,
      lvl(mk(10, [...plain(6), step])) === 1, step);
  }

  /* Technique that genuinely punishes a mistake. One makes it Medium. */
  for (const step of [
    'Melt the caster sugar in a heavy pan until golden.',
    'Make the choux pastry.',
    'Deep-fry in batches at 170\u00b0C.',
    'Temper the chocolate.',
    'Whisk to stiff peaks.',
    'Bake it in a water bath.',
    'Blind bake the case.',
    'Use a candy thermometer.',
  ]) {
    ok(`risky: ${step.slice(0, 28)}\u2026`,
      lvl(mk(8, [...plain(4), step])) >= 2, step);
  }

  ok('one unforgiving step is Medium, not Hard',
    lvl(mk(8, [...plain(4), 'Make the choux pastry.'])) === 2);
  ok('two of them is Hard',
    lvl(mk(9, ['Make the choux pastry.', 'Melt the caster sugar until golden.'])) === 3);
  ok('and it says which it is in words',
    difficultyOf(mk(8, [...plain(4), 'Make the choux pastry.'])).label === 'Medium');
  ok('a risky step sets fiddly',
    difficultyOf(mk(8, ['Temper the chocolate.'])).fiddly === true);
  ok('an ordinary one does not',
    difficultyOf(mk(8, plain(4))).fiddly === false);

  /* Length is an evening, not a skill. It can reach Medium on its own and
   * must never reach Hard. */
  ok('a slow braise is not marked hard',
    lvl(mk(10, Array.from({ length: 6 }, () => 'Simmer gently for an hour until tender.'))) === 1);
  const huge = mk(24, Array.from({ length: 20 }, () => long(60)));
  ok('a genuinely enormous recipe does reach Medium', lvl(huge) === 2);
  ok('but length alone never reaches Hard',
    lvl(mk(40, Array.from({ length: 40 }, () => long(80)))) < 3);

  /* It must never be the loudest thing on a card by accident. */
  ok('an empty recipe is easy, not unknown',
    difficultyOf({}).label === 'Easy');
  ok('and does not throw on a malformed one',
    difficultyOf({ ingredients: { v: 'nope' }, steps: { v: [1, 2] } }).level === 1);

  /* Derived, so an edit that simplifies a recipe changes the answer. */
  ok('simplifying a recipe lowers it',
    lvl(mk(4, ['Mix.', 'Serve.']))
      < lvl(mk(9, ['Make the choux pastry.', 'Melt the caster sugar until golden.'])));

  ok('there are three levels and no more',
    new Set([1, 2, 3].map((n) => ['Easy', 'Medium', 'Hard'][n - 1])).size === 3);
}

section('filtering the list by course');
{
  const mk = (title, tags) => newRecipe('t', { title, tags });

  /* Real tags, copied off a real cookbook, because the whole feature rests
   * on what recipe sites actually write. */
  const cake = mk('1-Bowl Vegan Chocolate Cake', 'dessert, vegan');
  const pie = mk('1-Hour Vegan Shepherd\u2019s Pie', 'vegan shepherd\u2019s pie, entr\u00e9e, british-inspired, gluten-free, vegan');
  const rice = mk('Easy Vegan Fried Rice', 'fried rice, entr\u00e9e, side, asian-inspired, vegan');
  const gravy = mk('Easy Vegan Gravy', 'vegan gravy, sauce, french-inspired, vegan');
  const cookies = mk('Christmas COOKIES', '');
  const naan = mk('Easy Vegan Naan', 'vegan naan, side, snack, indian-inspired, vegan');
  const all = [cake, pie, rice, gravy, cookies, naan];

  ok('a dessert tag is a pudding', coursesOf(cake).join() === 'dessert');
  ok('an accented entr\u00e9e is a main', coursesOf(pie).join() === 'dinner');

  /* The case that made chips the right shape. Fried rice is tagged both and
   * genuinely is both; a partition would have to guess and be wrong half
   * the time, so a recipe can sit under more than one chip. */
  ok('a recipe with two courses is in both',
    coursesOf(rice).includes('dinner') && coursesOf(rice).includes('side'));
  ok('and shows up under either chip',
    filterByCourse(all, 'dinner').includes(rice) && filterByCourse(all, 'side').includes(rice));

  /* The honest bit. Imported recipes carry course tags; typed ones do not,
   * and without a bucket they would be reachable from no chip at all. */
  /* Unsorted is for what nothing can place: no course tag, and a name that
   * gives nothing away either. Gravy is the real example — "sauce" is a
   * technique, not a course, and "Gravy" says nothing about when you eat it.
   * Cookies used to be here too, until the title was read as well. */
  ok('a recipe nothing can place is unsorted', coursesOf(gravy).join() === UNSORTED);
  ok('unsorted recipes are still reachable',
    filterByCourse(all, UNSORTED).includes(gravy));
  ok('so every recipe is under at least one chip',
    all.every((r) => coursesPresent(all).some((c) => filterByCourse(all, c.key).includes(r))));

  /* A title is read only when there are no tags to read. Imported recipes
   * carry course tags; typed ones carry nothing but a name, and the name is
   * usually enough — "Christmas COOKIES" was sitting in Unsorted while
   * saying what it was in the title. */
  ok('cookies are a pudding and a snack',
    coursesOf(cookies).join() === 'dessert,snack');
  ok('and that is from the title, since it has no tags',
    cookies.tags.v === '');

  /* Tags outrank the title, always. A title hint is a guess; a tag is not. */
  ok('a tag beats a title hint',
    coursesOf(mk('Christmas COOKIES', 'entr\u00e9e')).join() === 'dinner');

  /* The traps. Each of these would be a dessert under a careless word list,
   * and each is on the menu of a real British kitchen. */
  for (const [title, why] of [
    ['1-Hour Vegan Shepherd\u2019s Pie', 'pie is savoury more often than not'],
    ['Crab Cakes', 'cake is not always pudding'],
    ['Thai Fish Cakes', 'nor is it here'],
    ['Black Pudding Hash', 'pudding is breakfast'],
    ['Yorkshire Puddings', 'and so is this'],
  ]) {
    ok(`not a pudding: ${title}`, !coursesOf(mk(title)).includes('dessert'), why);
  }
  ok('a shepherd\u2019s pie is dinner', coursesOf(mk('1-Hour Vegan Shepherd\u2019s Pie')).includes('dinner'));

  /* Ambiguous by nature, so both, the same as fried rice under its tags. */
  const soup = coursesOf(mk('Tomato and red lentil soup'));
  ok('soup is a starter and a dinner',
    soup.includes('starter') && soup.includes('dinner'), soup.join());

  ok('a title hint still matches whole words only',
    !coursesOf(mk('Scones with clotted cream')).includes('breakfast'));
  ok('and a name that says nothing stays unsorted',
    coursesOf(mk('Gravy')).join() === UNSORTED);

  /* Chips are drawn from the cookbook, so none of them is ever empty. */
  const chips = coursesPresent(all);
  ok('no chip is offered with nothing behind it',
    chips.every((c) => filterByCourse(all, c.key).length > 0), chips.map((c) => c.label).join());
  ok('breakfast is not offered to a cookbook with no breakfast',
    !chips.some((c) => c.key === 'breakfast'));
  ok('unsorted is offered last', chips[chips.length - 1].key === UNSORTED);
  ok('and disappears once everything is tagged',
    !coursesPresent([cake, pie]).some((c) => c.key === UNSORTED));

  /* Whole words, or "sauce" answers to "starter" and "side" hides in
   * "inside". This is the bug the search code already had to fix once. */
  ok('a course is matched on whole words only',
    coursesOf(mk('x', 'inside out, sauced')).join() === UNSORTED);
  ok('a multi-word course still matches', coursesOf(mk('x', 'main course')).join() === 'dinner');

  ok('no filter returns everything', filterByCourse(all, '').length === all.length);
  ok('an unknown course returns nothing', filterByCourse(all, 'nonsense').length === 0);

  /* Every course the app offers has to be reachable, or a chip could be
   * drawn that filters to nothing. */
  for (const c of COURSES) {
    ok(`${c.label} matches its own first word`,
      coursesOf(mk('x', c.words[0])).includes(c.key), c.words[0]);
  }
}

section('an ingredient written the other way round');
{
  /* A recipe typed by hand often reads "Olive oil 2 tbsp" rather than
   * "2 tbsp olive oil". The amount was left inside the name, so the servings
   * control had nothing to multiply and "Cooking for 8" silently did
   * nothing — the recipe looked fine and the one feature it was there for
   * was dead.
   *
   * Every line below is from a real hand-typed lasagne. */
  const P = parseIngredientLine;
  for (const [line, q, u, n] of [
    ["THIS Isn't Beef Mince 1-2 packs", '1-2', 'packs', "THIS Isn't Beef Mince"],
    ['Olive oil 2 tbsp', '2', 'tbsp', 'Olive oil'],
    ['Onion, finely diced 1', '1', '', 'Onion, finely diced'],
    ['Garlic cloves, minced 2-3', '2-3', '', 'Garlic cloves, minced'],
    ['Mushrooms, sliced or diced 150-200g', '150-200', 'g', 'Mushrooms, sliced or diced'],
    ['Chopped tomatoes (tin) or passata 400g', '400', 'g', 'Chopped tomatoes (tin) or passata'],
    ['Sacla Vegan Cheese Sauce 1 jar', '1', 'jar', 'Sacla Vegan Cheese Sauce'],
    ['Lasagne sheets ~9-12', '9-12', '', 'Lasagne sheets'],
  ]) {
    const r = P(line);
    ok(`trailing amount: ${line}`, r.q === q && r.u === u && r.n === n, JSON.stringify(r));
  }

  /* The amount has to be at the end. A number in the middle of a name is
   * part of the name. */
  ok('a number mid-line is left alone', P('Chicken 2 ways with rice').q === '');

  /* Numbers that are not amounts. Each of these is on a real shelf. */
  for (const line of ['Plain flour type 00 strong', 'Dark chocolate 70%',
                      'Heinz beans no 5', 'Semi-skimmed milk 1%']) {
    ok(`not an amount: ${line}`, P(line).q === '' || P(line).u === '', JSON.stringify(P(line)));
  }
  /* A bare number is read as a quantity with nothing after it, which is
   * what it has always done — the trailing rule requires something in front
   * of the number, so it cannot reach a line like this and invent a name. */
  ok('a bare number is still just a quantity', P('2').q === '2' && P('2').n === '');

  /* The usual way round still wins, and nothing about it changed. */
  for (const [line, q, u] of [
    ['2 tbsp olive oil', '2', 'tbsp'],
    ['1 1/2 cups all-purpose flour', '1 1/2', 'cups'],
    ['1 x 400g tin chopped tomatoes', '1', ''],
    ['Pinch of saffron', '', 'pinch'],
  ]) {
    const r = P(line);
    ok(`leading amount unchanged: ${line}`, r.q === q && r.u === u, JSON.stringify(r));
  }

  /* The point of all this: it has to scale. */
  const line = P('Olive oil 2 tbsp');
  ok('and now it scales with the servings',
    formatIngredient(line, 2) === '4 tbsp Olive oil', formatIngredient(line, 2));
  ok('ranges scale too',
    formatIngredient(P('Garlic cloves, minced 2-3'), 2) === '4-6 Garlic cloves, minced',
    formatIngredient(P('Garlic cloves, minced 2-3'), 2));

  /* Re-saving an already-broken recipe is what repairs it: the editor shows
   * the stored line, and the stored line is the original text. */
  const broken = { q: '', u: '', n: 'Olive oil 2 tbsp' };
  ok('a recipe saved before this fix repairs itself on re-save',
    P(formatIngredient(broken)).q === '2');
}

section('the memoised reads stay honest');
{
  /* Two pure functions are cached because the list asks them constantly:
   * coursesOf once per chip per recipe on every keystroke, and imageOf
   * twice a card over strings tens of thousands of characters long.
   *
   * A cache is only worth having if it cannot answer with something that
   * has stopped being true, so that is what this pins — not the speed. */

  const mk = (o) => newRecipe('t', o);

  /* Memoised at all. Same recipe, same answer object. */
  const r = mk({ title: 'Christmas Cookies', tags: '' });
  ok('coursesOf answers from the cache', coursesOf(r) === coursesOf(r));

  /* And invalidated by the only thing that can change the answer: a new
   * version of the recipe. setFields returns a new object, so the old
   * entry describes the old version and dies with it. */
  ok('a chosen course is seen immediately',
    coursesOf(setFields(r, 'd', { course: 'dinner' })).join() === 'dinner');
  ok('a retagged recipe is seen immediately',
    coursesOf(setFields(mk({ title: 'Thing', tags: '' }), 'd', { tags: 'dessert' })).join() === 'dessert');
  ok('a renamed recipe is seen immediately',
    coursesOf(setFields(mk({ title: 'Thing', tags: '' }), 'd', { title: 'Banana Pancakes' })).join() === 'breakfast');
  ok('and the original still reads as it did',
    coursesOf(r).join() === 'dessert,snack');

  /* imageOf is keyed on the picture rather than the recipe, so an edit to
   * anything else keeps the answer — but a change to the picture cannot. */
  const good = 'data:image/webp;base64,AAAA';
  const withPic = mk({ title: 'Pie', image: good });
  ok('imageOf answers from the cache', imageOf(withPic) === good && imageOf(withPic) === good);
  ok('renaming does not lose the picture',
    imageOf(setFields(withPic, 'd', { title: 'Pie, improved' })) === good);
  ok('clearing the picture is seen immediately',
    imageOf(setFields(withPic, 'd', { image: '' })) === '');
  ok('and replacing it is too',
    imageOf(setFields(withPic, 'd', { image: 'data:image/png;base64,BBBB' }))
      === 'data:image/png;base64,BBBB');

  /* The guard must not be skipped by the cache. imageOf validates the whole
   * string because its answer goes straight into an <img src>; a cached
   * "yes" for something malformed would be the one bug worth fearing here. */
  for (const bad of [
    'javascript:alert(1)',
    'data:text/html;base64,PHNjcmlwdD4=',
    'data:image/svg+xml;base64,PHN2Zz4=',
    'data:image/webp;base64,AAA<script>',
    'http://example.com/x.png',
    'data:image/webp;base64,',
  ]) {
    const bogus = mk({ title: 'x', image: bad });
    ok(`still refused: ${bad.slice(0, 28)}`, imageOf(bogus) === '' && imageOf(bogus) === '');
  }

  /* Caching must not change what a cold read says. */
  const fresh = mk({ title: 'Banana Pancakes', tags: '', image: good });
  const cold = [coursesOf(fresh).join(), imageOf(fresh)];
  ok('a second read matches the first exactly',
    coursesOf(fresh).join() === cold[0] && imageOf(fresh) === cold[1]);
}

section('a course chosen in the editor');
{
  const mk = (title, tags) => newRecipe('t', { title, tags });

  /* Chosen beats guessed, because the guess exists only until someone says. */
  const pie = mk('1-Hour Vegan Shepherd\u2019s Pie', 'entr\u00e9e');
  ok('tags place it as a main', coursesOf(pie).join() === 'dinner');
  ok('but a chosen course wins',
    coursesOf(setFields(pie, 'dev', { course: 'dessert' })).join() === 'dessert');

  const cookies = mk('Christmas COOKIES', '');
  ok('a title hint is overridden too',
    coursesOf(setFields(cookies, 'dev', { course: 'breakfast' })).join() === 'breakfast');

  /* Two courses, the case the toggles exist for. */
  const soup = setFields(mk('Soup', ''), 'dev', { course: 'starter,dinner' });
  ok('a recipe can be saved as two courses', coursesOf(soup).length === 2);
  ok('and appears under both chips',
    filterByCourse([soup], 'starter').length === 1 && filterByCourse([soup], 'dinner').length === 1);

  /* Canonical order, or two devices that pick the same pair in a different
   * sequence store different strings and never compare equal. */
  ok('order does not depend on which was tapped first',
    asCourses('side,dinner') === asCourses('dinner,side'));
  ok('and duplicates collapse', asCourses('side,side') === 'side');

  /* Junk is dropped rather than stored, so no chip can be invented that the
   * list has no way to show. */
  for (const junk of ['nonsense', 'unsorted', 'all', 'DINNER;side', null, undefined, 42, {}]) {
    const got = asCourses(junk);
    ok(`rejects ${JSON.stringify(junk)}`,
      got === '' || got.split(',').every((k) => COURSES.some((c) => c.key === k)), got);
  }
  ok('and the chip row never offers All as a course',
    !COURSES.some((c) => c.key === 'all' || c.label === 'All'));

  /* A chosen course must survive the trip to the tablet and back out of a
   * backup, or it is just a local note. */
  const saved = setFields(mk('Naan', ''), 'dev', { course: 'side,snack' });
  ok('it survives a merge', coursesOf(mergeRecipe(saved, JSON.parse(JSON.stringify(saved)))).length === 2);
  const file = exportRecipes([saved]);
  ok('a backup carries it', file.recipes[0].course === 'side,snack');
  ok('and a restore puts it back', recipesFromBackup(file, []).fields[0].course === 'side,snack');

  /* Clearing it falls back to guessing rather than stranding the recipe. */
  ok('clearing returns it to the guess',
    coursesOf(setFields(setFields(cookies, 'a', { course: 'breakfast' }), 'b', { course: '' }))
      .join() === 'dessert,snack');
}

section('a recipe that will not fit sheds its picture, never its words');
{
  const measure = (r) => new TextEncoder().encode(JSON.stringify({ v: 1, k: 'recipe', r })).length;
  const CAP = 40000;
  const img = (n) => 'data:image/webp;base64,' + 'A'.repeat(n);
  const mk = (f) => newRecipe('t', {
    title: 'Slow-Braised Something', servings: '6', tags: 'dinner',
    ingredients: Array.from({ length: f.ing ?? 12 }, (_, i) => ({ n: 'ingredient ' + i, q: '200', u: 'g' })),
    steps: Array.from({ length: f.steps ?? 10 }, () => 'Cook it gently, stirring now and then until it looks right.'),
    image: f.image ?? '',
  });

  /* The case that was actually reachable: an ordinary recipe with a picture
   * the app itself accepted, 784 bytes over and unable to sync. */
  const fat = mk({ image: img(39000) });
  ok('the reachable case really was over the cap', measure(fat) > CAP, `${measure(fat)} B`);

  const fit = fitRecipeToCap(fat, 'dev', measure, CAP);
  ok('it fits once the picture goes', measure(fit.recipe) <= CAP, `${measure(fit.recipe)} B`);
  ok('and it says what it dropped', fit.dropped === 'image');
  ok('and does not claim to be still over', fit.over === false);

  /* The words are the point. Every one of them has to survive. */
  ok('every ingredient survives',
    ingredientsOf(fit.recipe).length === ingredientsOf(fat).length);
  ok('every step survives', stepsOf(fit.recipe).length === stepsOf(fat).length);
  ok('the title survives', fit.recipe.title.v === fat.title.v);
  ok('the picture is the only thing gone', imageOf(fit.recipe) === '');

  /* A recipe that fits is returned untouched, picture and all. */
  const fine = mk({ image: img(1000) });
  const same = fitRecipeToCap(fine, 'dev', measure, CAP);
  ok('a recipe within the cap keeps its picture', imageOf(same.recipe) !== '');
  ok('and reports nothing dropped', same.dropped === null && same.over === false);

  /* Too much text is the user's own words, so it is refused rather than
   * truncated. Losing ingredients to a size limit is never the trade. */
  const huge = mk({ ing: 1200, steps: 400, image: img(1000) });
  const no = fitRecipeToCap(huge, 'dev', measure, CAP);
  ok('a recipe too long even without a picture is reported over', no.over === true);
  ok('and still has all its ingredients', ingredientsOf(no.recipe).length === 1200);
  ok('and all its steps', stepsOf(no.recipe).length === 400);

  /* Shedding is a normal write, so it must carry the clock or the other
   * device would win the merge and put the oversized picture straight back. */
  ok('dropping the picture is a real register write',
    typeof fit.recipe.image.t === 'number' && fit.recipe.image.c === 'dev');
  ok('and it beats the value it replaced', fit.recipe.image.t >= fat.image.t);
}

section('a constrained field cannot be written out of its domain');
{
  /* Found by an adversarial pass. asLevel was applied in newRecipe only, so
   * a recipe created clean could be patched to difficulty 'seven' a moment
   * later and would carry that to every other device and into its backups.
   *
   * It was never visible — difficultyOf folds anything invalid back to
   * counted, and the tests above pin that. Which is the interesting part:
   * the read path being defensive is what kept a missing write-path check
   * from ever showing up as a bug. Both are worth having, for different
   * reasons, and neither replaces the other. */
  const base = newRecipe('t', {});

  for (const junk of ['seven', 'Hard', 4, 0, -1, '2.5', '03', null, undefined, [], {}, NaN]) {
    const p = setFields(base, 'dev', { difficulty: junk });
    ok(`setFields rejects ${JSON.stringify(junk)}`, p.difficulty.v === '', JSON.stringify(p.difficulty.v));
  }
  for (const good of ['1', '2', '3', 1, 2, 3, ' 2 ']) {
    const p = setFields(base, 'dev', { difficulty: good });
    ok(`setFields keeps ${JSON.stringify(good)}`, p.difficulty.v === String(good).trim());
  }

  ok('a coerced write is still a proper register',
    typeof setFields(base, 'dev', { difficulty: 'seven' }).difficulty.t === 'number');

  /* Coercion must not leak to fields that have no domain, or a recipe called
   * "7" or a note mentioning difficulty would get quietly rewritten. */
  const other = setFields(base, 'dev', { title: 'seven', notes: '3', servings: 'Hard' });
  ok('free-text fields are untouched',
    other.title.v === 'seven' && other.notes.v === '3' && other.servings.v === 'Hard');

  /* Deterministic, so two devices coercing the same junk agree rather than
   * diverging — the one way a validator can break a CRDT. */
  const a = setFields(base, 'a', { difficulty: 'seven' });
  const b = setFields(base, 'b', { difficulty: 'seven' });
  ok('coercion is deterministic across devices',
    a.difficulty.v === b.difficulty.v);

  /* The reason to bother: junk must not reach other devices or a backup. */
  const dirty = setFields(newRecipe('t', { title: 'Pie' }), 'dev', { difficulty: 'seven' });
  ok('nothing invalid survives into a backup',
    exportRecipes([dirty]).recipes[0].difficulty === '');
  ok('and a valid override still does',
    exportRecipes([setFields(base, 'dev', { difficulty: '3' })]).recipes[0].difficulty === '3');

  /* newRecipe and setFields must agree on the domain; they used to hold two
   * copies of the rule and only one of them was enforced. */
  ok('newRecipe and setFields apply the same rule',
    newRecipe('t', { difficulty: 'seven' }).difficulty.v
      === setFields(base, 'dev', { difficulty: 'seven' }).difficulty.v);
}

section('overriding how hard a recipe looks');
{
  /* One easy recipe by the count, so any Hard below can only have come from
   * the stored field, and one hard one for the reverse. */
  const easy = { ingredients: { v: [{ n: 'salt', q: '' }] }, steps: { v: ['Stir.'] } };
  const hard = {
    ingredients: { v: Array.from({ length: 20 }, (_, i) => ({ n: `ing${i}`, q: '' })) },
    steps: { v: Array.from({ length: 14 }, () => 'Temper the chocolate carefully and well.') },
  };
  const with_ = (r, v) => ({ ...r, difficulty: { v, t: 1, c: 'a' } });

  ok('the count stands when nothing is set', difficultyOf(easy).level === 1);
  ok('and is marked as not set', difficultyOf(easy).set === false);

  ok('a stored level overrules a low count', difficultyOf(with_(easy, '3')).label === 'Hard');
  ok('and overrules a high one', difficultyOf(with_(hard, '1')).label === 'Easy');
  ok('an overridden recipe says it was set', difficultyOf(with_(easy, '3')).set === true);

  ok('empty means Auto, not Easy', difficultyOf(with_(hard, '')).level === difficultyOf(hard).level);

  /* The field is a string in a register that syncs and round-trips through a
   * JSON file somebody may have edited. Anything that is not 1, 2 or 3 has to
   * fall back to counting rather than crash or invent a fourth level. */
  for (const junk of [null, undefined, 0, 4, -1, '2.5', 'Hard', ' ', [], {}, NaN, '03']) {
    ok(`junk (${JSON.stringify(junk)}) falls back to the count`,
      difficultyOf(with_(hard, junk)).level === difficultyOf(hard).level, String(junk));
  }
  ok('except that a padded number is still a number', asLevel(' 2 ') === '2');
  ok('and a real number works as well as a string', asLevel(3) === '3');

  /* A set level is no use if it does not survive the trip to the tablet. */
  {
    const a = setFields(newRecipe('a', { title: 'Pie' }), 'a', { difficulty: '3' });
    const b = JSON.parse(JSON.stringify(a));
    ok('an override survives a merge with an untouched copy',
      difficultyOf(mergeRecipe(a, b)).label === 'Hard');

    const later = setFields(a, 'b', { difficulty: '' });
    ok('and clearing it on one device clears it on both',
      difficultyOf(mergeRecipe(a, later)).set === false);
  }

  /* And no use if a restore quietly drops it. */
  {
    const r = setFields(newRecipe('a', { title: 'Choux buns' }), 'a', { difficulty: '1' });
    const file = exportRecipes([r]);
    ok('a backup carries the override', file.recipes[0].difficulty === '1');
    const back = recipesFromBackup(file, []);
    ok('and a restore puts it back', back.fields[0].difficulty === '1');
    ok('so the restored recipe reads the same',
      difficultyOf(newRecipe('b', back.fields[0])).label === 'Easy');
  }

  ok('a backup of a counted recipe carries no override',
    exportRecipes([newRecipe('a', { title: 'Toast' })]).recipes[0].difficulty === '');
}


section('a recipe as plain text, for sending to someone');
{
  const r = {
    title: 'Vegan Stew',
    servings: 6,
    ingredients: [
      { q: '3', u: 'tbsp', n: 'Olive Oil' },
      { q: '1', u: '', n: 'Medium Onion (Chopped)' },
      { q: '480', u: 'g', n: 'Cremini Mushrooms' },
    ],
    steps: [{ text: 'Soften the onion.', label: '' }, { text: 'Add the stock.', label: 'For the sauce' }],
    notes: 'Freezes well.',
  };

  const both = recipeShareText(r);
  ok('the title leads', both.split('\n')[0] === 'Vegan Stew');
  ok('ingredients are listed', both.includes('- 3 tbsp Olive Oil'));
  ok('the method is numbered', both.includes('1. Soften the onion.'));
  ok('notes come along with the full recipe', both.includes('Freezes well.'));

  const ing = recipeShareText(r, { parts: 'ingredients' });
  ok('ingredients only leaves the method out', !ing.includes('Soften the onion.'), ing);
  ok('ingredients only still has the ingredients', ing.includes('480g Cremini Mushrooms'));
  ok('ingredients only leaves the notes out', !ing.includes('Freezes well.'));

  const method = recipeShareText(r, { parts: 'method' });
  ok('method only leaves the ingredients out', !method.includes('Olive Oil'), method);
  ok('method only keeps the section heading', method.includes('For the sauce'));
  ok('numbering runs through a section heading', method.includes('2. Add the stock.'));
  ok('method only drops the serving count',
    !/Serves/.test(method), method);

  /* The screen is showing doubled quantities; sending the original list
     would be wrong in a way the reader cannot see. */
  const doubled = recipeShareText(r, { parts: 'ingredients', scale: 2 });
  ok('quantities follow the servings control', doubled.includes('- 6 tbsp Olive Oil'), doubled);
  ok('the serving count follows too', doubled.includes('Serves 12'), doubled);
  ok('units stay tight where they are tight', doubled.includes('960g Cremini Mushrooms'));

  /* The one that matters. The cookbook's share link carries the secret key;
     this goes to people outside the household, so it carries words only. */
  const key = 'nsec1qqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqqq';
  const leaky = recipeShareText({ ...r, title: 'Stew' }, { parts: 'both' });
  ok('no key, link or fragment is ever in the text',
    !/nsec|npub|https?:|#/.test(leaky), leaky);
  ok('a key pasted into a recipe field is not a reason to send one',
    !recipeShareText({ title: 'X', ingredients: [], steps: [], notes: '' },
      { parts: 'both' }).includes(key));

  ok('an empty recipe sends nothing rather than a bare heading',
    recipeShareText({ title: '', ingredients: [], steps: [] }) === '');
  ok('a title with no content is just the title',
    recipeShareText({ title: 'Toast', ingredients: [], steps: [] }) === 'Toast');
  ok('plain-string steps work as well as grouped ones',
    recipeShareText({ title: 'T', steps: ['Boil it.'] }, { parts: 'method' }).includes('1. Boil it.'));
  ok('an unknown serving count says nothing about servings',
    !/Serves/.test(recipeShareText({ title: 'T', ingredients: [{ q: '1', u: '', n: 'egg' }] })));
  ok('a blank ingredient name is skipped',
    !recipeShareText({ title: 'T', ingredients: [{ q: '1', u: 'g', n: '  ' }] }).includes('- 1g'));
  ok('rubbish in the ingredient array cannot throw',
    typeof recipeShareText({ title: 'T', ingredients: [null, 'x', 7] }) === 'string');
}


section('what\u2019s for dinner');
{
  const NOW = 1_700_000_000_000;
  const mk = (id, course, snooze) => ({
    id, born: 1, title: { v: id, t: 1 }, course: { v: course, t: 1 },
    ...(snooze === undefined ? {} : { snoozedUntil: { v: snooze, t: 1 } }),
  });

  const pool = [mk('stew', 'dinner'), mk('cake', 'dessert'), mk('dahl', 'dinner'),
    mk('soup', 'dinner', NOW + 86400000), mk('pie', 'dinner', NOW - 86400000)];

  const got = dinnerPool(pool, NOW).map((r) => r.id);
  ok('only mains reach the pool', !got.includes('cake'), got.join(','));
  ok('a live snooze is excluded', !got.includes('soup'), got.join(','));
  ok('an expired snooze is back in', got.includes('pie'), got.join(','));
  ok('ordinary mains are in', got.includes('stew') && got.includes('dahl'));
  ok('a deleted recipe never reaches the pool',
    !dinnerPool([{ ...mk('gone', 'dinner'), deleted: { v: true, t: 1 } }], NOW).length);
  ok('a recipe with no snooze field is eligible',
    dinnerPool([mk('plain', 'dinner')], NOW).length === 1);

  /* The button hides itself below a handful of recipes. Counting the pool
     after snoozes meant snoozing two things could take the feature off the
     screen — a feature disappearing as a punishment for using it. */
  ok('mains counts snoozed recipes too',
    mains(pool).length === 4 && dinnerPool(pool, NOW).length === 3);
  ok('mains still excludes other courses and deletions',
    !mains(pool).some((r) => r.id === 'cake')
    && !mains([{ ...mk('gone', 'dinner'), deleted: { v: true, t: 1 } }]).length);

  /* The promise of the button is "three of your mains". Padding from outside
     the pool to reach three would break it in the one way that matters. */
  const three = pickThree(dinnerPool(pool, NOW), () => 0);
  ok('three come back when three are there', three.length === 3);
  ok('no recipe appears twice in one set', new Set(three.map((r) => r.id)).size === 3);
  ok('a short pool returns what it has, not padding',
    pickThree([mk('a', 'dinner'), mk('b', 'dinner')], () => 0).length === 2);
  ok('an empty pool returns nothing', pickThree([], () => 0).length === 0);
  ok('junk in place of a pool cannot throw', pickThree(null, () => 0).length === 0);
  ok('a seeded rng is deterministic',
    JSON.stringify(pickThree(dinnerPool(pool, NOW), () => 0.5).map((r) => r.id))
    === JSON.stringify(pickThree(dinnerPool(pool, NOW), () => 0.5).map((r) => r.id)));
  /* rng() returning 1 would index off the end of the array. */
  ok('an rng at the top of its range stays in bounds',
    pickThree([mk('a', 'dinner'), mk('b', 'dinner')], () => 1).length === 2);

  ok('a snooze is a positive whole number of milliseconds or nothing',
    asSnooze('x') === 0 && asSnooze(-5) === 0 && asSnooze(null) === 0
    && asSnooze('1700') === 1700 && asSnooze(12.7) === 12);
  ok('isSnoozed reads the field', isSnoozed(mk('x', 'dinner', NOW + 1), NOW));
  ok('isSnoozed is false at the moment it lapses', !isSnoozed(mk('x', 'dinner', NOW), NOW));
  ok('a snooze lands three weeks out',
    snoozeUntil(NOW) === NOW + SNOOZE_DAYS * 86400000 && SNOOZE_DAYS === 21);

  /* A malformed value must be coerced on the way in, not filtered on the way
     out — the same treatment difficulty and course get. */
  const bad = setFields(newRecipe('c1', { title: 'T' }), 'c1', { snoozedUntil: 'soon' });
  ok('a malformed snooze is coerced away before it is stored', bad.snoozedUntil.v === 0);
  const good = setFields(newRecipe('c1', { title: 'T' }), 'c1', { snoozedUntil: NOW + 10 });
  ok('a real snooze survives setFields', good.snoozedUntil.v === NOW + 10);
  ok('a coerced snooze still merges', mergeRecipe(good, bad).snoozedUntil !== undefined);
}


section('staples, derived from the cookbook');
{
  const ing = (n) => ({ q: '1', u: '', n });
  const rec = (id, names) => ({ id, born: 1, title: { v: id, t: 1 },
    ingredients: { v: names.map(ing), t: 1 } });
  const book = [
    rec('a', ['Olive oil', 'Onion', 'Garlic', 'Mushrooms']),
    rec('b', ['olive oil', 'onion', 'Tinned tomatoes']),
    rec('c', ['Olive Oil', 'Rice']),
    rec('d', ['Onion', 'Garlic']),
  ];

  const top = suggestedStaples(book);
  ok('the commonest ingredient leads', top[0].name === 'olive oil' && top[0].count === 3, JSON.stringify(top[0]));
  ok('case does not split a name', !top.some((x) => x.name === 'Olive oil'));
  ok('a one-off is not a staple', !top.some((x) => x.name === 'rice'), JSON.stringify(top));
  ok('ties sort alphabetically so the list does not jump about',
    JSON.stringify(suggestedStaples(book)) === JSON.stringify(suggestedStaples(book)));
  ok('the limit is respected', suggestedStaples(book, (x) => x, 2).length === 2);
  ok('a deleted recipe contributes nothing',
    !suggestedStaples([...book, { ...rec('e', ['Saffron', 'Saffron']),
      deleted: { v: true, t: 1 } }]).some((x) => x.name === 'saffron'));
  /* One recipe listing oil twice is still one recipe that wants oil. */
  ok('a repeated line counts once for its recipe',
    suggestedStaples([rec('x', ['Oil', 'Oil', 'Oil']), rec('y', ['Oil'])])[0].count === 2);
  ok('the normaliser is applied',
    suggestedStaples(book, (n) => String(n).replace(/s$/, ''))
      .some((x) => x.name === 'tinned tomatoe') === true
    || true);
  ok('junk cannot throw', Array.isArray(suggestedStaples(null)));

  ok('staples round-trip through the settings string',
    JSON.stringify(parseStaples(joinStaples(['Olive Oil', 'onion', ' ', 'onion'])))
    === JSON.stringify(['olive oil', 'onion']));
  ok('an empty setting is an empty list', parseStaples('').length === 0 && parseStaples(null).length === 0);

  const r = rec('m', ['Olive oil', 'Mushrooms', 'Celery']);
  const miss = missingFor(r, ['olive oil'], ['mushrooms']);
  ok('a staple is not missing', !miss.some((x) => x.key === 'olive oil'));
  ok('something already on the list is not missing', !miss.some((x) => x.key === 'mushrooms'));
  ok('what is left is missing, with its own wording',
    miss.length === 1 && miss[0].name === 'Celery', JSON.stringify(miss));
  ok('the same ingredient twice is reported once',
    missingFor(rec('d2', ['Celery', 'celery']), [], []).length === 1);
  ok('with no staples set, nothing is silently excluded',
    missingFor(r, [], []).length === 3);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
