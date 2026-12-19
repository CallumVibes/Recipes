/* Photo import tests.  node vision.test.js */
import {
  visionRequest, recipeResponseFormat, extractContent, extractJson, readVisionResponse,
  deriveAuthSecret, signRequest, timestampFresh, AUTH_WINDOW_SECONDS, DEFAULT_VISION_MODEL,
  repairTruncatedJson, compactToSchema, MAX_PAGES, RECIPE_PROMPT, multiPagePrompt,
} from './vision.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) pass++; else { fail++; console.log(`  FAIL  ${name}${extra ? `\n        ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);
const reply = (content) => ({ choices: [{ message: { role: 'assistant', content } }] });

const RECIPE = {
  '@context': 'https://schema.org', '@type': 'Recipe',
  name: 'Dal',
  recipeYield: '4',
  recipeIngredient: ['200g red lentils', '1 onion, diced', '1½ tsp cumin'],
  recipeInstructions: [
    { '@type': 'HowToStep', text: 'Rinse the lentils.' },
    { '@type': 'HowToStep', text: 'Simmer for 25 minutes.' },
  ],
};

section('the request');
{
  const r = visionRequest('data:image/jpeg;base64,AAAA', 'some/model');
  ok('model passed through', r.model === 'some/model');
  ok('defaults to a vision model', visionRequest('data:x').model === DEFAULT_VISION_MODEL);
  ok('temperature is zero for transcription', r.temperature === 0);
  ok('enough room for a full cookbook page', r.max_tokens >= 6000, String(r.max_tokens));
  ok('asks for json only', /JSON only/.test(r.messages[0].content[0].text));
  ok('does not send response_format by default', r.response_format === undefined,
    'a model that chokes on it returns empty content, which reads as "returned nothing"');
  ok('json mode is available when asked for',
    visionRequest('data:x', 'm', { jsonMode: true }).response_format.type === 'json_schema');
  const parts = r.messages[0].content;
  ok('sends text then image', parts[0].type === 'text' && parts[1].type === 'image_url');
  ok('the image is the data url', parts[1].image_url.url === 'data:image/jpeg;base64,AAAA');
  ok('the prompt forbids inventing', /Never invent/.test(parts[0].text));
  ok('it asks for the compact shape, not schema.org',
    /\{"title":"","serves":"","ingredients"/.test(parts[0].text) && !/@type/.test(parts[0].text));
  ok('it allows for a rotated photo', /may be rotated/.test(parts[0].text));
  ok('it knows about bar-separated steps', /vertical bar/.test(parts[0].text));
  ok('it excludes nutrition banners and equipment lists',
    /nutrition banners/.test(parts[0].text) && /equipment lists/.test(parts[0].text));
  ok('the schema names the fields importer.js reads',
    Object.keys(recipeResponseFormat().json_schema.schema.properties).includes('recipeIngredient'));
}

section('getting the text out of a reply');
{
  ok('plain string content', extractContent(reply('hello')) === 'hello');
  ok('content as parts', extractContent(reply([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }])) === 'ab');
  ok('no choices', extractContent({}) === '');
  ok('null', extractContent(null) === '');
}

section('getting the json out of the text');
{
  ok('bare json', extractJson('{"a":1}').a === 1);
  ok('fenced json', extractJson('```json\n{"a":2}\n```').a === 2);
  ok('fenced without a language', extractJson('```\n{"a":3}\n```').a === 3);
  ok('prose either side', extractJson('Here you go:\n{"a":4}\nHope that helps!').a === 4);
  ok('trailing comma repaired', extractJson('{"a":5,}').a === 5);
  ok('nested braces survive', extractJson('{"a":{"b":6}}').a.b === 6);
  ok('nothing parseable', extractJson('sorry, I cannot read that') === null);
  ok('empty', extractJson('') === null && extractJson(null) === null);
}

section('a good transcription');
{
  const out = readVisionResponse(reply(JSON.stringify(RECIPE)));
  ok('reads', out.ok, out.reason);
  ok('title', out.fields.title === 'Dal');
  ok('servings', out.fields.servings === '4');
  ok('three ingredients', out.fields.ingredients.length === 3);
  ok('quantity and unit split by the existing parser',
    out.fields.ingredients[0].q === '200' && out.fields.ingredients[0].u === 'g');
  ok('vulgar fraction normalised on the way through',
    out.fields.ingredients[2].q === '1 1/2', out.fields.ingredients[2].q);
  ok('two steps', out.fields.steps.length === 2);

  // Wrapped in a code fence, which models do regardless of instructions.
  const fenced = readVisionResponse(reply('```json\n' + JSON.stringify(RECIPE) + '\n```'));
  ok('survives a code fence', fenced.ok && fenced.fields.title === 'Dal');

  // Some gateways hand back an object rather than a string.
  const asObject = readVisionResponse({ choices: [{ message: { content: RECIPE } }] });
  ok('survives content as an object', asObject.ok && asObject.fields.title === 'Dal');

  // A model that omits @type should still be understood.
  const untagged = { ...RECIPE }; delete untagged['@type'];
  ok('an untagged recipe is still read', readVisionResponse(reply(JSON.stringify(untagged))).ok);

  // Some models nest it.
  const nested = readVisionResponse(reply(JSON.stringify({ recipe: RECIPE })));
  ok('a nested recipe is found', nested.ok && nested.fields.title === 'Dal');
}

