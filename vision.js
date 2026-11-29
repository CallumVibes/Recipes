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
 *   - some ids begin with a tilde and are rejected without it;
 *   - a model that reasons before answering can spend the whole token budget
 *     thinking and return empty content with finish_reason "length". Raising
 *     max_tokens does not help; it just thinks for longer. ling-3.0-flash-vl
 *     did this on every cookbook page tried.
 *
 * The app lets this be changed without a deploy, which matters more than the
 * default being right. */
export const DEFAULT_VISION_MODEL = '~deepseek/deepseek-flash-latest';

export const RECIPE_PROMPT = [
  'You are reading a recipe from a photograph or screenshot.',
  'Return ONLY a JSON object: schema.org Recipe JSON-LD.',
  '',
  'Rules:',
  '- Copy quantities and units exactly as printed. Do not convert, round or tidy them.',
  '- recipeIngredient: an array of strings, one per ingredient, exactly as written.',
  '- recipeInstructions: an array of {"@type":"HowToStep","text":"..."} in order.',
  '- recipeYield: the number of servings if stated, otherwise omit it.',
  '- name: the recipe title if visible, otherwise a short descriptive one.',
  '- Include recipeCategory, recipeCuisine or keywords only if actually printed.',
  '- Transcribe only what is legible. Never invent an ingredient, a step or a quantity.',
  '- The photograph may be rotated. Read the text whichever way round it runs.',
  '- Some books separate the actions within a step with a vertical bar (|).',
  '  Make each one its own step, and drop the bar.',
  '- Ignore anything that is not the recipe: page numbers, nutrition banners',
  '  (for example "434 KCAL | LOW FAT"), equipment lists, and the blurb above',
  '  the ingredients. An equipment line is not an ingredient and not a step.',
  '- If part of the page is cut off or unreadable, transcribe what you can and',
  '  add a "transcriptionNote" field saying what was unclear.',
  '- If the image is not a recipe at all, return {"error":"not a recipe"}.',
  '',
  'Output compact JSON and nothing else: no @context, no markdown fences, no',
  'commentary before or after. Every token spent on those is a token not spent',
  'on the recipe.',
].join('\n');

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

/* The request body, OpenAI-compatible, for a data: URL image. */
export function visionRequest(dataUrl, model = DEFAULT_VISION_MODEL, { jsonMode = false } = {}) {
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
        { type: 'text', text: RECIPE_PROMPT },
        { type: 'image_url', image_url: { url: dataUrl } },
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
  const tagged = { '@type': 'Recipe', ...node };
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
