/* Recipe import — schema.org JSON-LD out of a recipe page.
 *
 * Pure, DOM-free, imports only crdt.js: so it runs in the browser, inside the
 * proxy worker, and in node under test. It takes either a whole HTML page or a
 * bare JSON-LD blob, because the two import routes feed it the same function:
 *
 *   paste a URL   -> worker fetches the page -> this parses its JSON-LD
 *   no JSON-LD    -> worker sends the page's readable text -> this parses that
 *
 * The paste-a-page tab is gone from the UI, but parseRecipeText is still the
 * second of those routes.
 *
 * Real pages are messy in specific, repeated ways, and every branch below
 * exists because sites actually do it: @graph wrappers, @type as an array,
 * instructions as one HTML blob, HowToSection nesting, yields as arrays,
 * entities left undecoded, vulgar fractions.
 */
import { parseIngredientLine, normaliseFractions } from './crdt.js';
import { headingKind } from './cooking.js';

/* --- text tidying --------------------------------------------------------- */
const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '–', mdash: '—',
  lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', hellip: '…',
  deg: '°', frac12: '½', frac14: '¼', frac34: '¾', eacute: 'é', egrave: 'è',
};
export function decodeEntities(s) {
  return String(s == null ? '' : s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&([a-z][a-z0-9]*);/gi, (m, name) => {
      const k = ENTITIES[name] !== undefined ? name : name.toLowerCase();
      return ENTITIES[k] !== undefined ? ENTITIES[k] : m;
    });
}
export function clean(s) {
  return collapseBrackets(decodeEntities(String(s == null ? '' : s))
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|div|h[1-6])>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/[ \t ]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim());
}

/* Recipe plugins build an ingredient line by gluing an amount, a name and a
 * note together, and wrap the note in brackets as they go. When the author
 * typed their own brackets around the note, both sets survive and the line
 * reads "garlic, peeled ((left whole or slightly crushed))".
 *
 * Nested brackets carry no meaning in a recipe, so the inner pair goes.
 * Empty pairs go too — they are what is left when a note was blank. */
export function collapseBrackets(s) {
  /* Structural rather than textual. The regex version turned "((" into "("
   * and "))" into ")" wherever it found them, which is right for a doubled
   * pair and wrong for everything else: "((roughly) chopped)" came out as
   * "(roughly) chopped)", with a stray closer the whole point of this
   * function was to avoid. It cannot be fixed by a better pattern, because
   * whether "((" is one doubled bracket or two real ones depends on what
   * closes later.
   *
   * So: walk it. Keep the outermost pair, drop every bracket inside it and
   * keep their text, drop a closer that opens nothing, and close an opener
   * that nothing closes. Flattening a genuine nest is a loss in principle;
   * in an ingredient line it reads better than the nest did.
   */
  const text = String(s == null ? '' : s);
  const CLOSE = { '(': ')', '[': ']' };
  let out = '';
  const stack = [];
  for (const ch of text) {
    if (ch === '(' || ch === '[') {
      if (stack.length === 0) out += ch;      // the pair we keep
      stack.push(ch);                          // anything deeper is dropped
    } else if (ch === ')' || ch === ']') {
      if (stack.length === 0) continue;        // closes nothing
      const open = stack.pop();
      if (stack.length === 0) out += CLOSE[open];
    } else {
      out += ch;
    }
  }
  while (stack.length) { const open = stack.pop(); if (stack.length === 0) out += CLOSE[open]; }

  let before;
  do {
    before = out;
    out = out
      .replace(/\(\s*\)/g, '').replace(/\[\s*\]/g, '')
      /* "vegan bacon (, chopped)". The recipe plugin wraps the author's note
         field in brackets, and the author typed the comma that would have
         joined it to the name. Both are reasonable on their own. */
      .replace(/([([])\s*[,;:]\s*/g, '$1');
  } while (out !== before);
  return out.replace(/[ \t]{2,}/g, ' ').replace(/ +([,.;:])/g, '$1').trim();
}

/* --- finding the Recipe node ---------------------------------------------- */
const typesOf = (node) => {
  const t = node && (node['@type'] || node.type);
  return (Array.isArray(t) ? t : [t]).filter(Boolean)
    .map((x) => String(x).split('/').pop().toLowerCase());
};
const isRecipe = (node) => node && typeof node === 'object' && typesOf(node).includes('recipe');

/* Walks anything: a single object, an array, a @graph, or recipes nested in
 * mainEntity / mainEntityOfPage, which a few CMS templates do. */
export function findRecipeNode(root, depth = 0) {
  if (!root || typeof root !== 'object' || depth > 6) return null;
  if (Array.isArray(root)) {
    for (const x of root) { const r = findRecipeNode(x, depth + 1); if (r) return r; }
    return null;
  }
  if (isRecipe(root)) return root;
  for (const k of ['@graph', 'mainEntity', 'mainEntityOfPage', 'itemListElement', 'hasPart']) {
    if (root[k]) { const r = findRecipeNode(root[k], depth + 1); if (r) return r; }
  }
  return null;
}

/* --- pulling the JSON-LD blocks out of a page ----------------------------- */
export function extractJsonLdBlocks(html) {
  const out = [];
  const re = /<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) out.push(m[1]);
  return out;
}

/* --- field extraction ----------------------------------------------------- */
const first = (x) => (Array.isArray(x) ? x[0] : x);

export function parseDuration(iso) {
  const m = String(iso || '').match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?)?/);
  if (!m || (!m[1] && !m[2] && !m[3])) return '';
  const d = Number(m[1] || 0), h = Number(m[2] || 0), mi = Number(m[3] || 0);
  const parts = [];
  if (d) parts.push(`${d} day${d > 1 ? 's' : ''}`);
  if (h) parts.push(`${h} hr`);
  if (mi) parts.push(`${mi} min`);
  return parts.join(' ');
}

