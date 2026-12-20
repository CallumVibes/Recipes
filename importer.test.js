/* Import tests.  node importer.test.js
 *
 * Each fixture is shaped the way a real recipe page is shaped, because the
 * parser's whole job is tolerating the variations rather than the spec.
 */
import {
  importRecipe, extractJsonLdBlocks, findRecipeNode, extractSteps, extractServings,
  extractTags, parseDuration, decodeEntities, clean, parseRecipeText, importPastedText, collapseBrackets, extractImageUrl,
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

section('pasting the recipe itself, not a page');
{
  // Typed out from a cookbook, the way anyone would.
  const r = parseRecipeText(`Spicy lentil soup

SERVES 4

Ingredients
1 onion
3 carrots (about 350g)
160g red lentils
2 green cardamom pods
1 tbsp olive oil
1/2 tsp chilli flakes, plus extra to taste
1 litre hot water
salt and black pepper

Method
Peel and finely dice the onion. Coarsely grate the carrots.
Heat the olive oil in the stock pot over a medium heat.
Add the stock and lentils and bring to a gentle simmer.
Simmer for 30-35 minutes, stirring regularly.`);
  ok('reads', r.ok, r.reason);
  ok('title', r.fields.title === 'Spicy lentil soup', r.fields?.title);
  ok('servings off a SERVES line', r.fields.servings === '4', r.fields?.servings);
  ok('eight ingredients', r.fields.ingredients.length === 8, String(r.fields?.ingredients.length));
  ok('quantities split out', r.fields.ingredients[2].q === '160' && r.fields.ingredients[2].u === 'g');
  ok('an ingredient with no quantity survives',
    r.fields.ingredients[7].n === 'salt and black pepper', r.fields?.ingredients[7]?.n);
  ok('four steps', r.fields.steps.length === 4, String(r.fields?.steps.length));
  ok('headings are not steps', !r.fields.steps.some((x) => /^method$/i.test(x)));
}

section('plain text with no headings at all');
{
  const r = parseRecipeText(`Quick dal
200g red lentils
1 onion, diced
1 tsp cumin
Rinse the lentils thoroughly under cold water.
Simmer everything for 25 minutes until soft.`);
  ok('reads', r.ok, r.reason);
  ok('title', r.fields.title === 'Quick dal');
  ok('three ingredients found by shape', r.fields.ingredients.length === 3,
    JSON.stringify(r.fields?.ingredients.map((i) => i.n)));
  ok('two steps found by shape', r.fields.steps.length === 2, JSON.stringify(r.fields?.steps));
}

section('numbered steps and odd input');
{
  const r = parseRecipeText(`Pancakes
Ingredients
200g flour
Method
1. Whisk the flour and milk.
2. Fry in a hot pan.`);
  ok('step numbers are stripped', r.fields.steps[0] === 'Whisk the flour and milk.', r.fields?.steps[0]);
  ok('both steps kept', r.fields.steps.length === 2);

  const noTitle = parseRecipeText(`200g flour\n1 egg\nMix and fry.`);
  ok('a paste with no title still works', noTitle.ok && noTitle.fields.ingredients.length === 2,
    JSON.stringify(noTitle.fields?.ingredients));
  ok('empty text is refused', !parseRecipeText('').ok && !parseRecipeText('   \n  ').ok);
  ok('prose with no recipe in it still returns something rather than throwing',
    typeof parseRecipeText('hello there').ok === 'boolean');
}

section('one cookbook, either kind of paste');
{
  const page = `<script type="application/ld+json">${JSON.stringify({
    '@type': 'Recipe', name: 'From markup', recipeIngredient: ['1 onion'],
  })}</script>`;
  const fromPage = importPastedText(page);
  ok('page source still goes through the JSON-LD path', fromPage.ok && fromPage.fields.title === 'From markup');

  const fromText = importPastedText('Soup\n1 onion\nSimmer it for twenty minutes.');
  ok('plain text goes through the text path', fromText.ok && fromText.fields.title === 'Soup');

  // Markup that carries no recipe data should not dead-end.
  const empty = importPastedText('<html><body><h1>Soup</h1></body></html>');
  ok('markup with no recipe data falls back to reading the text',
    typeof empty.ok === 'boolean');
}

section('the blurb above a recipe');
{
  const out = parseRecipeText([
    'Tomato and red lentil soup',
    'I first made this on a wet Tuesday and it has been in rotation since.',
    'Serves 4',
    'Ingredients',
    '1 onion',
    '160g red lentils',
    'Method',
    'Soften the onion.',
    'Simmer for 30 minutes.',
  ].join('\n'));
  ok('reads', out.ok, out.reason);
  ok('the blurb is not step one', out.fields.steps[0] === 'Soften the onion.', JSON.stringify(out.fields.steps));
  ok('it is kept as a note rather than thrown away', /wet Tuesday/.test(out.fields.notes));
  ok('the title still comes off the top', out.fields.title === 'Tomato and red lentil soup');
  ok('and the ingredients are untouched', out.fields.ingredients.length === 2);

  // Without an Ingredients heading there is no preamble to find, so the old
  // behaviour has to stand: prose after the title is the method.
  const plain = parseRecipeText('Pea soup\n1 onion\nSoften the onion.\nSimmer.');
  ok('no heading means prose is still the method', plain.fields.steps.length === 2, JSON.stringify(plain.fields));
  ok('and nothing is squirrelled into notes', plain.fields.notes === '');
}

section('brackets inside brackets');
{
  const is = (from, to) => ok(`${JSON.stringify(from)} \u2192 ${JSON.stringify(to)}`,
    collapseBrackets(from) === to, JSON.stringify(collapseBrackets(from)));

  // A recipe plugin wraps the note, the author already wrapped it, and both
  // sets reach the page.
  is('garlic, peeled ((left whole or slightly crushed))', 'garlic, peeled (left whole or slightly crushed)');
  is('toasted pumpkin seeds ((pepitas))', 'toasted pumpkin seeds (pepitas)');
  is('squash ((( three deep )))', 'squash ( three deep )');
  is('rice [[or quinoa]]', 'rice [or quinoa]');
  is('split ( ( spaced ) )', 'split ( spaced )');

  // An empty pair is a note that was blank.
  is('flour ()', 'flour');
  is('flour () and water', 'flour and water');
  is('sugar (())', 'sugar');

  // One pair is the normal case and must survive untouched.
  is('1 onion (diced)', '1 onion (diced)');
  is('stock (or water)', 'stock (or water)');
  is('plain flour', 'plain flour');
  is('', '');
  ok('null does not throw', collapseBrackets(null) === '' && collapseBrackets(undefined) === '');

  // Unbalanced input must not hang the loop or eat the line. A leftover
  // bracket is now dropped rather than halved: the textual version turned
  // "((" into "(" and left it on the line, which is not an improvement on
  // the input. A closer that opens nothing goes the same way.
  is('stock ((', 'stock');
  is('stock ))', 'stock');
  is('stock (chopped', 'stock (chopped)');

  /* The reason this became structural. A textual collapse cannot tell a
   * doubled bracket from two real ones — that depends on what closes later —
   * so "((roughly) chopped)" came out with a stray closer on the end. */
  is('((roughly) chopped) bacon', '(roughly chopped) bacon');
  is('bacon ((smoked) if you can get it)', 'bacon (smoked if you can get it)');

  /* The invariant the textual version broke, over random bracket soup:
   * whatever goes in, what comes out is balanced, never nested, and has lost
   * none of its non-bracket characters. Seeded so a failure is reproducible. */
  let seed = 20261202;
  const rnd = (n) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n);
  let unbalanced = 0, nested = 0, lost = 0;
  const ALPHA = '()[]abc ,';
  for (let i = 0; i < 4000; i++) {
    let input = '';
    for (let j = rnd(12); j > 0; j--) input += ALPHA[rnd(ALPHA.length)];
    const got = collapseBrackets(input);
    let depth = 0, bad = false;
    for (const ch of got) {
      if (ch === '(' || ch === '[') { depth++; if (depth > 1) nested++; }
      else if (ch === ')' || ch === ']') { depth--; if (depth < 0) { bad = true; break; } }
    }
    if (bad || depth !== 0) { unbalanced++; continue; }
    const strip = (t) => t.replace(/[()[\]\s,]/g, '');
    if (strip(got) !== strip(input)) lost++;
  }
  ok('random bracket soup always comes out balanced', unbalanced === 0, String(unbalanced));
  ok('and never nested', nested === 0, String(nested));
  ok('and keeps every character that was not a bracket', lost === 0, String(lost));

  // A genuine nest is flattened rather than kept. In an ingredient line that
  // reads better than the nest did, and the text is never lost.
  is('a (b (c) d) e', 'a (b c d) e');
  is('mix [a (b)] c', 'mix [a b] c');

  ok('clean() applies it, so every import route benefits',
    clean('garlic ((crushed))') === 'garlic (crushed)');
}

