/* Recipes — CRDT core.
 *
 * Pure JS, zero imports, no DOM: so it runs unchanged in the browser and in
 * node, which is the point — the merge properties are tested in test.js
 * rather than asserted in a comment.
 *
 * Carried over from Pantry unchanged: the LWW register, mergeReg, and the
 * monotonic clock. What changed is the unit of replication. Pantry keeps one
 * state object for the whole list and publishes it as a single event; a cookbook of
 * recipes does not fit in one event (48 KB of plaintext, ~17 typical recipes),
 * so here each recipe is its own replicated document and the merge is applied
 * per recipe. There is deliberately NO index document: recipes are discovered
 * by subscribing to the author's events, so there is no second thing to keep
 * consistent and no "index lists a recipe whose event is missing" state.
 */

/* --- monotonic clock ------------------------------------------------------ */
/* Timestamps must never go backwards within a session, or an edit made in the
 * same millisecond as a merge can lose. observe() pulls our clock forward past
 * anything we receive, so our next write beats what we have already seen. */
let lastTs = 0;
export function now() { const t = Math.max(Date.now(), lastTs + 1); lastTs = t; return t; }
export function observe(t) { if (t > lastTs) lastTs = t; }
export function clockState() { return lastTs; }          // for diagnostics

export function randomHex(n, rng) {
  const b = new Uint8Array(n);
  if (rng) rng(b); else crypto.getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}
export const newClientId = (rng) => randomHex(4, rng);
export const newRecipeId = (rng) => randomHex(8, rng);

/* --- LWW register --------------------------------------------------------- */
/* {v: value, t: timestamp, c: clientId}. Ties break on clientId so two devices
 * writing in the same millisecond converge on the same winner rather than each
 * keeping its own. Unchanged from Pantry. */
export const reg = (v, c) => ({ v, t: now(), c });
export function mergeReg(a, b) {
  if (a.t !== b.t) return a.t > b.t ? a : b;
  if (a.c !== b.c) return a.c > b.c ? a : b;
  return a;
}

/* --- the recipe document -------------------------------------------------- */
/* Every field is a register, including the two arrays. ingredients and steps
 * merge whole-array rather than element-wise: two devices editing different
 * steps of the same recipe at once means one device's edit wins outright.
 * That is the deliberate trade — element-wise would need a sequence CRDT, and
 * in a household the realistic conflict is "two people opened the same recipe",
 * not "two people edited step 4 simultaneously". Revisit if it ever bites. */
export const RECIPE_FIELDS = ['title', 'servings', 'tags', 'notes', 'ingredients', 'steps', 'image', 'favourite', 'difficulty', 'course', 'snoozedUntil', 'deleted'];
const EMPTY_REG = { v: '', t: 0, c: '' };
const MISSING = {
  ingredients: { v: [], t: 0, c: '' }, steps: { v: [], t: 0, c: '' },
  image: { v: '', t: 0, c: '' },
  favourite: { v: false, t: 0, c: '' }, difficulty: { v: '', t: 0, c: '' },
  course: { v: '', t: 0, c: '' }, snoozedUntil: { v: 0, t: 0, c: '' },
  deleted: { v: false, t: 0, c: '' },
};
const field = (r, k) => r[k] || MISSING[k] || EMPTY_REG;

export function newRecipe(c, f = {}, rng) {
  return {
    id: f.id || newRecipeId(rng),
    born: now(),
    title: reg(f.title || '', c),
    servings: reg(f.servings || '', c),
    tags: reg(f.tags || '', c),
    notes: reg(f.notes || '', c),
    ingredients: reg(f.ingredients || [], c),
    steps: reg(f.steps || [], c),
    image: reg(f.image || '', c),
    favourite: reg(f.favourite || false, c),
    difficulty: reg(COERCE.difficulty(f.difficulty), c),
    course: reg(COERCE.course(f.course), c),
    deleted: reg(false, c),
  };
}

export function mergeRecipe(a, b) {
  const out = { id: a.id, born: Math.min(a.born, b.born) };
  for (const k of RECIPE_FIELDS) out[k] = mergeReg(field(a, k), field(b, k));
  return out;
}

/* Pull our clock past every timestamp in a document we just received. */
export function observeRecipe(r) {
  for (const k of RECIPE_FIELDS) { const f = r[k]; if (f && typeof f.t === 'number') observe(f.t); }
}

/* Fields whose value has a domain narrower than "whatever was passed".
 * Everything else on a recipe is free text, a list or a boolean, and the
 * register takes it as given.
 *
 * This lives next to setFields rather than inside each caller because
 * setFields is the only way a field is ever written after creation, and a
 * validator that one caller can forget is not a validator. asLevel used to
 * be applied in newRecipe alone, so a recipe created clean could be patched
 * to difficulty 'seven' a moment later.
 *
 * The read path stays defensive anyway — difficultyOf folds anything that is
 * not '1', '2' or '3' back to counted, which is what kept that bug harmless.
 * This stops junk being stored, synced to other devices and written into
 * backups; it is not what stops it being displayed. */
const COERCE = { difficulty: asLevel, course: asCourses, snoozedUntil: asSnooze };

export function setFields(r, c, patch) {
  const next = { ...r };
  for (const [k, v] of Object.entries(patch)) {
    const coerce = COERCE[k];
    next[k] = reg(coerce ? coerce(v) : v, c);
  }
  return next;
}
export const markDeleted = (r, c) => setFields(r, c, { deleted: true });
export const restore = (r, c) => setFields(r, c, { deleted: false });
export const setFavourite = (r, c, on) => setFields(r, c, { favourite: !!on });

/* What to shed when a recipe will not fit its event, and in what order.
 *
 * Pantry's fitToCap prunes tombstones, which is garbage collection: nothing
 * a person typed is lost. A recipe has no garbage. Everything in it is words
 * the cook wrote, except one thing — the picture. So the picture is the only
 * thing this will drop, and if dropping it is not enough the recipe is
 * returned over the cap for the caller to refuse. Silently deleting someone's
 * ingredients to make a size limit is never the right trade.
 *
 * `measure` is passed in because the cap applies to the published envelope,
 * whose shape belongs to the sync layer rather than here.
 */
export function fitRecipeToCap(recipe, c, measure, cap) {
  if (measure(recipe) <= cap) return { recipe, dropped: null, over: false };

  if (imageOf(recipe)) {
    const bare = setFields(recipe, c, { image: '' });
    return { recipe: bare, dropped: 'image', over: measure(bare) > cap };
  }
  return { recipe, dropped: null, over: true };
}

