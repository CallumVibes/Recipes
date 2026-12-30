/* Compatibility tests for writing to the Pantry shopping list.
 *   node pantry.test.js
 *
 * These matter more than the rest of the suite: this is the only code that
 * writes to data another app owns and Callum uses daily. Everything here is
 * checked against test/pantry-crdt.js — an independent extraction of Pantry's
 * own CRDT — rather than against my reading of it.
 */
import * as ours from './pantry.js';
import * as pantry from './test/pantry-crdt.js';
import * as crdt from './crdt.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) pass++; else { fail++; console.log(`  FAIL  ${name}${extra ? `\n        ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);
const eq = (a, b) => pantry.canonical(a) === pantry.canonical(b);
const names = (state) => pantry.liveItems(state).map((i) => i.name.v).sort();
const pantryLine = (line) => crdt.parseIngredientLine(line);
const quantityLabelOf = (line) => crdt.quantityLabel(crdt.parseIngredientLine(line));

/* --- has our vendored copy drifted from Pantry's? ------------------------ */
section('vendored copy matches Pantry');
{
  ok('same empty state', eq(ours.EMPTY_STATE, pantry.EMPTY_STATE));
  ok('same tombstone TTL', ours.TOMBSTONE_TTL_MS === pantry.TOMBSTONE_TTL_MS);
  ok('same tombstone cap', ours.TOMBSTONE_CAP === pantry.TOMBSTONE_CAP);

  const a = { v: 'x', t: 5, c: 'aaaa' }, b = { v: 'y', t: 5, c: 'bbbb' };
  ok('mergeReg agrees on ties', eq(ours.mergeReg(a, b), pantry.mergeReg(a, b)));

  // Build the same list through each copy and compare the result's shape.
  const mk = (mod) => {
    let s = mod.EMPTY_STATE;
    s = mod.addItem(s, 'aaaa', { name: 'Flour', qty: '1 bag' });
    s = mod.addItem(s, 'aaaa', { name: 'Oat milk' });
    return s;
  };
  const o = mk(ours), p = mk(pantry);
  const shape = (s) => Object.values(s.items).map((i) => Object.keys(i).sort().join(',')).sort();
  ok('items have identical field sets', eq(shape(o), shape(p)), JSON.stringify(shape(o)));
  ok('both produce a valid payload', ours.validForPantry(o) && ours.validForPantry(p));
}

/* --- would Pantry accept what we write? ---------------------------------- */
section('Pantry accepts our writes');
{
  // Pantry's decrypt throws unless p.v === 1 && typeof p.items === 'object'.
  const { state } = ours.addIngredientToList(ours.EMPTY_STATE, 'rcpe', { name: 'plain flour', qty: '200g' });
  ok('payload passes Pantry\'s validation rule', state.v === 1 && typeof state.items === 'object');
  ok('our own guard agrees', ours.validForPantry(state));
  ok('a malformed state is caught', !ours.validForPantry({ v: 2, items: {} }) && !ours.validForPantry(null));

  // Pantry's mergeItem reads name/qty/note/cat/checked/deleted directly: a
  // missing field would throw inside the app that reads this.
  const item = Object.values(state.items)[0];
  for (const f of ['id', 'born', 'name', 'qty', 'note', 'cat', 'checked', 'deleted', 'prio']) {
    ok(`item carries ${f}`, item[f] !== undefined);
  }
  ok('merging our item through Pantry does not throw', (() => {
    try { pantry.mergeItem(item, item); return true; } catch { return false; }
  })());
  ok('Pantry shows the item on the list', pantry.liveItems(state).length === 1);
  ok('name was tidied for the list', item.name.v === 'Plain flour', item.name.v);
  ok('quantity carried over', item.qty.v === '200g');
}