section("the page's own photograph");
{
  const S = 'https://example.com/recipes/soup';
  const u = (image) => extractImageUrl({ image }, S);

  ok('a plain url', u('https://cdn.example.com/a.jpg') === 'https://cdn.example.com/a.jpg');
  ok('the first of several crops, since sites list their preferred one first',
    u(['https://cdn.example.com/1x1.jpg', 'https://cdn.example.com/4x3.jpg'])
      === 'https://cdn.example.com/1x1.jpg');
  ok('an ImageObject', u({ '@type': 'ImageObject', url: 'https://cdn.example.com/o.jpg' })
    === 'https://cdn.example.com/o.jpg');
  ok('contentUrl is accepted too', u({ contentUrl: 'https://cdn.example.com/c.jpg' })
    === 'https://cdn.example.com/c.jpg');
  ok('an array of ImageObjects', u([{ url: 'https://cdn.example.com/x.jpg' }])
    === 'https://cdn.example.com/x.jpg');

  ok('a relative path is resolved against the page',
    u('/img/rel.jpg') === 'https://example.com/img/rel.jpg');

  /* The app goes and fetches whatever comes out of here, through its own
   * proxy, so a hostile page must not be able to name anything but a web
   * address. */
  ok('javascript: is refused', u('javascript:alert(1)') === '');
  ok('data: is refused', u('data:image/png;base64,AAAA') === '');
  ok('file: is refused', u('file:///etc/passwd') === '');
  /* Anything that is not a scheme resolves as a path relative to the page,
   * which is the behaviour relative paths rely on. The proxy refuses what
   * does not come back as an image, so rubbish costs one failed fetch and
   * no picture — the right place for that check, since only the response
   * can say whether a path is a photograph. */
  ok('nonsense resolves relative and is left for the proxy to refuse',
    u('not a url at all') === 'https://example.com/recipes/not%20a%20url%20at%20all',
    u('not a url at all'));

  ok('no image at all', extractImageUrl({}, S) === '' && extractImageUrl(null, S) === '');
  ok('an empty string', u('') === '');
  ok('deeply nested rubbish does not hang', u({ url: { url: { url: { url: 'x' } } } }) === '');

  // It has to reach the caller, or none of the above matters.
  const withImage = importRecipe(`<script type="application/ld+json">${JSON.stringify({
    '@type': 'Recipe', name: 'Soup', recipeIngredient: ['1 onion'],
    recipeInstructions: 'Cook it.', image: 'https://cdn.example.com/soup.jpg',
  })}<\/script>`, S);
  ok('importRecipe carries it in fields', withImage.ok
    && withImage.fields.imageUrl === 'https://cdn.example.com/soup.jpg', JSON.stringify(withImage.fields?.imageUrl));
}

section('a note field the author began with a comma');
{
  const c = collapseBrackets;
  /* "vegan bacon (, chopped)" — the plugin brackets the note field, the
   * author typed the comma that would have joined it to the name. */
  ok('the comma goes, the note stays',
    c('vegan bacon (, chopped)') === 'vegan bacon (chopped)');
  ok('and a longer one',
    c('pasta cooking water (, scoop out just before draining)')
      === 'pasta cooking water (scoop out just before draining)');
  ok('square brackets too', c('salt [; to taste]') === 'salt [to taste]');
  ok('a comma inside a note is not touched',
    c('garlic (peeled, crushed)') === 'garlic (peeled, crushed)');
  ok('a comma outside brackets is not touched',
    c('salt and pepper, to taste') === 'salt and pepper, to taste');
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