/* --- the cookbook (a local map of recipes; never published as one document) ---- */
export function mergeCookbook(a, b) {
  /* Every recipe in the result goes through mergeRecipe, including those
   * only one side holds, so both arguments are treated alike. */
  const out = {};
  for (const [id, ar] of Object.entries(a)) out[id] = mergeRecipe(ar, ar);
  for (const [id, br] of Object.entries(b)) {
    observeRecipe(br);
    /* mergeRecipe fills in any field a document predates — downstream relies
     * on that — so copying a one-sided recipe verbatim left the two paths
     * disagreeing, and merge stopped being commutative and idempotent the
     * moment a field was added to RECIPE_FIELDS: one pass gave a recipe
     * without `snoozedUntil`, two passes gave one with it. Since `equal` is
     * what decides whether state changed, every recipe written before a new
     * field would have looked edited on its next merge and republished
     * itself. Normalising costs one walk of the field list per recipe. */
    out[id] = out[id] ? mergeRecipe(out[id], br) : mergeRecipe(br, br);
  }
  return out;
}

/* Plain order: numbers, then A to Z, with the creation time settling two
 * identical titles so nothing swaps places between renders.
 *
 * Favourites are NOT floated here, though they used to be. The reasoning was
 * that the dozen you actually cook should not be scattered through the
 * alphabet, and that is true — but a favourite is only relevant in context.
 * A starred breakfast sitting at the top of the whole cookbook is in the way
 * when you are looking for dinner, and the top of an unfiltered list becomes
 * a mixed handful of a breakfast, a pudding and a main, which is not useful
 * as a group. So the float moved to where the context is: see
 * favouritesFirst, applied once a course is chosen. */
export function visibleRecipes(cookbook) {
  return Object.values(cookbook)
    .filter((r) => !field(r, 'deleted').v)
    .sort((x, y) =>
      field(x, 'title').v.localeCompare(field(y, 'title').v) || x.born - y.born);
}

/* Inside a course, favourites rise. Here they share a context — these are
 * all mains, and these are the mains you cook — so the order answers a
 * question the list is already asking. Stable: everything else keeps the
 * order it came in with, which is the plain one above. */
export function favouritesFirst(list) {
  const fav = (r) => (field(r, 'favourite').v ? 0 : 1);
  return list.map((r, i) => [r, i])
    .sort(([a, i], [b, j]) => fav(a) - fav(b) || i - j)
    .map(([r]) => r);
}

/* Search across the cookbook. Matches every word of the query independently, so
 * "lentil soup" finds "Spicy soup with red lentils", and looks at the things
 * you would actually search by: the title, the tags, and the ingredient
 * names. Not the method — searching "stir" should not return half the cookbook. */
/* Every ingredient read goes through here. The payload validator rejects a
 * document whose ingredients are not an array, but it cannot vouch for what
 * is inside one, and the entries are rendered straight into the list, the
 * recipe screen, cooking mode and the Pantry handoff. A single malformed
 * entry reaching ing.n would take the whole screen down, so the shape is
 * guaranteed once, here, rather than guarded at five call sites.
 *
 * Entries that are not objects are dropped: nothing this app writes produces
 * one. Missing parts of a real entry are filled in rather than dropped,
 * because an ingredient with a name and no unit is still worth showing. */
/* The picture is stored in the recipe itself, as a data URL, and is read
 * straight into an <img src>. That makes this the one field where a document
 * arriving from a relay could point the app at somewhere else: an http URL
 * would fetch from a third party and hand them an IP every time the list
 * renders, which is exactly the property the rest of the app is built to
 * avoid. Only an inline image is ever returned — no http, no blob, no
 * javascript:, no svg (which can carry script of its own). */
const IMAGE_PREFIX = /^data:image\/(?:jpeg|png|webp|gif);base64,[A-Za-z0-9+/=]+$/;

/* The regex above validates the whole string, not just the prefix, which is
 * the right thing for something going into an <img src> and a real cost to
 * repeat: a picture is tens of thousands of characters and the list asks
 * this twice a card, plus once more to decide whether any card has one.
 *
 * Keyed on the image register rather than the recipe, so renaming a recipe
 * does not throw away the answer about its picture. The register object is
 * replaced whenever the picture changes, which is exactly when the answer
 * stops being true — so the cache cannot go stale, and a WeakMap holds
 * nothing alive that the cookbook has let go of. */
const imageCache = new WeakMap();

export function imageOf(recipe) {
  const reg = recipe && recipe.image;
  const v = reg && reg.v;
  if (typeof v !== 'string' || !v) return '';
  const hit = imageCache.get(reg);
  if (hit !== undefined) return hit;
  const out = IMAGE_PREFIX.test(v) ? v : '';
  imageCache.set(reg, out);
  return out;
}

export function ingredientsOf(recipe) {
  const raw = recipe && recipe.ingredients && recipe.ingredients.v;
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const i of raw) {
    if (!i || typeof i !== 'object' || Array.isArray(i)) continue;
    out.push({
      q: typeof i.q === 'string' ? i.q : (i.q == null ? '' : String(i.q)),
      u: typeof i.u === 'string' ? i.u : (i.u == null ? '' : String(i.u)),
      n: typeof i.n === 'string' ? i.n : (i.n == null ? '' : String(i.n)),
    });
  }
  return out;
}

/* Steps are rendered as text; anything that is not a string would show up as
 * "[object Object]" in the middle of a recipe. */
export function stepsOf(recipe) {
  const raw = recipe && recipe.steps && recipe.steps.v;
  if (!Array.isArray(raw)) return [];
  return raw.filter((s) => typeof s === 'string');
}

/* A tile for a recipe with no picture.
 *
 * Deliberately not a photograph and not trying to look like one. Fetching a
 * stranger's picture of a different lentil soup, or generating one of a
 * dinner that has never existed, would both put something convincing in
 * front of a decision about what to actually cook. A coloured tile with the
 * recipe's initial tidies the grid and tells no lies.
 *
 * The hue comes from the title, so a recipe keeps its colour for good and
 * the cookbook stays recognisable at a glance. */
export function tileFor(title) {
  const s = String(title == null ? '' : title).trim();
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  const first = s.replace(/^[^\p{L}\p{N}]+/u, '')[0] || s[0] || '?';
  return { hue: s ? h % 360 : 0, initial: first.toUpperCase() };
}

/* --- backup ---------------------------------------------------------------
 *
 * Everything in this app lives encrypted on relays under one key, with a
 * cache on each device. That is three copies of the same thing, and all of
 * them die with the key. A backup is the only copy that does not, so it is
 * deliberately plain: a JSON file anyone can read, with no key in it and
 * nothing that needs this app to make sense of.
 *
 * The registers are flattened out. Restoring is making new recipes from the
 * values, not resurrecting documents — a restored doc carrying its old
 * clocks would lose to, or clobber, whatever the cookbook has now. */
export const BACKUP_KIND = 'kitchenostr/recipes-backup';