export function extractServings(node) {
  const y = first(node.recipeYield ?? node.yield);
  if (y == null) return '';
  const s = clean(String(y));
  const m = s.match(/\d+/);
  return m ? m[0] : s;
}

export function extractIngredients(node) {
  const raw = node.recipeIngredient || node.ingredients || [];
  const list = Array.isArray(raw) ? raw : String(raw).split('\n');
  return list.map((x) => clean(typeof x === 'string' ? x : (x?.text || x?.name || '')))
    .flatMap((line) => line.split('\n'))
    .map((line) => parseIngredientLine(line))
    .filter(Boolean);
}

/* recipeInstructions is the field sites get most creative with. */
export function extractSteps(node) {
  const raw = node.recipeInstructions ?? node.instructions;
  const out = [];
  const pushText = (t) => {
    const c = clean(t);
    if (!c) return;
    for (const line of c.split('\n')) { const l = line.trim(); if (l) out.push(l); }
  };
  const walk = (x, depth = 0) => {
    if (!x || depth > 4) return;
    if (typeof x === 'string') { pushText(x); return; }
    if (Array.isArray(x)) { for (const i of x) walk(i, depth + 1); return; }
    if (typeof x !== 'object') return;
    const types = typesOf(x);
    if (types.includes('howtosection')) {
      // Keep the section heading as its own line — "For the sauce" is useful.
      const name = clean(x.name || '');
      if (name) out.push(name.endsWith(':') ? name : `${name}:`);
      walk(x.itemListElement || x.steps || x.itemListElements, depth + 1);
      return;
    }
    if (x.itemListElement) { walk(x.itemListElement, depth + 1); return; }
    pushText(x.text || x.name || x.description || '');
  };
  walk(raw);
  // A single HTML blob with no list markup arrives as one long line; split it
  // on sentence boundaries so cooking mode has something to page through.
  if (out.length === 1 && out[0].length > 240) {
    return out[0].split(/(?<=[.!?])\s+(?=[A-Z0-9])/).map((s) => s.trim()).filter(Boolean);
  }
  return out;
}

export function extractTags(node) {
  const bits = [];
  const add = (v) => {
    if (!v) return;
    const list = Array.isArray(v) ? v : String(v).split(',');
    for (const x of list) {
      const c = clean(typeof x === 'string' ? x : (x?.name || '')).toLowerCase().trim();
      if (c) bits.push(c);
    }
  };
  add(node.keywords); add(node.recipeCategory); add(node.recipeCuisine);
  return [...new Set(bits)].slice(0, 8).join(', ');
}

