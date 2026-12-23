/* The storage layout. Pure on purpose: this is the layer where a mistake
 * loses somebody's recipes, and before this it had no tests at all because
 * IndexedDB does not exist in node. */
import { recipeKey, recipeRange, recipeIdFromKey, headOf, splitSnapshot,
         assembleCookbook, needsMigration } from './store.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) { pass++; return; }
  fail++; console.log(`FAIL  ${name}${extra ? `  — ${extra}` : ''}`);
};
const section = (s) => console.log(`\n${s}`);

const BOOK = 'a'.repeat(64) + ':recipes';
const OTHER = 'b'.repeat(64) + ':recipes';
const rec = (id, title) => ({ id, title: { v: title, t: 1, c: 'x' } });

section('keys');
{
  ok('a key is the cookbook and the recipe', recipeKey(BOOK, 'ff01') === `${BOOK}:ff01`);
  ok('and reads back', recipeIdFromKey(BOOK, recipeKey(BOOK, 'ff01')) === 'ff01');

  /* The cookbook id contains a colon itself, so the prefix has to be matched
   * whole. Splitting on the first colon would hand back "recipes". */
  ok('the id in the middle does not confuse it',
    recipeIdFromKey(BOOK, `${BOOK}:ff01`) === 'ff01');
  ok('another cookbook\u2019s key is not ours', recipeIdFromKey(BOOK, `${OTHER}:ff01`) === '');

  const [lo, hi] = recipeRange(BOOK);
  const inRange = (k) => k >= lo && k <= hi;
  ok('our recipes are in range', inRange(recipeKey(BOOK, '0000')) && inRange(recipeKey(BOOK, 'ffff')));
  ok('another cookbook is not', !inRange(recipeKey(OTHER, 'ffff')));
  ok('nor is the head record itself', !inRange(BOOK));
}

section('splitting an old snapshot');
{
  const snap = {
    cookbook: { a1: rec('a1', 'Pie'), b2: rec('b2', 'Cake') },
    at: { a1: 100 }, bytes: { a1: 10 }, dirty: ['a1'],
    pantry: { state: {}, at: 5 }, settings: { doc: {}, at: 7 },
  };
  const { head, recipes } = splitSnapshot(snap);
  ok('every recipe comes out', recipes.length === 2);
  ok('the head keeps everything else',
    head.at.a1 === 100 && head.bytes.a1 === 10 && head.dirty[0] === 'a1'
      && head.pantry.at === 5 && head.settings.at === 7);
  ok('and no longer holds the recipes', !('cookbook' in head));
  ok('headOf is the same thing on its own', !('cookbook' in headOf(snap)));

  ok('a snapshot with recipes wants migrating', needsMigration(snap));
  ok('an already-migrated head does not', !needsMigration(head));
  ok('nor does an empty one', !needsMigration({ cookbook: {} }));
  ok('nor nothing at all', !needsMigration(undefined));

  /* Junk in the old blob must not become a recipe with no id, which would
   * then be written to the key `<book>:undefined`. */
  const junk = splitSnapshot({ cookbook: { x: null, y: 'nope', z: {}, w: rec('w', 'Real') } });
  ok('only real recipes are moved', junk.recipes.length === 1 && junk.recipes[0].id === 'w');
}

section('putting a cookbook back together');
{
  const records = [rec('a1', 'Pie'), rec('b2', 'Cake')];
  const book = assembleCookbook(records, undefined);
  ok('from records alone', Object.keys(book).length === 2 && book.a1.title.v === 'Pie');

  ok('from nothing at all', Object.keys(assembleCookbook([], undefined)).length === 0);
  ok('and survives junk records',
    Object.keys(assembleCookbook([null, 'x', {}, rec('ok', 'Yes')], undefined)).length === 1);
}

section('a migration that was interrupted');
{
  /* The dangerous case. Recipes are written one at a time and the old blob
   * is only cleared once they are all stored, so a kill partway through
   * leaves some records AND an old blob that still holds everything. */
  const legacy = { a1: rec('a1', 'Pie'), b2: rec('b2', 'Cake'), c3: rec('c3', 'Naan') };
  const movedSoFar = [rec('a1', 'Pie'), rec('b2', 'Cake')];

  const book = assembleCookbook(movedSoFar, legacy);
  ok('nothing is lost', Object.keys(book).length === 3);
  ok('the one that had not moved yet comes from the old blob', book.c3.title.v === 'Naan');

  /* And if a recipe was edited after being moved, the record is the newer
   * copy — the old blob must not undo it. */
  const edited = [{ ...rec('a1', 'Pie, improved'), id: 'a1' }];
  ok('a moved record wins over the stale blob',
    assembleCookbook(edited, legacy).a1.title.v === 'Pie, improved');

  /* Running it again after everything moved is a no-op. */
  ok('finishing the job is idempotent',
    Object.keys(assembleCookbook(Object.values(legacy), legacy)).length === 3);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
