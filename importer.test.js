/* Import tests.  node importer.test.js
 *
 * Each fixture is shaped the way a real recipe page is shaped, because the
 * parser's whole job is tolerating the variations rather than the spec.
 */
import {
  importRecipe, extractJsonLdBlocks, findRecipeNode, extractSteps, extractServings,
  extractTags, parseDuration, decodeEntities, clean,
} from './importer.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) pass++; else { fail++; console.log(`  FAIL  ${name}${extra ? `\n        ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);
const page = (json) => `<!doctype html><html><head><title>x</title>
<script type="application/ld+json">${JSON.stringify(json)}</script>
</head><body><h1>ignore me</h1></body></html>`;

/* --- text --------------------------------------------------------------- */
section('text tidying');
{
  ok('named entities', decodeEntities('salt &amp; pepper') === 'salt & pepper');
  ok('numeric entities', decodeEntities('caf&#233;') === 'café');
  ok('hex entities', decodeEntities('caf&#xe9;') === 'café');
  ok('unknown entity is left alone', decodeEntities('&notathing;') === '&notathing;');
  ok('strips tags', clean('<p>Heat the <b>oil</b></p>') === 'Heat the oil');
  ok('br becomes a newline', clean('one<br>two') === 'one\ntwo');
  ok('collapses nbsp', clean('a&nbsp;&nbsp;b') === 'a b');
}

/* --- durations and yields ----------------------------------------------- */
section('durations and yields');
{
  ok('hours and minutes', parseDuration('PT1H30M') === '1 hr 30 min');
  ok('minutes only', parseDuration('PT25M') === '25 min');
  ok('hours only', parseDuration('PT2H') === '2 hr');
  ok('days', parseDuration('P1DT2H') === '1 day 2 hr');
  ok('rubbish gives nothing', parseDuration('soon') === '');
  ok('yield as a number', extractServings({ recipeYield: 4 }) === '4');
  ok('yield as prose', extractServings({ recipeYield: 'Serves 6 people' }) === '6');
  ok('yield as an array', extractServings({ recipeYield: ['8', '8 servings'] }) === '8');
  ok('missing yield', extractServings({}) === '');
}

/* --- the common shape ---------------------------------------------------- */
section('a plain Recipe with HowToStep instructions');
{
  const res = importRecipe(page({
    '@context': 'https://schema.org',
    '@type': 'Recipe',
    name: 'Red lentil soup',
    recipeYield: '4',
    recipeIngredient: ['2 tbsp olive oil', '1 onion, diced', '200g red lentils', 'Salt and pepper'],
    recipeInstructions: [
      { '@type': 'HowToStep', text: 'Soften the onion in the oil.' },
      { '@type': 'HowToStep', text: 'Add the lentils and simmer 25 minutes.' },
    ],
    prepTime: 'PT10M', cookTime: 'PT25M',
    keywords: 'soup, vegan, batch cooking',
    description: 'A cheap weeknight soup.',
    author: { '@type': 'Person', name: 'A Cook' },
  }), 'https://example.com/soup');
  ok('imports', res.ok, res.reason);
  ok('title', res.fields?.title === 'Red lentil soup');
  ok('servings', res.fields?.servings === '4');
  ok('four ingredients', res.fields?.ingredients.length === 4);
  ok('quantity and unit split out', res.fields?.ingredients[2].u === 'g' && res.fields?.ingredients[2].q === '200');
  ok('unparseable ingredient still kept', res.fields?.ingredients[3].n === 'Salt and pepper');
  ok('two steps', res.fields?.steps.length === 2);
  ok('tags normalised', res.fields?.tags === 'soup, vegan, batch cooking');
  ok('times in notes', /Prep 10 min . Cook 25 min/.test(res.fields?.notes || ''));
  ok('attribution kept', (res.fields?.notes || '').includes('https://example.com/soup'));
}

/* --- the awkward shapes -------------------------------------------------- */
section('@graph, @type array, HTML blob instructions, vulgar fractions');
{
  const res = importRecipe(page({
    '@context': 'https://schema.org',
    '@graph': [
      { '@type': 'Organization', name: 'Some Food Blog' },
      { '@type': 'WebPage', name: 'Not the recipe' },
      {
        '@type': ['NewsArticle', 'Recipe'],
        name: 'Pancakes &amp; syrup',
        recipeYield: ['makes 8'],
        recipeIngredient: ['1½ cups plain flour', '¾ cup oat milk', '2-3 tbsp sugar'],
        recipeInstructions: '<p>Whisk the dry ingredients.</p><p>Add the milk.</p><p>Fry in a hot pan.</p>',
        recipeCategory: ['Breakfast'],
        recipeCuisine: 'American',
        keywords: ['pancakes', 'breakfast'],
      },
    ],
  }));
  ok('finds the recipe inside @graph past other nodes', res.ok, res.reason);
  ok('entity-decoded title', res.fields?.title === 'Pancakes & syrup');
  ok('yield from an array of prose', res.fields?.servings === '8');
  ok('vulgar fraction became ascii', res.fields?.ingredients[0].q === '1 1/2');
  ok('bare vulgar fraction', res.fields?.ingredients[1].q === '3/4');
  ok('range preserved', res.fields?.ingredients[2].q === '2-3');
  ok('HTML blob split into three steps', res.fields?.steps.length === 3,
    JSON.stringify(res.fields?.steps));
  ok('step text is clean', res.fields?.steps[0] === 'Whisk the dry ingredients.');
  ok('category and cuisine folded into tags, deduped',
    res.fields?.tags === 'pancakes, breakfast, american', res.fields?.tags);
}