/* --- the real scenario: adding mid-cook to a list already in use --------- */
section('adding to a list that is already in use');
{
  // Pantry's own device built this list.
  let theirs = pantry.EMPTY_STATE;
  theirs = pantry.addItem(theirs, 'phon', { name: 'Bananas' });
  theirs = pantry.addItem(theirs, 'phon', { name: 'Oat milk' });
  theirs = pantry.addItem(theirs, 'phon', { name: 'Bin bags' });

  // The recipe app, mid-cook, adds flour.
  const { state: withFlour, outcome } = ours.addIngredientToList(theirs, 'rcpe', { name: 'plain flour' });
  ok('reports it added', outcome === 'added');

  // Pantry merges our event, in both directions.
  const m1 = pantry.mergeList(theirs, withFlour);
  const m2 = pantry.mergeList(withFlour, theirs);
  ok('nothing of theirs is lost', ['Bananas', 'Bin bags', 'Oat milk'].every((n) => names(m1).includes(n)), names(m1).join('|'));
  ok('our item arrives', names(m1).includes('Plain flour'));
  ok('merge is commutative', eq(m1, m2));
  ok('four items, no duplicates', pantry.liveItems(m1).length === 4);
  ok('idempotent', eq(pantry.mergeList(m1, withFlour), m1));
  ok('survives a tombstone prune', pantry.liveItems(pantry.pruneTombstones(m1)).length === 4);
  ok('name is remembered as a suggestion', pantry.recentNames(m1).includes('Plain flour'),
    pantry.recentNames(m1).join('|'));
}

/* --- not adding the same thing twice ------------------------------------- */
section('duplicates and ticked-off items');
{
  let s = pantry.EMPTY_STATE;
  s = pantry.addItem(s, 'phon', { name: 'Flour' });

  const again = ours.addIngredientToList(s, 'rcpe', { name: 'flour' });
  ok('already on the list, case-insensitively', again.outcome === 'already');
  ok('and the list is untouched', eq(again.state, s));
  ok('still one item', pantry.liveItems(again.state).length === 1);

  // Ticked off on the shopping trip, then needed again mid-cook.
  const id = Object.values(s.items)[0].id;
  const ticked = pantry.setChecked(s, 'phon', id, true);
  const back = ours.addIngredientToList(ticked, 'rcpe', { name: 'Flour' });
  ok('a ticked item is unticked, not duplicated', back.outcome === 'restored');
  ok('no second line appeared', pantry.liveItems(back.state).length === 1);
  ok('and it is unticked', pantry.liveItems(back.state)[0].checked.v === false);
  ok('the untick wins over the stale ticked copy after a merge',
    pantry.liveItems(pantry.mergeList(ticked, back.state))[0].checked.v === false);
  ok('in either merge order',
    pantry.liveItems(pantry.mergeList(back.state, ticked))[0].checked.v === false);

  // Deleted items should not block a fresh add.
  const gone = pantry.removeItem(s, 'phon', id);
  const readd = ours.addIngredientToList(gone, 'rcpe', { name: 'Flour' });
  ok('a deleted item does not count as present', readd.outcome === 'added');
  ok('and the list shows it again', names(readd.state).includes('Flour'));
}

/* --- names off a recipe -------------------------------------------------- */
section('tidying ingredient names');
{
  const t = ours.tidyName;
  ok('sentence-cased', t('plain flour') === 'Plain flour');
  ok('already capitalised is left alone', t('Oat milk') === 'Oat milk');
  ok('preparation notes dropped', t('onions, finely sliced') === 'Onions');
  ok('second comma clause also dropped', t('tomatoes, peeled, deseeded') === 'Tomatoes');
  ok('whitespace collapsed', t('  red   lentils ') === 'Red lentils');
  ok('empty stays empty', t('') === '' && t(null) === '');
  ok('a lone comma does not empty it', t(', flour') === 'Flour', JSON.stringify(t(', flour')));
  const empty = ours.addIngredientToList(pantry.EMPTY_STATE, 'rcpe', { name: '   ' });
  ok('a blank ingredient is refused', empty.outcome === 'empty');
  ok('and changes nothing', eq(empty.state, pantry.EMPTY_STATE));
}