export function exportRecipes(cookbook) {
  const live = visibleRecipes(cookbook || {});
  return {
    v: 1,
    kind: BACKUP_KIND,
    at: new Date().toISOString(),
    count: live.length,
    recipes: live.map((r) => ({
      title: field(r, 'title').v || '',
      servings: field(r, 'servings').v || '',
      tags: field(r, 'tags').v || '',
      notes: field(r, 'notes').v || '',
      ingredients: ingredientsOf(r),
      steps: stepsOf(r),
      favourite: !!field(r, 'favourite').v,
      difficulty: field(r, 'difficulty').v || '',
      course: field(r, 'course').v || '',
      image: imageOf(r),
    })),
  };
}

export function isBackup(obj) {
  return !!obj && typeof obj === 'object' && obj.kind === BACKUP_KIND && Array.isArray(obj.recipes);
}

const titleKey = (s) => String(s == null ? '' : s).trim().toLowerCase().replace(/\s+/g, ' ');

/* Returns the recipes worth creating, and the ones already there.
 *
 * Matching on title is blunt, but a restore is usually into a cookbook that still
 * holds most of what is in the file — after losing one device, say — and
 * silently doubling someone's cookbook is worse than skipping a recipe they
 * renamed. */
export function recipesFromBackup(obj, existingTitles) {
  if (!isBackup(obj)) return { ok: false, reason: 'that file is not a recipe backup' };
  const have = new Set((existingTitles || []).map(titleKey));
  const fields = [];
  let skipped = 0;
  for (const r of obj.recipes) {
    if (!r || typeof r !== 'object') continue;
    const title = typeof r.title === 'string' ? r.title.trim() : '';
    const ingredients = Array.isArray(r.ingredients)
      ? r.ingredients.filter((i) => i && typeof i === 'object').map((i) => ({
          q: String(i.q == null ? '' : i.q), u: String(i.u == null ? '' : i.u),
          n: String(i.n == null ? '' : i.n),
        }))
      : [];
    const steps = Array.isArray(r.steps) ? r.steps.filter((x) => typeof x === 'string') : [];
    if (!title && !ingredients.length && !steps.length) continue;    // nothing to restore
    if (title && have.has(titleKey(title))) { skipped++; continue; }
    if (title) have.add(titleKey(title));                            // dedupe within the file too
    fields.push({
      title,
      servings: typeof r.servings === 'string' ? r.servings : '',
      tags: typeof r.tags === 'string' ? r.tags : '',
      notes: typeof r.notes === 'string' ? r.notes : '',
      ingredients,
      steps,
      favourite: !!r.favourite,
      difficulty: asLevel(r.difficulty),
      course: asCourses(r.course),
      image: typeof r.image === 'string' ? r.image : '',
    });
  }
  return { ok: true, fields, skipped };
}

/* Accents folded on both sides, so "entree" finds "entrée", "puree" finds
 * "purée" and "jalapeno" finds "jalapeño". Recipe sites are inconsistent
 * about these and nobody reaches for the accent while searching. */
export function fold(s) {
  return String(s == null ? '' : s)
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}

/* Typing a meal should find the recipes that are that meal, even when the
 * site that wrote them chose a different word. These are the words American
 * recipe sites actually use — "entrée" there means the main course, which is
 * what the tags in this cookbook say.
 *
 * Deliberately short. Every entry is a guess about what someone meant, and a
 * wrong guess puts a recipe in front of you that has no business there, which
 * is worse than the search finding nothing. "sweet" is the one that makes the
 * case: it would turn every sweet potato into a dessert. */
const MEAL_WORDS = {
  breakfast: ['brunch'],
  brunch: ['breakfast'],
  dinner: ['entree', 'supper', 'main course', 'mains'],
  supper: ['dinner', 'entree', 'main course', 'mains'],
  dessert: ['pudding', 'afters'],
  pudding: ['dessert'],
  starter: ['appetizer', 'appetiser'],
  appetizer: ['starter', 'appetiser'],
  appetiser: ['starter', 'appetizer'],
};

/* A synonym matches on a word boundary where the typed word matches anywhere.
 * Partial typing has to keep working — "choc" should still find chocolate —
 * but a synonym the user did not type has to earn its match, or "pudding"
 * starts dragging in black pudding. */
const wholeWord = (hay, w) =>
  new RegExp(`(^|[^a-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}($|[^a-z0-9])`).test(hay);

export function filterRecipes(list, query) {
  const words = fold(query).split(/\s+/).filter(Boolean);
  if (!words.length) return list;
  return list.filter((r) => {
    const hay = fold([
      field(r, 'title').v,
      field(r, 'tags').v,
      (field(r, 'ingredients').v || []).map((i) => (i && i.n) || '').join(' '),
    ].join(' '));
    return words.every((w) =>
      hay.includes(w) || (MEAL_WORDS[w] || []).some((syn) => wholeWord(hay, syn)));
  });
}

/* --- courses, for the chips above the list -------------------------------- */
/*
 * A recipe's course, read off its tags. Recipe sites write these and the
 * importer keeps them: "entrée", "side", "dessert". Nothing writes them for a
 * recipe typed in by hand, which is the whole difficulty — see UNSORTED.
 *
 * A recipe can be in more than one. Fried rice is tagged "entrée, side" and
 * genuinely is both, so these chips filter rather than partition and nobody
 * has to invent a tie-break that would be wrong half the time.
 *
 * Matched on whole words against the tags, so "sauce" never answers to
 * "starter" and "side" is not found inside "inside".
 */
export const COURSES = [
  { key: 'breakfast', label: 'Breakfast', words: ['breakfast', 'brunch'] },
  { key: 'starter', label: 'Starter', words: ['starter', 'appetizer', 'appetiser', 'small plate'] },
  { key: 'dinner', label: 'Mains', words: ['dinner', 'entree', 'entrée', 'supper', 'main', 'mains', 'main course', 'main dish'] },
  { key: 'side', label: 'Sides', words: ['side', 'side dish', 'salad'] },
  /* "Desserts" rather than "Puddings". Both are good British English and
   * pudding is the warmer, more spoken one, but it is overloaded: Yorkshire
   * pudding and black pudding are already handled by an exclusion list, and
   * the word leans hot and spoonable where this chip has to cover cake,
   * brownies and biscuits. Dessert is also the word the recipe sites write,
   * so the chip and the tag it came from agree. The key stays 'dessert', so
   * nothing stored on a device has to change. */
  { key: 'dessert', label: 'Desserts', words: ['dessert', 'pudding', 'afters', 'sweet', 'baking'] },
  { key: 'snack', label: 'Snacks', words: ['snack', 'snacks'] },
];

/* The bucket that makes this honest. Without it a recipe with no course tag
 * — every recipe typed rather than imported — is reachable from no chip at
 * all, and filtering would quietly hide it. Named so it reads as something
 * to fix rather than a category. */
export const UNSORTED = 'unsorted';