section('HowToSection nesting');
{
  const steps = extractSteps({
    recipeInstructions: [
      { '@type': 'HowToSection', name: 'For the sauce',
        itemListElement: [{ '@type': 'HowToStep', text: 'Blend the tomatoes.' },
                          { '@type': 'HowToStep', text: 'Season well.' }] },
      { '@type': 'HowToSection', name: 'To assemble',
        itemListElement: [{ '@type': 'HowToStep', text: 'Layer it up.' }] },
    ],
  });
  ok('section headings kept as lines', steps[0] === 'For the sauce:', JSON.stringify(steps));
  ok('all steps flattened in order', steps.length === 5);
  ok('second heading in place', steps[3] === 'To assemble:');
}

section('old-style fields and a plain-string instruction list');
{
  const res = importRecipe(page({
    '@type': 'http://schema.org/Recipe',
    name: 'Dal',
    ingredients: '200g split red lentils\n1 tsp cumin\n1 onion',
    recipeInstructions: 'Rinse the lentils.\nSimmer with the cumin.\nFry the onion and stir through.',
  }));
  ok('namespaced @type recognised', res.ok, res.reason);
  ok('legacy ingredients field, newline separated', res.fields?.ingredients.length === 3);
  ok('newline-separated instruction string', res.fields?.steps.length === 3);
}

section('one long paragraph of instructions');
{
  const long = 'Heat the oil in a large pan over a medium heat until it shimmers. '
    + 'Add the onion and cook gently for about ten minutes until soft and translucent. '
    + 'Stir in the garlic and spices and cook for another minute until fragrant. '
    + 'Tip in the tomatoes and lentils, bring to a simmer and cook for twenty five minutes.';
  const steps = extractSteps({ recipeInstructions: long });
  ok('split on sentence boundaries', steps.length === 4, JSON.stringify(steps.length));
  ok('no leading whitespace left', steps.every((s) => s === s.trim()));
}

/* --- failure paths ------------------------------------------------------- */
section('failures report a reason');
{
  const noLd = importRecipe('<html><body><h1>Soup</h1><p>Lovely.</p></body></html>');
  ok('page with no JSON-LD', !noLd.ok && /no schema.org recipe data/.test(noLd.reason), noLd.reason);
  const notRecipe = importRecipe(page({ '@type': 'Article', name: 'About us' }));
  ok('JSON-LD that is not a recipe', !notRecipe.ok, notRecipe.reason);
  const empty = importRecipe('');
  ok('empty input', !empty.ok);
  const broken = importRecipe('<script type="application/ld+json">{ oh dear }</script>');
  ok('unparseable JSON-LD says so', !broken.ok && /could not read it/.test(broken.reason), broken.reason);
  const trailing = importRecipe(
    '<script type="application/ld+json">{"@type":"Recipe","name":"Trailing comma",'
    + '"recipeIngredient":["1 onion",],}</script>');
  ok('trailing commas are repaired', trailing.ok, trailing.reason);
  ok('and the repaired recipe is usable', trailing.fields?.title === 'Trailing comma');
  const titleless = importRecipe(page({ '@type': 'Recipe', description: 'nothing useful' }));
  ok('a recipe with nothing in it is rejected', !titleless.ok, titleless.reason);
}

section('multiple JSON-LD blocks on one page');
{
  const html = '<script type="application/ld+json">{"@type":"BreadcrumbList"}</script>'
    + '<script type=\'application/ld+json\'>{"@type":"Recipe","name":"Second block",'
    + '"recipeIngredient":["1 tin chopped tomatoes"]}</script>';
  ok('two blocks found', extractJsonLdBlocks(html).length === 2);
  const res = importRecipe(html);
  ok('recipe taken from the later block', res.ok && res.fields.title === 'Second block', res.reason);
  ok('tin parsed as a unit', res.fields?.ingredients[0].u === 'tin');
}

section('accepts an already-parsed object');
{
  const res = importRecipe({ '@type': 'Recipe', name: 'From an object', recipeIngredient: ['2 eggs'] });
  ok('object input', res.ok && res.fields.title === 'From an object');
  ok('finds nothing in a non-recipe object', !importRecipe({ foo: 1 }).ok);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