/* --- adding a whole recipe's worth --------------------------------------- */
section('adding several ingredients at once');
{
  let s = pantry.EMPTY_STATE;
  s = pantry.addItem(s, 'phon', { name: 'Oat milk' });
  const lines = [
    { name: 'plain flour', qty: '200g' },
    { name: 'oat milk', qty: '300ml' },      // already there
    { name: 'caster sugar', qty: '2 tbsp' },
  ];
  const outcomes = [];
  for (const l of lines) { const r = ours.addIngredientToList(s, 'rcpe', l); s = r.state; outcomes.push(r.outcome); }
  ok('two added, one already present', outcomes.join(',') === 'added,already,added', outcomes.join(','));
  ok('three items on the list', pantry.liveItems(s).length === 3, names(s).join('|'));
  ok('Pantry merges the lot cleanly', eq(pantry.mergeList(s, s), s));
}

section('clock safety across two apps');
{
  // Pantry's device wrote this an hour from now by our clock — clock skew
  // between two phones is enough. Our edit must still win, which it only does
  // if we observe the incoming timestamps before writing.
  let s = pantry.EMPTY_STATE;
  s = pantry.addItem(s, 'phon', { name: 'Flour' });
  const id = Object.values(s.items)[0].id;
  s = pantry.setChecked(s, 'phon', id, true);
  const future = JSON.parse(JSON.stringify(s));
  const skew = Date.now() + 3600_000;
  for (const i of Object.values(future.items)) for (const f of ['name','qty','note','cat','checked','deleted','prio']) {
    if (i[f]) i[f].t = skew;
  }
  const back = ours.addIngredientToList(future, 'rcpe', { name: 'Flour' });
  ok('untick beats a future-dated ticked copy', back.outcome === 'restored');
  ok('and wins the merge', pantry.liveItems(pantry.mergeList(future, back.state))[0].checked.v === false);
  ok('in either order', pantry.liveItems(pantry.mergeList(back.state, future))[0].checked.v === false);

  // Same for a brand new item added against a future-dated list.
  const added = ours.addIngredientToList(future, 'rcpe', { name: 'Yeast' });
  ok('a new item added against a skewed list survives', names(pantry.mergeList(future, added.state)).includes('Yeast'));
}