/* The stored field, when someone has said which courses a recipe belongs to
 * rather than leaving it to be guessed. A comma-joined list of COURSES keys,
 * because a recipe can be two things — soup is a starter and a dinner.
 *
 * Anything unrecognised is dropped rather than kept, so a hand-edited backup
 * or an older build cannot invent a seventh course that no chip can show.
 * Order is canonical so two devices that pick the same pair agree on the
 * string and the registers compare equal. */
export function asCourses(v) {
  const given = Array.isArray(v) ? v : String(v == null ? '' : v).split(',');
  const want = new Set(given.map((x) => String(x).trim().toLowerCase()).filter(Boolean));
  return COURSES.filter((c) => want.has(c.key)).map((c) => c.key).join(',');
}

export const courseLabel = (key) =>
  (COURSES.find((c) => c.key === key) || {}).label || '';

/* What a title gives away when there are no tags. Only used as a fallback,
 * because a tag is a statement and a title is an inference.
 *
 * Kept to words a person would not hesitate over. "Cake" is not here: crab
 * cakes and fish cakes are dinner. "Pie" is not here either, which is the
 * whole point — a shepherd's pie is the most savoury thing in the book.
 * "Tart" and "roll" are out for the same reason.
 *
 * Biscuits are both a pudding and a snack, and they are allowed to be. */
const TITLE_HINTS = [
  ['dessert', ['cookie', 'cookies', 'biscuit', 'biscuits', 'brownie', 'brownies',
    'cupcake', 'cupcakes', 'cheesecake', 'shortbread', 'flapjack', 'flapjacks',
    'fudge', 'truffles', 'ice cream', 'sorbet', 'custard', 'trifle', 'crumble',
    'meringue', 'macaron', 'macarons', 'doughnut', 'doughnuts', 'donut', 'donuts',
    'eclair', 'eclairs', 'tiramisu', 'panna cotta', 'cinnamon rolls', 'gingerbread']],
  ['snack', ['cookie', 'cookies', 'biscuit', 'biscuits', 'flapjack', 'flapjacks',
    'popcorn', 'granola bar', 'granola bars', 'energy balls', 'trail mix',
    'hummus', 'houmous', 'guacamole', 'dip']],
  ['breakfast', ['pancake', 'pancakes', 'waffle', 'waffles', 'porridge', 'oatmeal',
    'granola', 'overnight oats', 'smoothie', 'omelette', 'omelet', 'french toast',
    'shakshuka', 'muesli']],
  ['dinner', ['curry', 'stew', 'casserole', 'risotto', 'lasagne', 'lasagna', 'chilli',
    'chili', 'stir-fry', 'stir fry', 'burger', 'burgers', 'tagine', 'bolognese',
    'ragu', 'paella', 'biryani', 'enchiladas', 'tacos', 'pizza', 'shepherd\u2019s pie',
    "shepherd's pie", 'cottage pie', 'pie and mash',
    /* Soup is a starter in a restaurant and dinner in a kitchen. It is in
     * both lists for the same reason fried rice sits under two chips. */
    'soup']],
  ['side', ['salad', 'slaw', 'coleslaw', 'mash', 'roast potatoes', 'naan', 'flatbread',
    'focaccia', 'garlic bread', 'rice', 'couscous']],
  ['starter', ['soup', 'bruschetta', 'antipasti']],
];

/* "Black pudding" is breakfast, not afters. The search code already had to
 * learn this one; the hint list would make the same mistake for free. */
const NOT_DESSERT = ['black pudding', 'blood pudding', 'yorkshire pudding'];

/* Every chip counts what it would show, so a row of seven asks this of
 * every recipe seven times — on every keystroke in the search field, since
 * the counts follow the search. Measured at 200 recipes that is about 15 ms
 * of regex per character typed, and essentially none with this.
 *
 * Keyed on the recipe, which is replaced by setFields whenever any of the
 * three things this reads — the chosen course, the tags, the title —
 * changes. So the entry dies with the version of the recipe it describes. */
const courseCache = new WeakMap();

export function coursesOf(recipe) {
  if (recipe && typeof recipe === 'object') {
    const hit = courseCache.get(recipe);
    if (hit) return hit;
    const out = computeCourses(recipe);
    courseCache.set(recipe, out);
    return out;
  }
  return computeCourses(recipe);
}

function computeCourses(recipe) {
  /* Chosen in the editor beats everything. The tags and the title are both
   * guesses at what a person would have told us outright, so once they have,
   * neither gets a vote. */
  const chosen = asCourses(field(recipe, 'course').v);
  if (chosen) return chosen.split(',');

  const tags = fold(field(recipe, 'tags').v || '');
  const tagged = COURSES.filter((c) => c.words.some((w) => wholeWord(tags, fold(w))));
  if (tagged.length) return tagged.map((c) => c.key);

  /* No tags to go on, so read the name. This is what keeps a hand-typed
   * "Christmas Cookies" out of Unsorted, where only its tags were looked at
   * and it had none. */
  const title = fold(field(recipe, 'title').v || '');
  const safe = NOT_DESSERT.some((w) => title.includes(fold(w)));
  const keys = TITLE_HINTS
    .filter(([key, words]) => !(safe && key === 'dessert')
      && words.some((w) => wholeWord(title, fold(w))))
    .map(([key]) => key);

  const order = COURSES.map((c) => c.key);
  const hit = [...new Set(keys)].sort((a, b) => order.indexOf(a) - order.indexOf(b));
  return hit.length ? hit : [UNSORTED];
}

/* Only the chips a cookbook can actually fill. An empty Breakfast chip on a
 * cookbook of puddings is a dead control, and Unsorted appears only while
 * something is in it, so it disappears as the tags get filled in. */
export function coursesPresent(list) {
  const seen = new Set(list.flatMap(coursesOf));
  const out = COURSES.filter((c) => seen.has(c.key)).map((c) => ({ key: c.key, label: c.label }));
  if (seen.has(UNSORTED)) out.push({ key: UNSORTED, label: 'Unsorted' });
  return out;
}

export function filterByCourse(list, course) {
  if (!course) return list;
  return list.filter((r) => coursesOf(r).includes(course));
}

/* --- structural equality -------------------------------------------------- */
/* Key order independent, so a document that survived a JSON round trip on
 * another device compares equal to ours. Used to decide two things: whether a
 * merge changed anything (do we re-render?) and whether the sender was behind
 * (do we republish to heal them?). */
