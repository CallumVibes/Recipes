/* Reading a recipe out of a photograph.
 *
 * Pure and DOM-free so it runs in node under test. The image handling itself
 * (camera, canvas downscale) lives in index.html; everything decidable
 * without a browser is here.
 *
 * The design point worth keeping: the model is NOT asked to produce our data
 * structures. It is asked for schema.org Recipe JSON-LD — the same shape a
 * recipe website publishes — which goes straight into importer.js and
 * inherits every behaviour already tested there: entity decoding, vulgar
 * fractions, HowToSection, yields as prose, ingredient splitting. The model
 * has one job, and a wrong answer fails in a path we already understand.
 */
import { importRecipe } from './importer.js';

/* Must be an id from https://api.ppq.ai/v1/models whose pricing carries a
 * non-null image_input_per_1M_tokens. Two traps, both hit in practice:
 *
 *   - some ids begin with a tilde and are rejected without it, and others are
 *     rejected with it; the worker tries both spellings so this is survivable;
 *   - a model that reasons before answering can spend the whole token budget
 *     thinking and return empty content with finish_reason "length". Raising
 *     max_tokens does not help; it just thinks for longer. ling-3.0-flash-vl
 *     did this on every cookbook page tried, and so did deepseek-flash. An
 *     "-instruct" id answers rather than deliberates, which is what
 *     transcription wants.
 *
 * The app lets this be changed without a deploy, which matters more than the
 * default being right. */
export const DEFAULT_VISION_MODEL = 'qwen/qwen3-vl-30b-a3b-instruct';

export const RECIPE_PROMPT = [
  'Read the recipe in this photograph and return ONLY this JSON:',
  '',
  '{"title":"","serves":"","ingredients":[""],"steps":[""]}',
  '',
  '- ingredients: one string each, exactly as printed. Copy quantities and',
  '  units verbatim. Do not convert, round or tidy them.',
  '- steps: one string each, in order.',
  '- serves: the number only, or "" if not printed.',
  '- The photograph may be rotated. Read the text whichever way it runs.',
  '- Some books separate the actions within a step with a vertical bar (|).',
  '  Make each one its own step and drop the bar.',
  '- Skip anything that is not the recipe: page numbers, nutrition banners',
  '  ("434 KCAL | LOW FAT"), equipment lists, and the blurb above the',
  '  ingredients. An equipment list is not an ingredient list.',
  '- Transcribe only what is legible. Never invent anything.',
  '- If it is not a recipe, return {"error":"not a recipe"}.',
  '',
  'No markdown, no commentary, no explanation. JSON only, starting with {.',
].join('\n');

/* Said plainly, because the failure it prevents is a confident one: handed
 * two pages without being told, a model will sometimes transcribe the first
 * and stop, and the answer looks complete. Naming the count and saying the
 * continuation carries no title of its own are the two things that stop a
 * second page being read as a second recipe. */
export function multiPagePrompt(count) {
  return [
    `The next ${count} photographs are ${count} pages of ONE recipe, in order.`,
    'Read them together and return a single recipe covering all of them.',
    'A later page usually continues the steps and carries no title or',
    'ingredient list of its own; a heading like "RECIPE CONTINUED" is not a',
    'step. Do not return one recipe per page, and do not repeat a step that',
    'appears on more than one page.',
    '',
    RECIPE_PROMPT,
  ].join('\n');
}

/* The shape above is deliberately not schema.org. The same recipe in JSON-LD
 * costs roughly twice the output tokens — every step wrapped in its own
 * {"@type":"HowToStep","text":...} — and two different models ran out of
 * budget before finishing a cookbook page. This converts to the schema.org
 * shape here instead, so importer.js and all its tested behaviour are
 * unchanged; the model just has less to type. */
export function compactToSchema(obj) {
  if (!obj || typeof obj !== 'object') return null;
  const hasCompact = Array.isArray(obj.ingredients) || Array.isArray(obj.steps);
  if (!hasCompact) return null;
  return {
    '@type': 'Recipe',
    name: typeof obj.title === 'string' ? obj.title : '',
    recipeYield: obj.serves == null ? '' : String(obj.serves),
    recipeIngredient: (obj.ingredients || []).filter((x) => typeof x === 'string'),
    recipeInstructions: (obj.steps || [])
      .filter((x) => typeof x === 'string')
      .map((text) => ({ '@type': 'HowToStep', text })),
  };
}