section('an ingredient line becomes a shopping list line');
{
  const is = (from, to) => ok(`${JSON.stringify(from)} \u2192 ${JSON.stringify(to)}`,
    ours.tidyName(from) === to, JSON.stringify(ours.tidyName(from)));

  // Asides to the cook, which is what sent "(brown and spotty preferred)"
  // to the shop.
  is('medium ripe banana (brown and spotty preferred)', 'Medium ripe banana');
  is('maple syrup (we recommend Grade A)', 'Maple syrup');
  is('rice [or quinoa]', 'Rice');
  /* A doubled bracket used to leave an empty pair behind on the first pass,
   * and the unclosed-bracket rule then ate everything after it — "garlic"
   * became "Garlic" only by luck, and longer names lost their tail. */
  is('garlic, peeled ((left whole or slightly crushed))', 'Garlic');
  is('toasted pumpkin seeds ((pepitas)) for the top', 'Toasted pumpkin seeds for the top');
  is('chicken stock (or vegetable', 'Chicken stock');
  is('gluten-free oat flour* (we recommend grinding from rolled oats)', 'Gluten-free oat flour');

  /* The opening bracket never made it into the recipe. Both of these were on
   * a real shopping list. */
  is('Large Potatoes peeled and chopped)', 'Large Potatoes');
  is('Can Kidney Beans Drained)', 'Kidney Beans');
  is('(15 oz) Can Kidney Beans Drained)', 'Can Kidney Beans');
  is('onion, finely diced)', 'Onion');
  ok('and from a typed line, all the way through',
    ours.tidyName(pantryLine('2 large potatoes peeled and chopped)').n) === 'Large potatoes');
  is('Oat milk unsweetened)', 'Oat milk unsweetened');
  is('Dried oregano)', 'Dried oregano');
  is('tomatoes chopped', 'Tomatoes chopped');

  // Trailing preparation is an instruction, not a thing to buy.
  is('onion, finely diced', 'Onion');
  is('butter, melted', 'Butter');
  is('parsley, chopped, to serve', 'Parsley');
  is('sea salt and black pepper, to taste', 'Sea salt and black pepper');
  is('rice, cut into whatever', 'Rice');

  // But a comma is not on its own a reason to throw away the rest of the
  // line: these are all one thing, and "Olive" is not a thing you can buy.
  is('olive, avocado, or melted coconut oil', 'Olive, avocado, or melted coconut oil');
  is('coriander, stalks and leaves separated', 'Coriander, stalks and leaves separated');

  // The ordinary cases still behave.
  is('plain flour', 'Plain flour');
  is('Smoked paprika', 'Smoked paprika');
  is('  spring   onions ', 'Spring onions');
  is('', '');
  ok('null does not throw', ours.tidyName(null) === '' && ours.tidyName(undefined) === '');

  // A line that is nothing but a prep word is all we were given, so it is
  // better on the list than nothing at all.
  is('chopped', 'Chopped');
  is('(entirely parenthetical)', '');

  // Added when listStatus caught 'plain flour, sifted' failing to match the
  // flour already on the list. Trailing only, so the bought-in form survives.
  is('plain flour, sifted', 'Plain flour');
  is('almonds, toasted', 'Almonds');
  is('ground cumin', 'Ground cumin');
  is('dried oregano', 'Dried oregano');
  is('cumin, ground', 'Cumin');

  // "partially peeled" survived because the adverb list stopped at "well".
  is('yukon gold potatoes, partially peeled', 'Yukon gold potatoes');
  is('garlic, lightly crushed', 'Garlic');
}

/* --- reading the list ---------------------------------------------------- */
section('reading the shopping list');
{
  const C = 'cafe';
  let s = ours.EMPTY_STATE;
  s = ours.addItem(s, C, { name: 'Plain flour', qty: '500g' });
  s = ours.addItem(s, C, { name: 'Tinned tomatoes', qty: '2' });
  s = ours.addItem(s, C, { name: 'Coriander', qty: '' });
  const tom = ours.liveItems(s).find((i) => i.name.v === 'Tinned tomatoes');
  s = ours.setFields(s, C, tom.id, { checked: true });

  /* The whole point of routing through tidyName + findByName: the mark shown
   * beside a recipe line has to agree with what the + button then does. These
   * are recipe lines as written in a recipe, not as written on a list. */
  const st = (n) => ours.listStatus(s, n);
  ok('a plain match is listed', st('Plain flour') === 'listed');
  ok('case and spacing do not matter', st('  plain   FLOUR ') === 'listed');
  ok('a recipe line is tidied before matching', st('plain flour, sifted') === 'listed');
  ok('so is a parenthetical aside', st('plain flour (or strong white)') === 'listed');
  ok('something absent is none', st('Saffron') === 'none');
  ok('a bought item is ticked, not absent', st('tinned tomatoes, drained') === 'ticked');
  ok('an empty line does not match everything', st('') === 'none');
  ok('null does not throw', st(null) === 'none');
  ok('neither does an empty list', ours.listStatus(undefined, 'Flour') === 'none');

  /* Agreement with the write path, stated as a test rather than a comment:
   * every status must predict addIngredientToList's own outcome. */
  const predicts = { none: 'added', listed: 'already', ticked: 'restored' };
  let agreed = true;
  for (const n of ['Plain flour', 'plain flour, sifted', 'Saffron', 'tinned tomatoes, drained']) {
    if (ours.addIngredientToList(s, C, { name: n }).outcome !== predicts[ours.listStatus(s, n)]) agreed = false;
  }
  ok('the mark predicts what the + button will do', agreed);

  /* Reading must not write. The list belongs to Pantry and this app is a
   * guest in it; a display helper that mutated would be a sync bug that only
   * showed up on someone else's device. */
  const before = ours.canonical(s);
  ours.listStatus(s, 'Plain flour');
  ok('reading leaves the list untouched', ours.canonical(s) === before);
}