export function extractNotes(node, sourceUrl) {
  const lines = [];
  const desc = clean(node.description || '');
  if (desc) lines.push(desc);
  const times = [
    ['Prep', parseDuration(node.prepTime)],
    ['Cook', parseDuration(node.cookTime)],
    ['Total', parseDuration(node.totalTime)],
  ].filter(([, v]) => v).map(([k, v]) => `${k} ${v}`);
  if (times.length) lines.push(times.join(' · '));
  const author = clean(first(node.author)?.name || first(node.author) || '');
  const url = sourceUrl || clean(node.url || '');
  if (author && url) lines.push(`${author} — ${url}`);
  else if (author) lines.push(author);
  else if (url) lines.push(url);
  return lines.join('\n');
}

/* --- the entry point ------------------------------------------------------ */
/* Accepts a whole HTML page, a JSON-LD string, or an already-parsed object.
 * Returns the fields the recipe document wants, or null with a reason. */
export function importRecipe(input, sourceUrl) {
  if (!input) return { ok: false, reason: 'nothing to parse' };

  let candidates = [];
  if (typeof input === 'object') {
    candidates = [input];
  } else {
    const text = String(input).trim();
    const blocks = extractJsonLdBlocks(text);
    const sources = blocks.length ? blocks : [text];
    for (const b of sources) {
      try { candidates.push(JSON.parse(b)); }
      catch {
        // Some sites emit JSON-LD with a trailing comma or a stray newline in a
        // string. One cheap repair is worth trying before giving up on a block.
        try { candidates.push(JSON.parse(b.replace(/,\s*([}\]])/g, '$1'))); } catch {}
      }
    }
    if (!candidates.length) {
      return {
        ok: false,
        reason: blocks.length
          ? 'found recipe data on the page but could not read it'
          : 'no schema.org recipe data on the page',
      };
    }
  }

  let node = null;
  for (const c of candidates) { node = findRecipeNode(c); if (node) break; }
  if (!node) return { ok: false, reason: 'no schema.org recipe data on the page' };

  const fields = {
    title: clean(first(node.name) || ''),
    servings: extractServings(node),
    tags: extractTags(node),
    notes: extractNotes(node, sourceUrl),
    ingredients: extractIngredients(node),
    steps: extractSteps(node).map((s) => normaliseFractions(s)),
    imageUrl: extractImageUrl(node, sourceUrl),
  };
  if (!fields.title && !fields.ingredients.length) {
    return { ok: false, reason: 'found a recipe but it had no title or ingredients' };
  }
  return { ok: true, fields };
}

/* schema.org lets image be a string, an array of them, or an ImageObject,
 * and a page often offers several crops of the same photograph. The first
 * usable one is taken: sites list their preferred crop first, and anything
 * fancier would be guessing.
 *
 * Only http(s) is accepted, and it is resolved against the page it came
 * from, so a relative path works and a data: or javascript: URL from a
 * hostile page does not become something the app goes and fetches. */
export function extractImageUrl(node, sourceUrl) {
  const seen = [];
  const walk = (v, depth) => {
    if (seen.length || depth > 3 || v == null) return;
    if (typeof v === 'string') { seen.push(v); return; }
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return; }
    if (typeof v === 'object') walk(v.url !== undefined ? v.url : v.contentUrl, depth + 1);
  };
  walk(node && node.image, 0);
  const raw = clean(seen[0] || '').trim();
  if (!raw) return '';
  let url;
  try { url = new URL(raw, sourceUrl || undefined); } catch { return ''; }
  return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : '';
}

/* The proxy returns the page's JSON-LD blocks rather than the page, so try
 * each in turn and take the first that yields a recipe. */
export function importFromBlocks(blocks, sourceUrl) {
  let reason = 'no schema.org recipe data on that page';
  for (const b of blocks || []) {
    const r = importRecipe(b, sourceUrl);
    if (r.ok) return r;
    if (r.reason) reason = r.reason;
  }
  return { ok: false, reason };
}