/* Sent as response_format so the model is constrained rather than trusted. */
export function recipeResponseFormat() {
  return {
    type: 'json_schema',
    json_schema: {
      name: 'recipe',
      schema: {
        type: 'object',
        properties: {
          '@type': { type: 'string' },
          name: { type: 'string' },
          recipeYield: { type: 'string' },
          recipeIngredient: { type: 'array', items: { type: 'string' } },
          recipeInstructions: {
            type: 'array',
            items: {
              type: 'object',
              properties: { '@type': { type: 'string' }, text: { type: 'string' } },
              required: ['text'],
            },
          },
          keywords: { type: 'string' },
          transcriptionNote: { type: 'string' },
          error: { type: 'string' },
        },
      },
    },
  };
}

/* How many pages one recipe may be photographed across.
 *
 * A cookbook spread is routinely two pages, and this one was three. The limit
 * is about the token budget rather than the interface: each page costs its
 * own image tokens on the way in, and the 6000 output tokens are shared by
 * whatever comes back. Four pages of a dense recipe is already a lot to
 * transcribe in one answer. */
export const MAX_PAGES = 4;

/* The request body, OpenAI-compatible. Takes one data: URL or several, in
 * page order: a recipe that runs over a spread is still one recipe, and
 * sending the pages separately would produce two half-recipes that nothing
 * downstream could join back together. */
export function visionRequest(dataUrl, model = DEFAULT_VISION_MODEL, { jsonMode = false } = {}) {
  const pages = (Array.isArray(dataUrl) ? dataUrl : [dataUrl]).filter(Boolean).slice(0, MAX_PAGES);
  return {
    model,
    max_tokens: 6000,
    temperature: 0,                  // transcription, not writing
    // response_format is deliberately NOT sent by default. Support for it
    // varies by model, and a model that chokes on it returns empty content
    // rather than an error — which looks exactly like "the model returned
    // nothing". The prompt asks for JSON and extractJson copes with fences
    // and surrounding prose, which is the more portable arrangement.
    ...(jsonMode ? { response_format: recipeResponseFormat() } : {}),
    messages: [{
      role: 'user',
      content: [
        { type: 'text', text: pages.length > 1 ? multiPagePrompt(pages.length) : RECIPE_PROMPT },
        ...pages.map((url) => ({ type: 'image_url', image_url: { url } })),
      ],
    }],
  };
}

/* --- reading the answer back --------------------------------------------
 * Models wrap JSON in prose and code fences even when told not to, and
 * gateways differ on whether content is a string or an array of parts. All
 * of that is handled here rather than being allowed to reach the parser.
 */
export function extractContent(response) {
  if (!response || typeof response !== 'object') return '';
  const msg = response.choices?.[0]?.message;
  if (!msg) return '';
  const c = msg.content;
  if (typeof c === 'string') return c;
  if (Array.isArray(c)) return c.map((p) => (typeof p === 'string' ? p : p?.text || '')).join('');
  if (c && typeof c === 'object') return JSON.stringify(c);
  return '';
}

/* Pull the JSON out of whatever the model actually said. */
export function extractJson(text) {
  const s = String(text == null ? '' : text).trim();
  if (!s) return null;
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [fenced ? fenced[1] : null, s].filter(Boolean);
  for (const c of candidates) {
    try { return JSON.parse(c); } catch {}
    // Prose either side of the object: take the outermost braces.
    const first = c.indexOf('{'), last = c.lastIndexOf('}');
    if (first !== -1 && last > first) {
      const slice = c.slice(first, last + 1);
      try { return JSON.parse(slice); } catch {}
      try { return JSON.parse(slice.replace(/,\s*([}\]])/g, '$1')); } catch {}
    }
    const repaired = repairTruncatedJson(c);
    if (repaired) { try { return JSON.parse(repaired); } catch {} }
  }
  return null;
}

/* --- rescuing a cut-off reply --------------------------------------------
 * A model that stops mid-JSON has still transcribed most of the recipe, and
 * throwing that away to show an error helps nobody — the result goes to the
 * edit screen to be checked anyway. This walks to the last point where a
 * value was complete, then closes whatever is still open.
 */