section('the way through to Pantry itself');
{
  const u = ours.pantryAppUrl;
  ok('nothing configured falls back to the default', u('') === ours.PANTRY_URL);
  ok('so does null', u(null) === ours.PANTRY_URL && u(undefined) === ours.PANTRY_URL);
  ok('a configured https url is used', u('https://pantry.example/') === 'https://pantry.example/');
  ok('whitespace is trimmed', u('  https://pantry.example/  ') === 'https://pantry.example/');
  ok('plain http is allowed, for a cookbook on the LAN', u('http://192.168.1.9:8080/') === 'http://192.168.1.9:8080/');

  /* The value arrives from a settings event any device on the key can write,
   * and it ends up in an href. A javascript: URL here would be a stored
   * injection reachable from a screen the user typed nothing into. */
  ok('javascript: is refused', u('javascript:alert(1)') === ours.PANTRY_URL);
  ok('and so is data:', u('data:text/html,<script>x</script>') === ours.PANTRY_URL);
  ok('and anything that is not a url at all', u('pantrylist.net') === ours.PANTRY_URL);
  ok('a mixed-case scheme does not slip past',
    u('JaVaScRiPt:alert(1)') === ours.PANTRY_URL);

  /* Pantry is keyed by the same nsec as this app, but the link carried
   * nothing, so Pantry opened whichever household that device last used — a
   * tap from the test cookbook landed on the home shopping list. Pantry's boot
   * reads #k= from the fragment, exactly as its own share link does. */
  const NSEC = 'nsec1aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
  const OTHER = 'nsec1bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';
  /* Pantry's own reader, so the two apps cannot drift apart silently. */
  const pantryReadsKey = (t) => (String(t).match(/[#&?]k=([a-z0-9]+)/i) || [])[1] || null;

  ok('the key rides in the fragment', u('', NSEC) === `${ours.PANTRY_URL}#k=${NSEC}`);
  ok('Pantry can read it back', pantryReadsKey(u('', NSEC)) === NSEC);
  ok('two cookbooks give two different links', u('', NSEC) !== u('', OTHER));
  ok('no key means the link is unchanged', u('') === ours.PANTRY_URL
    && u('https://pantry.example/') === 'https://pantry.example/');
  ok('a configured address keeps its host and path',
    u('https://pantry.example/app/', NSEC) === `https://pantry.example/app/#k=${NSEC}`);
  ok('the key never reaches the host',
    new URL(u('', NSEC)).search === '' && !new URL(u('', NSEC)).pathname.includes(NSEC));
  ok('another fragment param survives',
    new URLSearchParams(new URL(u('https://pantry.example/#tab=all', NSEC)).hash.slice(1)).get('tab') === 'all');
  ok('switching cookbook replaces the key rather than appending',
    (u(u('', NSEC), OTHER).match(/k=/g) || []).length === 1
      && pantryReadsKey(u(u('', NSEC), OTHER)) === OTHER);
  /* The key must not be a way to smuggle a refused scheme into an href. */
  ok('a refused scheme is still refused when a key is supplied',
    u('javascript:alert(1)', NSEC) === `${ours.PANTRY_URL}#k=${NSEC}`);
}

section('Pantry\u2019s own settings survive a round trip through here');
{
  /* Pantry keeps household settings — the recipes address among them — in the
   * same event as the shopping list. This app republishes that event whenever
   * it adds an ingredient, so a merge here that rebuilt state without the
   * settings map would wipe them for every device on the key. Found by
   * tools/check-pantry-drift.mjs: our copies still had Pantry's old shape. */
  const C = 'cafe';
  const withSetting = { ...ours.EMPTY_STATE,
    settings: { recipesUrl: { v: 'https://example.com/r/', t: 2000, c: 'bbbb' } } };
  const read = (st) => (st.settings || {}).recipesUrl?.v;

  ok('a merge keeps them', read(ours.mergeList(ours.EMPTY_STATE, withSetting)) === 'https://example.com/r/');
  ok('from either side', read(ours.mergeList(withSetting, ours.EMPTY_STATE)) === 'https://example.com/r/');
  ok('adding an ingredient keeps them',
    read(ours.addIngredientToList(withSetting, C, { name: 'Oat milk' }).state) === 'https://example.com/r/');
  ok('ticking one off keeps them', (() => {
    const s2 = ours.addIngredientToList(withSetting, C, { name: 'Oat milk' }).state;
    return read(ours.toggleTicked(s2, C, 'Oat milk').state) === 'https://example.com/r/';
  })());
  ok('a prune keeps them', read(ours.pruneTombstones(withSetting)) === 'https://example.com/r/');
  ok('fitting to the cap keeps them', read(ours.fitToCap(withSetting)) === 'https://example.com/r/');
  ok('and the newer write wins, as everywhere else', (() => {
    const older = { ...ours.EMPTY_STATE,
      settings: { recipesUrl: { v: 'https://old.example/', t: 1000, c: 'aaaa' } } };
    return read(ours.mergeList(older, withSetting)) === 'https://example.com/r/'
        && read(ours.mergeList(withSetting, older)) === 'https://example.com/r/';
  })());
  ok('state from before settings existed still merges',
    read(ours.mergeList({ v: 1, items: {}, history: {} }, withSetting)) === 'https://example.com/r/');
}

section('the amount is the shopper\u2019s, not the cook\u2019s');
{
  const q = (line, f = 1) => ours.shoppingQuantity(pantryLine(line), f);
  /* "3-4 tbsp" against butter answers how much goes in the pan, not what to
   * buy — you buy a tub either way. */
  ok('a spoon measure does not reach the list', q('3-4 tbsp butter') === '');
  ok('nor a teaspoon', q('1 tsp salt') === '');
  ok('nor cups', q('2 cups plain flour') === '');
  ok('nor a worded amount', q('Pinch of saffron') === '');
  ok('nor cloves, since you buy a bulb', q('3 cloves garlic') === '');
  ok('nor a length', q('2cm ginger') === '');
  ok('nor slices, since you buy a loaf', q('2 slices bread') === '');

  /* What does change the trolley survives. */
  ok('a bare count survives', q('3 onions') === '3');
  ok('because "2" against chopped tomatoes is the point',
    q('2 tins chopped tomatoes') === '2 tins');
  ok('a weight survives', q('500g plain flour') === '500g');
  ok('a volume survives', q('1 pint oat milk') === '1 pint');
  ok('a bunch survives', q('1 bunch coriander') === '1 bunch');
  ok('a pack survives', q('2 packs tofu') === '2 packs');
  ok('a fraction of a countable thing survives', q('1/2 lemon') === '1/2');

  ok('a unit with no number is not worth writing down',
    q('Tin of chopped tomatoes') === '');
  ok('and scaling still applies to what survives', q('500g flour', 2) === '1000g');
  ok('including counts', q('3 onions', 2) === '6');

  /* The recipe keeps what the cook needs; only the list drops it. */
  ok('the recipe still shows the spoons',
    quantityLabelOf('3-4 tbsp butter') === '3-4 tbsp');
  ok('and the cloves', quantityLabelOf('3 cloves garlic') === '3 cloves');
}

section('an amount never becomes the item name');
{
  const t = ours.tidyName;
  /* The cookbook already holds recipes imported before the parser knew these, so
   * the fix has to land on the way to the list as well as at import time:
   * these are the stored names, not the original recipe lines. */
  ok('a stranded unit comes off', t('cm ginger') === 'Ginger');
  ok('a worded amount comes off', t('Healthy pinch each of salt and pepper') === 'Salt and pepper');
  ok('pinch of', t('pinch of saffron') === 'Saffron');
  ok('handful of', t('handful of coriander') === 'Coriander');

  /* And nothing else moves. */
  ok('an ordinary name is untouched', t('Corn flour') === 'Corn flour');
  ok('cream of tartar survives', t('Cream of tartar') === 'Cream of tartar');
  ok('so does olive oil', t('Olive oil') === 'Olive oil');
  ok('and a large onion keeps its size', t('large onions') === 'Large onions');
  ok('brackets still come off', t('Oat milk (unsweetened)') === 'Oat milk');
  ok('trailing prep still comes off', t('Onions, finely chopped') === 'Onions');

  /* The list has one entry, not one per wording. */
  const C = 'cafe';
  let s = ours.EMPTY_STATE;
  s = ours.addIngredientToList(s, C, { name: 'pinch of salt', qty: '' }).state;
  const again = ours.addIngredientToList(s, C, { name: 'Salt', qty: '' });
  ok('a tidied name matches the item already on the list', again.outcome === 'already');
  ok('and no duplicate was made', ours.liveItems(again.state).length === 1);
}

section('adopting what Pantry has pruned');
{
  /* The failure this guards, seen live as
   *   shopping list publish failed: too large (48470 B of 40960 B)
   *
   * A merge cannot tell "Pantry pruned this" from "Pantry has never seen
   * this", so merging our cache into a freshly pruned list brings every
   * dropped tombstone back. Nothing in this app drops one, so the list only
   * grows, and past the cap it can never be published again.
   *
   * adoptPrunes is a copy of the helper in index.html. Pruning is Pantry's
   * call, not ours; this only declines to undo it. */
  const adoptPrunes = (theirs, merged) => {
    const items = {};
    for (const [id, i] of Object.entries(merged.items)) {
      if (theirs.items[id] || !i.deleted.v) items[id] = i;
    }
    return { ...merged, items };
  };
  const C = 'cafe';
  const bytes = (st) => new TextEncoder().encode(JSON.stringify(st)).length;

  // A list Pantry has pruned hard, and our stale cache from before it did.
  let full = ours.EMPTY_STATE;
  for (let i = 0; i < 90; i++) full = ours.addItem(full, C, { name: `Shop item ${i}` });
  full = ours.addItem(full, C, { name: 'Oat milk' });
  const liveId = Object.entries(full.items).find(([, i]) => i.name.v === 'Oat milk')[0];
  for (const id of Object.keys(full.items)) {
    if (id !== liveId) full = ours.setFields(full, C, id, { deleted: true });
  }
  const stale = full;
  // What Pantry publishes now: tombstones dropped, the live item kept.
  const pruned = { ...full, items: { [liveId]: full.items[liveId] } };

  ok('the stale cache is over Pantry\u2019s cap', bytes(stale) > ours.PANTRY_MAX_PLAINTEXT_BYTES);
  ok('what Pantry publishes is well under it', bytes(pruned) < ours.PANTRY_MAX_PLAINTEXT_BYTES);

  const naive = ours.mergeList(pruned, stale);
  /* This used to assert the merged list was over the cap, and Pantry has
   * since fixed that: mergeList caps tombstone count, so the damage is now
   * bounded. The rule survives its original justification — a plain merge
   * still brings back every tombstone Pantry deliberately dropped, which is
   * a correctness problem before it is a size one. Adopt, don't merge. */
  const tombs = (st) => Object.values(st.items).filter((i) => i.deleted.v).length;
  ok('a plain merge resurrects tombstones Pantry had dropped',
    tombs(naive) > tombs(pruned), `${tombs(naive)} vs ${tombs(pruned)}`);
  ok('though Pantry\u2019s own cap now bounds how bad that gets',
    bytes(naive) <= ours.PANTRY_MAX_PLAINTEXT_BYTES, `${bytes(naive)} B`);

  // Our unsent addition, made against the stale cache.
  const withOurs = ours.addIngredientToList(stale, C, { name: 'Smoked paprika' }).state;
  const next = adoptPrunes(pruned, ours.mergeList(pruned, withOurs));
  ok('adopting the prunes brings it back under the cap',
    bytes(next) <= ours.PANTRY_MAX_PLAINTEXT_BYTES, `${bytes(next)} B`);
  ok('our unsent addition survives',
    ours.liveItems(next).some((i) => i.name.v === 'Smoked paprika'));
  ok('so does everything still on Pantry\u2019s list',
    ours.liveItems(next).some((i) => i.name.v === 'Oat milk'));
  ok('no resurrected tombstone came with it',
    Object.values(next.items).filter((i) => i.deleted.v).length === 0);

  /* A tombstone Pantry still carries must stay: dropping it here would let a
   * device that has not seen the delete put the item back. */
  let keeps = ours.addItem(ours.EMPTY_STATE, C, { name: 'Bay leaves' });
  const bid = Object.keys(keeps.items)[0];
  keeps = ours.setFields(keeps, C, bid, { deleted: true });
  const kept = adoptPrunes(keeps, ours.mergeList(keeps, keeps));
  ok('a tombstone Pantry still has is not dropped', !!kept.items[bid]);

  ok('a clean cache is untouched',
    ours.canonical(adoptPrunes(pruned, pruned)) === ours.canonical(pruned));
}

section('ticking an item off from a recipe');
{
  const C = 'cafe';
  let s = ours.EMPTY_STATE;
  s = ours.addItem(s, C, { name: 'Sea salt', qty: '' });
  s = ours.addItem(s, C, { name: 'Plain flour', qty: '1kg' });

  let r = ours.toggleTicked(s, C, 'sea salt, to taste');
  ok('a recipe line is tidied before matching', r.outcome === 'ticked');
  ok('and the item it found is named back', r.name === 'Sea salt');
  ok('the item is now ticked',
    ours.liveItems(r.state).find((i) => i.name.v === 'Sea salt').checked.v === true);
  ok('and the status agrees', ours.listStatus(r.state, 'Sea salt') === 'ticked');

  const back = ours.toggleTicked(r.state, C, 'Sea salt');
  ok('tapping again unticks it', back.outcome === 'unticked');
  ok('and the status agrees again', ours.listStatus(back.state, 'Sea salt') === 'listed');

  const miss = ours.toggleTicked(s, C, 'Saffron');
  ok('something not on the list cannot be ticked', miss.outcome === 'missing');
  ok('and the list is unchanged', ours.canonical(miss.state) === ours.canonical(s));
  ok('nothing else was touched',
    ours.liveItems(r.state).find((i) => i.name.v === 'Plain flour').checked.v === false);

  /* The whole reason pantry.js vendors Pantry's own setFields: a tick made
   * here has to merge exactly as a tick made in Pantry does, including which
   * side wins when both devices touch the same item. */
  const mine = ours.toggleTicked(s, 'aaaa', 'Sea salt').state;
  const theirs = pantry.setFields(s, 'aaaa',
    pantry.liveItems(s).find((i) => i.name.v === 'Sea salt').id, { checked: true });
  const m1 = ours.mergeList(mine, theirs), m2 = pantry.mergeList(theirs, mine);
  ok('a tick from here merges as one made in Pantry does',
    ours.canonical(ours.liveItems(m1).map((i) => [i.name.v, i.checked.v]))
      === ours.canonical(pantry.liveItems(m2).map((i) => [i.name.v, i.checked.v])));

  /* The clock bug that bit the add path bites this one identically: an edit
   * carrying an older t than the state it edits loses the merge, so the tick
   * silently undoes itself a moment later. */
  const future = JSON.parse(JSON.stringify(s));
  const id = Object.keys(future.items)[0];
  for (const k of ['name', 'qty', 'checked', 'deleted']) future.items[id][k].t = Date.now() + 3600e3;
  const t = ours.toggleTicked(future, C, future.items[id].name.v);
  ok('a tick lands ahead of a list dated an hour into the future',
    t.state.items[id].checked.t > future.items[id].checked.t);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