export function canonical(x) {
  if (x === null || typeof x !== 'object') return JSON.stringify(x);
  if (Array.isArray(x)) return `[${x.map(canonical).join(',')}]`;
  return `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${canonical(x[k])}`).join(',')}}`;
}
export const equal = (a, b) => canonical(a) === canonical(b);

/* --- validation ----------------------------------------------------------- */
/* Runs on every decrypted payload before it is merged. The key is shared with
 * Pantry, so the subscription also returns Pantry's own shopping-list event;
 * it decrypts fine and must be rejected here rather than merged as a recipe. */
export function isRecipePayload(p) {
  if (!p || p.v !== 1 || p.k !== 'recipe' || !p.r || typeof p.r !== 'object') return false;
  const r = p.r;
  if (typeof r.id !== 'string' || !r.id || typeof r.born !== 'number') return false;
  for (const k of RECIPE_FIELDS) {
    const f = r[k];
    if (f === undefined) continue;                   // tolerate fields added later
    if (!f || typeof f !== 'object' || typeof f.t !== 'number') return false;
  }
  if (r.ingredients && !Array.isArray(r.ingredients.v)) return false;
  if (r.steps && !Array.isArray(r.steps.v)) return false;
  if (r.image && typeof r.image.v !== 'string') return false;
  return true;
}

/* --- servings scaling (pure, so it is testable before any UI uses it) ----- */
/* Ingredient: {q, u, n} — quantity as written, unit, name. q stays a string so
 * "1 1/2" and "a pinch" both survive a round trip; only parseable quantities
 * scale, the rest pass through untouched. */
/* Recipe sites write quantities as vulgar fractions constantly ("1½ cups"),
 * often with no space before them, so they are normalised to ASCII before
 * anything else looks at the string. */
const VULGAR = {
  '\u00bd': '1/2', '\u2153': '1/3', '\u2154': '2/3', '\u00bc': '1/4', '\u00be': '3/4',
  '\u2155': '1/5', '\u2156': '2/5', '\u2157': '3/5', '\u2158': '4/5',
  '\u2159': '1/6', '\u215a': '5/6', '\u215b': '1/8', '\u215c': '3/8',
  '\u215d': '5/8', '\u215e': '7/8',
};
export function normaliseFractions(text) {
  let out = String(text == null ? '' : text);
  for (const [ch, ascii] of Object.entries(VULGAR)) {
    // "1\u00bd" -> "1 1/2"; a bare "\u00bd" -> "1/2"
    out = out.split(ch).join(` ${ascii} `);
  }
  return out.replace(/(\d)\s+(\d+\/\d+)/g, '$1 $2').replace(/\s+/g, ' ').trim();
}

export function parseQty(q) {
  const s = normaliseFractions(q);
  if (!s) return null;
  let m = s.match(/^(\d+)\s+(\d+)\/(\d+)$/);                      // 1 1/2
  if (m) return Number(m[1]) + Number(m[2]) / Number(m[3]);
  m = s.match(/^(\d+)\/(\d+)$/);                                  // 3/4
  if (m) return Number(m[1]) / Number(m[2]);
  m = s.match(/^(\d+(?:\.\d+)?)$/);                               // 2 or 2.5
  if (m) return Number(m[1]);
  return null;
}
export function formatQty(n) {
  if (!isFinite(n)) return '';
  const r = Math.round(n * 100) / 100;
  if (Number.isInteger(r)) return String(r);
  const whole = Math.floor(r); const frac = r - whole;
  for (const [num, den] of [[1, 4], [1, 3], [1, 2], [2, 3], [3, 4]]) {
    if (Math.abs(frac - num / den) < 0.02) return whole ? `${whole} ${num}/${den}` : `${num}/${den}`;
  }
  return String(r);
}
const RANGE = /^(\d+(?:\.\d+)?(?:\s+\d+\/\d+)?|\d+\/\d+)\s*(?:-|\u2013|\u2014|to)\s*(\d+(?:\.\d+)?(?:\s+\d+\/\d+)?|\d+\/\d+)$/;
export function scaleQty(q, factor) {
  const s = normaliseFractions(q);
  const r = s.match(RANGE);                 // "2-3 onions" -> scale both ends
  if (r) {
    const lo = parseQty(r[1]), hi = parseQty(r[2]);
    if (lo !== null && hi !== null) return `${formatQty(lo * factor)}-${formatQty(hi * factor)}`;
  }
  const n = parseQty(s);
  return n === null ? q : formatQty(n * factor);
}

/* --- servings -------------------------------------------------------------
 * Scaling is easier to think about as "cooking for six" than as "x1.5", so
 * the UI asks for a number of people and works the factor out from the
 * recipe's own yield. That only works when the recipe states one, hence the
 * null.
 */
export function parseServings(text) {
  const s = normaliseFractions(text);
  if (!s) return null;
  const m = s.match(/\d+(?:\.\d+)?/);        // "4", "Serves 4", "4-6" -> 4
  if (!m) return null;
  const n = Number(m[0]);
  return isFinite(n) && n > 0 ? n : null;
}

/* Clamped so a mis-tap cannot ask for a hundred portions. */
export function servingsFactor(base, chosen) {
  const b = Number(base), c = Number(chosen);
  if (!isFinite(b) || !isFinite(c) || b <= 0 || c <= 0) return 1;
  return c / b;
}

/* --- ingredient lines ----------------------------------------------------- */
/* Typing is the only input method on a kitchen tablet worth supporting, so
 * ingredients are entered one per line and split into {q, u, n} here. The
 * split only has to be good enough to scale the quantity: anything it cannot
 * read stays whole in n, where it still shows correctly and simply does not
 * scale. */
const UNITS = [
  'g', 'kg', 'mg', 'ml', 'l', 'litre', 'litres', 'cl',
  'tsp', 'tsps', 'teaspoon', 'teaspoons', 'tbsp', 'tbsps', 'tablespoon', 'tablespoons',
  'cup', 'cups', 'oz', 'ounce', 'ounces', 'lb', 'lbs', 'pound', 'pounds',
  'pint', 'pints', 'fl', 'floz', 'quart', 'quarts', 'gallon', 'gallons',
  'clove', 'cloves', 'tin', 'tins', 'can', 'cans', 'pack', 'packs', 'packet', 'packets',
  'handful', 'handfuls', 'pinch', 'pinches', 'slice', 'slices', 'sprig', 'sprigs',
  'bunch', 'bunches', 'stick', 'sticks', 'sheet', 'sheets', 'jar', 'jars',
  // Length, for the way ginger and chilli are written on a UK recipe:
  // "2cm ginger" used to leave "cm ginger" as the shopping-list name.
  'cm', 'mm', 'inch', 'inches',
];
/* Amounts written as words rather than numbers. Without these, a line with no
 * digit in it has no amount to strip, so the whole line became the item name
 * and the shopping list read "Healthy pinch each of salt and pepper". */
const WORD_AMOUNTS = [
  'pinch', 'pinches', 'handful', 'handfuls', 'splash', 'splashes', 'dash', 'dashes',
  'drizzle', 'drizzles', 'knob', 'knobs', 'squeeze', 'squeezes', 'glug', 'glugs',
  'sprinkle', 'sprinkles', 'grating', 'gratings', 'drop', 'drops',
];
/* Only ever read as part of an amount phrase, never on their own, so an
 * ingredient that happens to start "large " keeps it. */
const AMOUNT_ADJECTIVES = 'good|healthy|generous|decent|large|small|big|little|heaped|heaping|scant';
const UNIT_SET = new Set(UNITS);

export function parseIngredientLine(line) {
  const s = normaliseFractions(line);
  if (!s) return null;
  /* leading quantity: "1 1/2", "3/4", "2.5", "2", or a range "2-3" / "1 - 1 1/4".
   * Order matters twice over. The range goes first, or "1 - 1 1/4 cups" stops
   * at "1-1" and leaves "1/4 cups" stranded in the name. Mixed number and bare
   * fraction come before the plain integer, or "1 1/2 tsp salt" parses as 1.
   * "to" needs spaces around it so that "2 tortillas" is not read as a range. */
  const NUM = String.raw`\d+(?:\s+\d+\/\d+|\/\d+|\.\d+)?`;
  const SEP = String.raw`(?:\s*[-–—]\s*|\s+to\s+)`;
  const m = s.match(new RegExp(
    `^(${NUM}${SEP}${NUM}|\\d+\\s+\\d+/\\d+|\\d+/\\d+|\\d+(?:\\.\\d+)?)\\s*(.*)$`));
  /* No digit on the line at all. It may still carry an amount in words —
   * "Pinch of saffron", "Handful of coriander" — and without this the whole
   * line, amount and all, became the shopping-list item. */
  if (!m) {
    /* Nothing at the front. A recipe typed by hand often reads the other way
     * round — "Olive oil 2 tbsp", "Onion, finely diced 1" — and with the
     * amount left inside the name there is nothing for the servings control
     * to scale, so "Cooking for 8" silently changes nothing.
     *
     * Only taken when the line ends with the amount, so a quantity buried in
     * the middle is still left alone, and only when something is in front of
     * it, so a bare "2" is not an ingredient called nothing. */
    const t = s.match(new RegExp(
      `^(.*\\S)\\s+~?(${NUM}${SEP}${NUM}|\\d+\\s+\\d+/\\d+|\\d+/\\d+|\\d+(?:\\.\\d+)?)\\s*([A-Za-z]+)?\\.?$`));
    if (t) {
      const unit = (t[3] || '').toLowerCase();
      const known = unit && UNIT_SET.has(unit);
      /* A trailing word that is not a unit means the number was part of the
       * name — "Plain flour type 00 strong" — so leave the line alone. And
       * a leading zero is a grade rather than an amount: flour is 00, never
       * a quantity of 00. */
      if ((!unit || known) && !/^0\\d/.test(t[2])) {
        const q = t[2].replace(new RegExp(SEP), '-').replace(/\\s+/g, ' ');
        return { q, u: known ? unit : '', n: cleanName(t[1]) };
      }
    }
    const worded = stripAmountPhrase(s);
    return worded ? { q: '', u: worded.u, n: cleanName(worded.n) } : { q: '', u: '', n: s };
  }
  const q = m[1].replace(new RegExp(SEP), '-').replace(/\s+/g, ' ');
  let rest = m[2];
  // "1 x 400g tin chopped tomatoes" — the x is a multiplication sign, not the
  // start of the name, and it is how tins and packets are written on a UK
  // recipe. The 400g stays in the name, where it belongs.
  rest = rest.replace(/^[x\u00d7]\s+(?=\S)/i, '');
  // a unit glued to the number ("200g") lands in rest already
  const um = rest.match(/^([A-Za-z]+)\.?\s*(.*)$/);
  if (um && UNIT_SET.has(um[1].toLowerCase())) {
    let unit = um[1].toLowerCase(); let tail = um[2];
    if (unit === 'fl') { const oz = tail.match(/^oz\.?\s*(.*)$/i); if (oz) { unit = 'fl oz'; tail = oz[1]; } }
    return { q, u: unit, n: cleanName(tail) };
  }
  /* A number followed by a worded amount: "2 good pinches of salt". The unit
   * lookup above only sees the first word, which here is the adjective. */
  const worded = stripAmountPhrase(rest);
  if (worded) return { q, u: worded.u, n: cleanName(worded.n) };
  return { q, u: '', n: cleanName(rest) };
}

/* "5-7oz / 150 - 200 g vegan bacon" gives both measures of one amount. The
 * first is parsed; the second was left at the front of the name, so the line
 * read "/ 150 - 200 g vegan bacon" and that is the text that went onto the
 * shopping list.
 *
 * The second measure is dropped rather than kept. Keeping it would mean
 * carrying a number that does not move when the servings do: scale a recipe
 * to 6 and the line would read "10 oz / 150 - 200 g", which is worse than not
 * showing the gram figure at all — it is wrong rather than missing, and the
 * whole point of the servings control is that the numbers on screen are the
 * numbers to use.
 *
 * Only a recognised unit is taken, so "/ 2 large onions" keeps its "large". */
/* Takes a leading amount written in words off the front of an ingredient, and
 * reports the unit it found so the amount is not simply lost: "pinch of salt"
 * becomes salt, measured in pinches.
 *
 * Deliberately narrow. It fires only when the line opens with a word this
 * file already knows to be a unit or a word amount, so "cream of tartar" and
 * "cream of coconut" are untouched — "cream" is neither. "of" is optional,
 * because "Pinch saffron" is written both ways, but something must follow it.
 *
 * Returns null when there is no amount phrase, so callers can tell "found
 * nothing" from "found an amount with no unit".
 */
const AMOUNT_WORD_SET = new Set([...UNITS, ...WORD_AMOUNTS]);
export function stripAmountPhrase(text) {
  const s = String(text == null ? '' : text).trim();
  const m = s.match(new RegExp(
    `^(?:an?\\s+)?(?:(?:${AMOUNT_ADJECTIVES})\\s+)?([A-Za-z]+)\\.?\\s+(?:each\\s+)?(?:of\\s+)?(?=\\S)`, 'i'));
  if (!m) return null;
  const word = m[1].toLowerCase();
  if (!AMOUNT_WORD_SET.has(word)) return null;
  const rest = s.slice(m[0].length).trim();
  if (!rest) return null;                       // the amount was all there was
  return { u: word, n: rest };
}

export function cleanName(text) {
  // "1/4 tsp each salt and pepper" — "each" belongs to the amount, not the
  // name, and left in place the shopping list reads "Each salt and pepper".
  // It has to run after the unit comes off, or it never sees it.
  return dropAltMeasure(String(text == null ? '' : text).trim())
    .replace(/^each\s+(?=\S)/i, '');
}

export function dropAltMeasure(text) {
  const s = String(text == null ? '' : text).trim();
  const m = s.match(/^[/⁄|]\s*\d[\d\s./–—-]*([A-Za-z]+)?\.?\s+(?=\S)/);
  if (!m) return s;
  if (m[1] && !UNIT_SET.has(m[1].toLowerCase())) return s;
  return s.slice(m[0].length).trim();
}

/* "200g" rather than "200 g" for the mass and volume abbreviations, which is
 * how Pantry's own vocabulary and every shopping list is written. */
const TIGHT_UNITS = new Set(['g', 'kg', 'mg', 'ml', 'l', 'cl', 'oz', 'lb', 'cm', 'mm']);
export function quantityLabel(ing, factor = 1) {
  const q = factor === 1 ? ing.q : scaleQty(ing.q, factor);
  if (!ing.u) return q || '';
  if (!q) return ing.u;
  return TIGHT_UNITS.has(ing.u) ? `${q}${ing.u}` : `${q} ${ing.u}`;
}

export function formatIngredient(ing, factor = 1) {
  const q = factor === 1 ? ing.q : scaleQty(ing.q, factor);
  return [q, ing.u, ing.n].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

/* ---- what's for dinner --------------------------------------------------- */

/* Three recipes, at random, from the mains you already own.
 *
 * No ranking, no history, no learning. With a self-curated cookbook of a few
 * dozen, uniform sampling IS the variety engine: it surfaces the ones you own
 * and have forgotten without claiming to know anything it does not. The one
 * signal worth having — what you actually cooked — cannot be collected
 * honestly, because nobody opens cook mode for a meal they know by heart.
 * See "Research — should Recipes suggest dinner" in the project. */

export const SNOOZE_DAYS = 21;
export const snoozeUntil = (from = Date.now()) => from + SNOOZE_DAYS * 86400000;

/* An absolute instant, never a duration: the clocks here disagree — a cheap
 * tablet drifts and the two apps keep separate monotonic clocks, which has
 * already caused one real merge bug. "Expires on the 20th" reads the same
 * everywhere; "three weeks" does not. */
export function asSnooze(v) {
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}
export const snoozedUntilOf = (recipe) => asSnooze(field(recipe, 'snoozedUntil').v);
export const isSnoozed = (recipe, now = Date.now()) => snoozedUntilOf(recipe) > now;

/* Nothing expires a snooze. The filter is a comparison at read time, so the
 * recipe comes back by itself and the stale number is harmless until it is
 * overwritten. No sweep, no tombstone, no migration. */
/* Every main, snoozed or not. The suggester hides itself below a handful of
 * recipes, and that count has to be of what the cookbook HOLDS: counting the
 * pool after snoozes meant snoozing a couple of things could take the button
 * off the screen, which is a feature disappearing as a punishment for using
 * it. */
export function mains(recipes) {
  const list = Array.isArray(recipes) ? recipes : visibleRecipes(recipes || {});
  return list.filter((r) => r && !field(r, 'deleted').v && coursesOf(r).includes('dinner'));
}

export function dinnerPool(recipes, now = Date.now()) {
  return mains(recipes).filter((r) => !isSnoozed(r, now));
}

/* Fewer than `n` rather than padding from outside the pool: a shuffle that
 * reaches past the mains to fill a third slot has broken the promise the
 * button makes, and three bad suggestions are worse than two good ones. */
export function pickThree(pool, rng = Math.random, n = 3) {
  const left = Array.isArray(pool) ? pool.slice() : [];
  const out = [];
  while (out.length < n && left.length) {
    const i = Math.min(left.length - 1, Math.max(0, Math.floor(rng() * left.length)));
    out.push(left.splice(i, 1)[0]);
  }
  return out;
}

/* ---- staples: the things always in the house ----------------------------- */

/* Derived, not asked for.
 *
 * A screen that asks what you keep in is a questionnaire, and setup cost is
 * the most reliably cited reason these features get abandoned. The cookbook
 * already knows: count ingredient names across every recipe and the common
 * ones are the staples, mostly right before anybody touches it.
 *
 * `normalise` is passed in rather than imported because the right normaliser
 * is Pantry's tidyName — the same one the shopping-list matching uses, so the
 * names agree with the list by construction — and pantry.js imports this
 * file, so importing it back would be a cycle.
 */
export function suggestedStaples(recipes, normalise = (x) => x, limit = 14) {
  const list = Array.isArray(recipes) ? recipes : visibleRecipes(recipes || {});
  const seen = new Map();
  for (const r of list) {
    if (!r || field(r, 'deleted').v) continue;
    /* Once per recipe, not once per line: a recipe calling for oil twice is
     * still one recipe that wants oil, and counting lines would push
     * whatever a single long recipe repeats to the top. */
    const here = new Set();
    for (const ing of ingredientsOf(r)) {
      const n = String(normalise(ing && ing.n) || '').trim().toLowerCase();
      if (n.length < 2) continue;
      here.add(n);
    }
    for (const n of here) seen.set(n, (seen.get(n) || 0) + 1);
  }
  return [...seen.entries()]
    .filter(([, n]) => n >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit)
    .map(([name, count]) => ({ name, count }));
}

/* Stored as one newline-separated string, because the settings event holds
 * strings. No JSON to mis-parse, and it stays readable in diagnostics. */
export const parseStaples = (s) => String(s == null ? '' : s)
  .split('\n').map((x) => x.trim().toLowerCase()).filter(Boolean);
export const joinStaples = (list) => [...new Set((list || [])
  .map((x) => String(x || '').trim().toLowerCase()).filter(Boolean))].join('\n');

/* What a recipe still needs: not a staple, not already on the list.
 *
 * Deliberately phrased as "missing", never as "you can make this". The
 * shopping list records what was bought, not what is in the cupboard, and a
 * staple being a staple is not proof there is any left. Naming what to buy
 * is useful and can only be a little wrong; claiming a recipe is cookable
 * tonight is a confident wrong answer about dinner. */
export function missingFor(recipe, staples, onList, normalise = (x) => x) {
  const keep = new Set(staples || []);
  const have = new Set(onList || []);
  const out = [];
  for (const ing of ingredientsOf(recipe)) {
    const raw = String((ing && ing.n) || '').trim();
    if (!raw) continue;
    const n = String(normalise(raw) || raw).trim().toLowerCase();
    if (!n || keep.has(n) || have.has(n) || out.some((x) => x.key === n)) continue;
    out.push({ key: n, name: raw });
  }
  return out;
}

/* ---- a recipe as plain text, for sending to someone ---------------------- */

/* Sent to a person, not to a device: plain text that reads the same in a
 * message, an email or a note, with no markdown and no app required at the
 * other end.
 *
 * **It must never carry the share link.** That link holds the cookbook's
 * secret key, and this is for sending one recipe to someone outside the
 * household — a friend who should get the stew, not the stew, the shopping
 * list and the ability to rewrite both. Text only, and a test pins it.
 *
 * Quantities take the same `factor` the screen is showing, so a recipe scaled
 * to "cooking for 8" sends the list for 8 rather than silently reverting to
 * what the recipe was written for. Ingredients come through quantityLabel so
 * the sent line reads exactly like the line on screen.
 *
 * `steps` takes either plain strings or the { text, label } shape groupSteps
 * produces; section labels become their own heading line and the numbering
 * runs straight through them, as it does on the recipe page. */
export function recipeShareText(recipe = {}, opts = {}) {
  const parts = opts.parts || 'both';
  const factor = typeof opts.scale === 'number' && opts.scale > 0 ? opts.scale : 1;
  const wantIngredients = parts === 'both' || parts === 'ingredients';
  const wantMethod = parts === 'both' || parts === 'method';

  const title = String(recipe.title == null ? '' : recipe.title).trim();
  const ings = Array.isArray(recipe.ingredients) ? recipe.ingredients : [];
  const steps = Array.isArray(recipe.steps) ? recipe.steps : [];
  const out = [];

  if (title) out.push(title);

  /* Scaling is the whole reason this line matters: without it a halved or
   * doubled list arrives with no sign that it is not the original. */
  const servings = Number(recipe.servings);
  if (wantIngredients && Number.isFinite(servings) && servings > 0) {
    const n = formatQty(servings * factor);
    if (n) out.push(`Serves ${n}`);
  }

  if (wantIngredients && ings.length) {
    out.push('', 'Ingredients');
    for (const ing of ings) {
      if (!ing || typeof ing !== 'object') continue;
      const name = String(ing.n == null ? '' : ing.n).trim();
      if (!name) continue;
      const q = quantityLabel(ing, factor);
      out.push(`- ${q ? `${q} ${name}` : name}`);
    }
  }

  if (wantMethod && steps.length) {
    out.push('', 'Method');
    let n = 0;
    let shown = '';
    for (const raw of steps) {
      const step = typeof raw === 'string' ? { text: raw, label: '' } : (raw || {});
      const text = String(step.text == null ? '' : step.text).trim();
      if (!text) continue;
      const label = String(step.label == null ? '' : step.label).trim();
      if (label && label !== shown) { out.push('', label); shown = label; }
      out.push(`${++n}. ${text}`);
    }
  }

  const notes = String(recipe.notes == null ? '' : recipe.notes).trim();
  if (parts === 'both' && notes) out.push('', 'Notes', notes);

  return out.join('\n').trim();
}

/* ---- how hard a recipe looks -------------------------------------------- */

/* Cookbooks print a difficulty and recipe sites almost never do, so for the
 * 24 recipes already here there is nothing to read — it has to be derived.
 *
 * Derived by default, and the derivation follows the recipe: an estimate
 * written in at import would be wrong once and then wrong forever, surviving
 * every edit that should have changed it.
 *
 * But counting is not judging, and the cook knows which it is. So there is
 * one stored field, written only when somebody picks a level in the editor,
 * and cleared back to derived by picking Auto. The staleness argument above
 * still applies to it — an override does survive later edits — and that is
 * the point: it is the cook overruling the count, not a second guess at it.
 *
 * Three levels, because the honest resolution of counting ingredients is not
 * ten. A number out of ten implies the app knows something it does not.
 */

/* The only shape the stored field may take: '', '1', '2' or '3'. Anything
 * else — a number, a stray label, whatever a hand-edited backup carries —
 * folds to '' and the recipe goes back to being counted. */
export function asLevel(v) {
  /* Exact match, not parseInt: parseInt('2.5') is 2 and parseInt('03') is 3,
   * and silently rounding somebody's hand-edited backup into a level it does
   * not say is worse than ignoring it and counting instead. */
  if (typeof v === 'number') return v === 1 || v === 2 || v === 3 ? String(v) : '';
  const t = String(v == null ? '' : v).trim();
  return t === '1' || t === '2' || t === '3' ? t : '';
}

export const LEVEL_LABELS = ['Easy', 'Medium', 'Hard'];
/* RISKY is the whole scale, near enough. These are techniques that punish a
 * mistake rather than just take time: get them wrong and you start again.
 *
 * What is NOT here matters more than what is. knead, prove, fold, rest,
 * chill, reduce, simmer, whisk all used to be in this list and all of them
 * are everyday. Naan kneads and proves; it is still the easiest bread there
 * is. Firing on those put a 7-ingredient tray of Christmas biscuits at the
 * same level as choux pastry. */
const RISKY = [
  ['caramel', /caramel|hard crack|soft ball stage|melt(?:ed|ing)?\s+(?:the\s+)?(?:\w+\s+)?sugar/i],
  ['choux', /choux/i],
  ['temper', /temper(?:ed|ing)?\s+(?:the\s+)?(?:chocolate|couverture)|temper the/i],
  ['laminate', /laminat|rough puff|turn the dough and fold/i],
  ['deep fry', /deep[- ]?fry|deep[- ]?fat|\b350\s*\u00b0?F\s+oil/i],
  ['emulsify', /emulsif|curdl|split(?:ting)? the sauce/i],
  ['stiff peaks', /stiff peaks|whisk to (?:stiff|soft)|meringue/i],
  ['thermometer', /candy thermometer|sugar thermometer/i],
  ['water bath', /water bath|bain[- ]marie/i],
  ['blind bake', /blind bake/i],
  ['other', /confit|sous vide|flamb|clarif(?:y|ied|ying)\s+(?:the\s+)?butter/i],
];

/* Length is not difficulty, so it only speaks at the extremes — and these
 * thresholds sit well above a normal recipe, not on top of it. The median
 * recipe in a real cookbook is about 12 ingredients and 10 steps; anything
 * that scored at those numbers would mark everything and mean nothing. */
const LOTS_OF_INGREDIENTS = 18;
const LOTS_OF_STEPS = 16;
const LOTS_OF_WORDS = 700;

export function difficultyOf(recipe) {
  /* Set by hand wins outright, and says so, so the card can mark it and the
   * editor can show which one is selected. */
  const chosen = asLevel(field(recipe, 'difficulty').v);
  if (chosen) {
    const level = Number(chosen);
    return { level, label: LEVEL_LABELS[level - 1], fiddly: false, set: true };
  }

  const ings = ingredientsOf(recipe).length;
  const steps = stepsOf(recipe);
  // steps are plain strings, not objects — stepsOf filters to strings
  const words = steps.reduce((n, s) => n + s.split(/\s+/).length, 0);
  const text = steps.join('\n');

  /* Technique leads. One unforgiving step makes a recipe Medium on its own,
   * two make it Hard, and no amount of length alone ever reaches Hard —
   * a long recipe is a long evening, not a hard one. */
  const risks = RISKY.filter(([, re]) => re.test(text)).map(([name]) => name);
  let score = Math.min(risks.length, 2) * 2;

  const long = (ings >= LOTS_OF_INGREDIENTS ? 1 : 0)
    + (steps.length >= LOTS_OF_STEPS ? 1 : 0)
    + (words >= LOTS_OF_WORDS ? 1 : 0);
  score += Math.min(long, 2);

  const level = score >= 4 ? 3 : score >= 2 ? 2 : 1;
  const fiddly = risks.length > 0;
  return { level, label: LEVEL_LABELS[level - 1], fiddly, set: false };
}