section('transcription notes reach the cook');
{
  const out = readVisionResponse(reply(JSON.stringify({
    ...RECIPE, transcriptionNote: 'the oven temperature was cut off',
  })));
  ok('kept', out.ok && /cut off/.test(out.fields.notes), out.fields?.notes);
  ok('and marked as coming from a photo', /Transcribed from a photo/.test(out.fields.notes));
}

section('failures say why');
{
  const notRecipe = readVisionResponse(reply(JSON.stringify({ error: 'not a recipe' })));
  ok('the model says it is not a recipe', !notRecipe.ok && /not a recipe/.test(notRecipe.reason));

  const apiError = readVisionResponse({ error: { message: 'insufficient credit' } });
  ok('an api error is surfaced', !apiError.ok && /insufficient credit/.test(apiError.reason));
  ok('an api error given as a string', !readVisionResponse({ error: 'rate limited' }).ok);

  const empty = readVisionResponse(reply(''));
  ok('empty reply', !empty.ok);
  ok('and says what to do about it', /another in settings/.test(empty.reason), empty.reason);
  // Empty content with finish_reason "length" means the model reasoned until
  // it ran out and never wrote an answer. More tokens make that worse, not
  // better, so the advice has to be "change the model".
  const thinking = readVisionResponse({ choices: [{ finish_reason: 'length', message: { content: '' } }] });
  ok('a model that thought itself out of budget is named as such',
    /budget thinking/.test(thinking.reason), thinking.reason);
  ok('and is told to change the model, not the photo',
    /change the model in settings/.test(thinking.reason) && !/photograph/.test(thinking.reason));
  ok('unreadable reply', !readVisionResponse(reply('I am unable to help with that')).ok);
  ok('json that is not a recipe',
    !readVisionResponse(reply('{"colour":"blue"}')).ok);
  ok('null response', !readVisionResponse(null).ok);
}

section('proving the request came from this household');
{
  const skA = 'a'.repeat(64), skB = 'b'.repeat(64);
  const secretA = await deriveAuthSecret(skA);
  const secretA2 = await deriveAuthSecret(skA);
  const secretB = await deriveAuthSecret(skB);
  ok('deterministic', secretA === secretA2);
  ok('different keys give different secrets', secretA !== secretB);
  ok('it is a sha-256 hex digest', /^[0-9a-f]{64}$/.test(secretA));
  ok('and is not the key itself', !secretA.includes(skA) && secretA !== skA,
    'the worker must never hold anything that could decrypt a recipe');

  const body = JSON.stringify({ model: 'x' });
  const sig = await signRequest(secretA, 1764450000, body);
  ok('signature is hex', /^[0-9a-f]{64}$/.test(sig));
  ok('stable for the same inputs', sig === await signRequest(secretA, 1764450000, body));
  ok('changes with the timestamp', sig !== await signRequest(secretA, 1764450001, body));
  ok('changes with the body', sig !== await signRequest(secretA, 1764450000, '{"model":"y"}'));
  ok('changes with the secret', sig !== await signRequest(secretB, 1764450000, body));
  ok('an object body is serialised the same as its json',
    await signRequest(secretA, 1, { a: 1 }) === await signRequest(secretA, 1, '{"a":1}'));

  const now = 1764450000;
  ok('fresh now', timestampFresh(now, now));
  ok('fresh just inside the window', timestampFresh(now - AUTH_WINDOW_SECONDS + 1, now));
  ok('stale outside it', !timestampFresh(now - AUTH_WINDOW_SECONDS - 1, now));
  ok('a future timestamp is also bounded', !timestampFresh(now + AUTH_WINDOW_SECONDS + 1, now));
  ok('rubbish is not fresh', !timestampFresh('soon', now) && !timestampFresh(undefined, now));
}