/* --- plain text ----------------------------------------------------------
 * Pasting the recipe itself, rather than a page's source. This is the route
 * that needs nothing — no proxy, no key, no connection — so it is the one
 * that has to work on a kitchen tablet at the first attempt.
 *
 * Headings do most of the work when they are there. When they are not, an
 * ingredient and a step are told apart by shape: ingredients lead with a
 * quantity or are short noun phrases, steps are sentences.
 */
const SERVES = /^(?:serves|makes|feeds)\b[^\d]*(\d+)/i;

function looksLikeStep(line) {
  const l = line.trim();
  if (!l) return false;
  if (/^\d+[.)]\s/.test(l)) return true;              // "1. Heat the oil"
  if (l.length > 80) return true;
  const words = l.split(/\s+/).length;
  return /[.!?]$/.test(l) && words >= 5;
}

function looksLikeIngredient(line) {
  const l = line.trim();
  if (!l) return false;
  const parsed = parseIngredientLine(l);
  if (parsed && parsed.q) return true;                 // leads with a quantity
  return l.length <= 60 && !/[.!?]$/.test(l) && l.split(/\s+/).length <= 9;
}

const stripNumber = (l) => l.replace(/^\d+[.)]\s*/, '').trim();

export function parseRecipeText(text) {
  const raw = String(text == null ? '' : text).replace(/\r\n?/g, '\n');
  const lines = raw.split('\n').map((l) => l.trim());
  if (!lines.some(Boolean)) return { ok: false, reason: 'nothing to read' };

  let title = '', servings = '', mode = 'head';
  const ingredients = [], steps = [], notes = [];

  for (const line of lines) {
    if (!line) continue;

    const m = line.match(SERVES);
    if (m && !servings) { servings = m[1]; continue; }

    // An explicit heading switches section and is never content itself.
    if (headingKind(line)) {
      const h = line.toLowerCase();
      if (/ingredient|you will need/.test(h)) {
        /* Anything collected before the first Ingredients heading was the
         * blurb above the recipe, not a method — whole-page imports are full
         * of it. Keep it as a note rather than throwing it away; it sometimes
         * holds the oven temperature. */
        if ((mode === 'head' || mode === 'auto') && steps.length) {
          notes.push(...steps.splice(0, steps.length));
        }
        mode = 'ing';
        continue;
      }
      if (/method|instruction|direction|step|prep|what to do|how to/.test(h)) { mode = 'step'; continue; }
      if (/note|tip/.test(h)) { mode = 'note'; continue; }
      // A section label like "For the sauce" belongs with whatever follows.
      if (mode === 'step') { steps.push(line.replace(/:$/, '')); continue; }
      continue;
    }

    if (mode === 'head') {
      // The first ordinary line is the title, unless it is plainly an
      // ingredient — some pastes start straight into the list.
      if (!title && !(parseIngredientLine(line) || {}).q) { title = line; continue; }
      mode = 'auto';
    }

    if (mode === 'note') { notes.push(line); continue; }
    if (mode === 'ing') { ingredients.push(line); continue; }
    if (mode === 'step') { steps.push(stripNumber(line)); continue; }

    // No headings: ingredients run until the prose starts, then it is all steps.
    if (!steps.length && looksLikeIngredient(line) && !looksLikeStep(line)) ingredients.push(line);
    else steps.push(stripNumber(line));
  }

  const parsedIngredients = ingredients.map(parseIngredientLine).filter(Boolean);
  if (!title && !parsedIngredients.length && !steps.length) {
    return { ok: false, reason: 'could not find a recipe in that text' };
  }
  return {
    ok: true,
    fields: {
      title,
      servings,
      tags: '',
      notes: notes.join('\n'),
      ingredients: parsedIngredients,
      steps: steps.map((t) => normaliseFractions(t)),
    },
  };
}

/* What the Text cookbook actually calls: a page's source and the recipe itself
 * both arrive through the same field, so work out which this is. */
export function importPastedText(text) {
  const t = String(text == null ? '' : text);
  const looksLikeMarkup = /<script[^>]*ld\+json|<html|<!doctype|"@type"\s*:\s*"Recipe"/i.test(t);
  if (looksLikeMarkup) {
    const out = importRecipe(t);
    if (out.ok) return out;
    // Fall through: a page that carries no recipe data might still have
    // readable text pasted alongside it.
  }
  return parseRecipeText(t);
}