export function repairTruncatedJson(text) {
  const s = String(text == null ? '' : text);
  const start = s.indexOf('{');
  if (start === -1) return null;

  // A "safe point" is somewhere a value is PROVABLY complete: just before a
  // comma, or at a closing bracket. Anything looser and a half-written key
  // ({"a":1,"b":"hal) gets kept and the repair produces invalid JSON.
  let inString = false, escaped = false, depth = 0, safe = -1;
  for (let i = start; i < s.length; i++) {
    const c = s[i];
    if (escaped) { escaped = false; continue; }
    if (c === '\\') { escaped = true; continue; }
    if (c === '"') { inString = !inString; continue; }
    if (inString) continue;
    if (c === '{' || c === '[') { depth++; continue; }
    if (c === '}' || c === ']') { depth--; safe = i; continue; }
    if (c === ',') safe = i - 1;
  }
  if (depth === 0) { try { JSON.parse(s.slice(start)); return s.slice(start); } catch { return null; } }
  if (safe === -1) return null;

  let out = s.slice(start, safe + 1).replace(/[,\s]+$/, '');
  const open = [];
  let str = false, esc = false;
  for (let i = 0; i < out.length; i++) {
    const c = out[i];
    if (esc) { esc = false; continue; }
    if (c === '\\') { esc = true; continue; }
    if (c === '"') { str = !str; continue; }
    if (str) continue;
    if (c === '{') open.push('}');
    else if (c === '[') open.push(']');
    else if (c === '}' || c === ']') open.pop();
  }
  if (str) return null;
  while (open.length) out += open.pop();
  try { JSON.parse(out); return out; } catch { return null; }
}

/* Returns the same { ok, fields } / { ok:false, reason } shape as importer.js,
 * so the caller cannot tell a photograph from a pasted page. */
export function readVisionResponse(response) {
  if (response && response.error && !response.choices) {
    const m = response.error;
    return { ok: false, reason: typeof m === 'string' ? m : (m.message || 'the model returned an error') };
  }
  const truncated = response?.choices?.[0]?.finish_reason === 'length';
  const text = extractContent(response);
  if (!text) {
    // Usually means the model cannot actually see the image, whatever its
    // pricing says. Naming the fix beats naming the symptom.
    const why = response?.choices?.[0]?.finish_reason;
    return {
      ok: false,
      reason: why === 'length'
        ? 'that model used up its budget thinking and never answered \u2014 change the model in settings'
        : 'the model returned nothing \u2014 it may not read images. Try another in settings.',
    };
  }
  const obj = extractJson(text);
  if (!obj) {
    return {
      ok: false,
      reason: truncated
        ? 'the model ran long and nothing usable came back — try another model in settings'
        : 'could not read the model’s answer',
    };
  }
  if (obj.error) return { ok: false, reason: String(obj.error) };

  // The model is told to produce schema.org; make sure it is tagged as such
  // so importer.js recognises it, without overriding a type it did set.
  const node = obj.recipe && typeof obj.recipe === 'object' ? obj.recipe : obj;
  // Either the compact shape we asked for, or schema.org if the model
  // produced that anyway. Both end up in the same parser.
  const tagged = compactToSchema(node) || { '@type': 'Recipe', ...node };
  const out = importRecipe(tagged);
  if (!out.ok) return out;
  if (truncated) {
    out.fields.notes = [out.fields.notes,
      'Transcribed from a photo — the model was cut off, so check the end of the method.']
      .filter(Boolean).join('\n');
  }
  if (node.transcriptionNote) {
    const note = String(node.transcriptionNote).trim();
    if (note) out.fields.notes = [out.fields.notes, `Transcribed from a photo — ${note}`]
      .filter(Boolean).join('\n');
  }
  return out;
}

/* --- proving the request came from this household -----------------------
 * The worker holds a paid API key, so it cannot be an open endpoint. Rather
 * than distribute another secret, both sides derive one from the household
 * key the app already has:
 *
 *     authSecret = sha256("recipes-proxy-auth/v1/" + <household secret key>)
 *
 * The worker stores only that hash, so it can verify membership without
 * holding anything that could decrypt a recipe or the shopping list. Requests
 * carry a timestamp and an HMAC over it, so a captured request cannot be
 * replayed tomorrow. Plain WebCrypto, which both a browser and a Cloudflare
 * Worker have built in — no bundling, no dependency.
 */
const enc = new TextEncoder();
const hex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

export async function deriveAuthSecret(secretKeyHex) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(`recipes-proxy-auth/v1/${secretKeyHex}`));
  return hex(d);
}

export async function signRequest(authSecret, timestamp, body) {
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(authSecret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  const payload = `${timestamp}.${typeof body === 'string' ? body : JSON.stringify(body)}`;
  return hex(await crypto.subtle.sign('HMAC', key, enc.encode(payload)));
}

export const AUTH_WINDOW_SECONDS = 300;

export function timestampFresh(ts, nowSeconds = Math.floor(Date.now() / 1000)) {
  const t = Number(ts);
  if (!isFinite(t)) return false;
  return Math.abs(nowSeconds - t) <= AUTH_WINDOW_SECONDS;
}