section('rescuing a reply that was cut off');
{
  const r = repairTruncatedJson;
  ok('closes an object', JSON.parse(r('{"a":1,')).a === 1);
  ok('closes nested containers', JSON.parse(r('{"a":{"b":[1,2,')).a.b.length === 2);
  ok('drops a half-written key and value', JSON.parse(r('{"a":1,"b":"half')).a === 1);
  ok('drops a trailing comma', JSON.parse(r('{"a":1,"b":2,')).b === 2);
  ok('leaves complete json alone', JSON.parse(r('{"a":1}')).a === 1);
  // Conservative on purpose: a bare trailing number could have been cut
  // mid-digits ("2" might have been "25"), so it is dropped rather than
  // guessed at. Quantities matter too much to invent.
  ok('a possibly-truncated number is dropped', JSON.parse(r('{"a":[1,2')).a.length === 1);
  ok('nothing to work with', r('no json here') === null && r('') === null);

  // The real case: a recipe cut off mid-method.
  const cut = '{"@type":"Recipe","name":"Spicy lentil soup","recipeYield":"4",'
    + '"recipeIngredient":["1 onion","160g red lentils","1 tbsp olive oil"],'
    + '"recipeInstructions":[{"@type":"HowToStep","text":"Dice the onion."},'
    + '{"@type":"HowToStep","text":"Heat the oil and soften the onio';
  const out = readVisionResponse({
    choices: [{ finish_reason: 'length', message: { content: cut } }],
  });
  ok('a cut-off recipe is still read', out.ok, out.reason);
  ok('title survives', out.fields.title === 'Spicy lentil soup');
  ok('all three ingredients survive', out.fields.ingredients.length === 3);
  ok('the complete step survives', out.fields.steps[0] === 'Dice the onion.');
  ok('the cook is warned the end may be missing',
    /cut off, so check the end/.test(out.fields.notes), out.fields.notes);

  // Cut off so early there is nothing to salvage.
  const hopeless = readVisionResponse({
    choices: [{ finish_reason: 'length', message: { content: 'Here is the rec' } }],
  });
  ok('an unsalvageable truncation says to try another model',
    !hopeless.ok && /another model in settings/.test(hopeless.reason), hopeless.reason);
}

section('the compact shape the model is asked for');
{
  const out = readVisionResponse(reply(JSON.stringify({
    title: 'Spicy lentil soup',
    serves: '4',
    ingredients: ['1 onion', '160g red lentils', '1\u00bd tsp cumin'],
    steps: ['Peel and dice the onion', 'Simmer for 30 minutes'],
  })));
  ok('reads', out.ok, out.reason);
  ok('title', out.fields.title === 'Spicy lentil soup');
  ok('serves', out.fields.servings === '4');
  ok('ingredients still go through the tested parser',
    out.fields.ingredients[1].q === '160' && out.fields.ingredients[1].u === 'g');
  ok('and still normalise fractions', out.fields.ingredients[2].q === '1 1/2');
  ok('steps in order', out.fields.steps[0] === 'Peel and dice the onion');

  ok('serves as a number not a string', readVisionResponse(reply(JSON.stringify({
    title: 'x', serves: 4, ingredients: ['1 egg'], steps: ['Fry it'],
  }))).fields.servings === '4');

  // schema.org still works, in case a model produces it regardless.
  ok('schema.org is still accepted', readVisionResponse(reply(JSON.stringify(RECIPE))).ok);
  ok('a non-recipe object is still rejected', !readVisionResponse(reply('{"colour":"blue"}')).ok);
  ok('compactToSchema ignores something that is not the compact shape',
    compactToSchema({ foo: 1 }) === null && compactToSchema(null) === null);
}

section('a recipe photographed across more than one page');
{
  const A = 'data:image/webp;base64,AAA';
  const B = 'data:image/webp;base64,BBB';
  const C = 'data:image/webp;base64,CCC';
  const parts = (b) => b.messages[0].content;
  const images = (b) => parts(b).filter((p) => p.type === 'image_url').map((p) => p.image_url.url);

  /* One page keeps the single-page prompt exactly as it was: the multi-page
   * wording would be a lie about a single photograph, and this path is the
   * one that already works. */
  const one = visionRequest(A);
  ok('a single image still sends one image', images(one).length === 1);
  ok('and the unchanged prompt', parts(one)[0].text === RECIPE_PROMPT);
  ok('a bare string is accepted as before', images(one)[0] === A);

  const two = visionRequest([A, B]);
  ok('two pages send two images', images(two).length === 2);
  ok('in the order given', images(two)[0] === A && images(two)[1] === B);
  ok('the text part comes first', parts(two)[0].type === 'text');

  /* The failure this prevents is a confident one: handed a second page with
   * no explanation, a model transcribes the first and stops, and the answer
   * looks complete. */
  const p = parts(two)[0].text;
  ok('the prompt says how many pages there are', p.includes('2 photographs are 2 pages'));
  ok('and that they are one recipe', /ONE recipe/.test(p));
  ok('and warns off one-recipe-per-page', /not return one recipe per page/i.test(p));
  ok('and keeps the original instructions', p.includes(RECIPE_PROMPT));

  ok('three pages are counted correctly',
    parts(visionRequest([A, B, C]))[0].text.includes('3 photographs are 3 pages'));

  /* Each page costs its own image tokens, and the output budget is shared. */
  ok('there is a page cap', MAX_PAGES >= 2 && MAX_PAGES <= 6);
  ok('and it is enforced rather than advisory',
    images(visionRequest(Array(MAX_PAGES + 3).fill(A))).length === MAX_PAGES);

  ok('empty entries are dropped', images(visionRequest([A, '', null, B])).length === 2);
  ok('an empty list sends no images', images(visionRequest([])).length === 0);
  ok('and still sends the single-page prompt there',
    parts(visionRequest([]))[0].text === RECIPE_PROMPT);

  // The rest of the body must not drift with the page count.
  ok('temperature stays at zero', visionRequest([A, B]).temperature === 0);
  ok('the budget is unchanged', visionRequest([A, B]).max_tokens === visionRequest(A).max_tokens);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
