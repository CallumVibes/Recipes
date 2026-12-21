/* Recipe import proxy — a single-file Cloudflare Worker.
 *
 * The browser cannot fetch a recipe page itself: CORS. This is the smallest
 * thing that fixes that. It is deliberately dumb — it does not understand
 * recipes. It fetches the page, pulls out the <script type="application/ld+json">
 * blocks, and returns those. When a page has none — plenty of good recipes
 * are plain HTML — it falls back to the page's readable text and returns that
 * instead, for the app's text parser to have a go at. All parsing stays
 * client-side in importer.js, so there is one implementation of it and
 * nothing here to keep in step.
 *
 * Returning extracted data rather than the page does three things: the
 * response is a few KB instead of a megabyte, which matters on the kitchen
 * wifi; the worker is poor as a general-purpose open proxy, since markup,
 * scripts and links never survive the trip; and it never holds anything of
 * yours — recipes are encrypted client-side and this
 * never sees your key.
 *
 * It does see which URLs you import. That is the whole privacy cost, and it is
 * the reason this runs on your own worker rather than someone else's CORS proxy.
 *
 * Deploy (no build step, no wrangler config needed beyond a name):
 *   npx wrangler deploy worker/recipe-proxy.js --name recipe-proxy --compatibility-date 2024-11-01
 * Then set ALLOWED_ORIGINS below to wherever the app is hosted.
 *
 * Usage:  GET https://recipe-proxy.<subdomain>.workers.dev/?url=<encoded page url>
 *   200 {"ok":true,"url":"<final url>","blocks":["{...}", ...]}
 *   200 {"ok":true,"url":"<final url>","blocks":[],"text":"<readable text>"}
 *   4xx/5xx {"ok":false,"reason":"..."}
 *
 * SECOND ROUTE: POST /vision — read a recipe out of a photograph.
 *
 * This one is different in kind. The URL route is harmless if abused; this
 * one spends money, because it carries a PayPerQ key. So:
 *
 *   - the key lives in the PPQ_API_KEY secret and never reaches a device;
 *   - requests must be signed by the household (see AUTH_SECRET below), so
 *     the endpoint is not open to anyone who learns its address;
 *   - set a usage cap and an expiry on the PayPerQ key itself as well. Two
 *     independent limits, because either one alone can be got around.
 *
 * Secrets (wrangler secret put NAME, or the dashboard's Variables page):
 *   PPQ_API_KEY   required for /vision. Starts with sk-.
 *   AUTH_SECRET   the household's derived auth secret, copied from the app's
 *                 Sync screen. It is sha256 of the household key, so it
 *                 cannot decrypt anything — it only proves membership.
 *                 If unset the route runs unauthenticated and says so.
 *   PPQ_MODEL     optional; overrides the model the app asks for.
 */

/* The app's own origins. github.io stays alongside the custom domain: Pages
 * redirects it to recipelist.net, but a device that has not followed the
 * redirect yet still sends the old Origin, and a blocked import reads as a
 * broken proxy rather than a stale tab. */
const ALLOWED_ORIGINS = [
  'https://recipelist.net',
  'https://www.recipelist.net',
  'https://callumvibes.github.io',
  'http://localhost:8080',
];

const MAX_BYTES = 3_000_000;        // stop reading a page after this
const MAX_TEXT_CHARS = 24_000;      // a long recipe page is well under this
const MAX_IMAGE_BYTES = 8_000_000;  // a recipe photo well above any reasonable one
const MAX_VISION_BYTES = 6_000_000; // a downscaled photo is ~100-400 KB
const VISION_TIMEOUT_MS = 60_000;   // a vision model is slower than a page fetch
const AUTH_WINDOW_SECONDS = 300;
const PPQ_URL = 'https://api.ppq.ai/v1/chat/completions';
const FETCH_TIMEOUT_MS = 10_000;
const UA = 'Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36';

const json = (body, status, origin) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': origin || ALLOWED_ORIGINS[0],
      'cache-control': status === 200 && body && body.response ? 'no-store' : 'public, max-age=3600',
      'vary': 'origin',
    },
  });

/* Refuse anything that is not a public web page. Workers have no access to a
 * private network, but a redirect to a loopback or link-local name is still
 * worth refusing outright rather than relying on that. */
const BLOCKED_HOST = /^(localhost|127\.|0\.|10\.|169\.254\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1\]?$)/i;
function checkTarget(raw) {
  let u;
  try { u = new URL(raw); } catch { return 'that is not a URL'; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return 'only http and https pages';
  if (BLOCKED_HOST.test(u.hostname)) return 'that address is not allowed';
  if (!u.hostname.includes('.')) return 'that address is not allowed';
  return null;
}

/* Constant-time-ish comparison: never let a wrong signature be distinguished
 * from a nearly-right one by how long the check took. */
function sameSecret(a, b) {
  const x = String(a || ''), y = String(b || '');
  if (x.length !== y.length) return false;
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x.charCodeAt(i) ^ y.charCodeAt(i);
  return diff === 0;
}

const encoder = new TextEncoder();
const toHex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

async function hmacHex(secret, payload) {
  const key = await crypto.subtle.importKey(
    'raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'],
  );
  return toHex(await crypto.subtle.sign('HMAC', key, encoder.encode(payload)));
}

/* Returns null when the request is allowed, or a reason string. */
async function checkSignature(env, request, rawBody) {
  if (!env || !env.AUTH_SECRET) return null;          // unauthenticated by configuration
  const ts = request.headers.get('x-ts');
  const sig = request.headers.get('x-sig');
  if (!ts || !sig) return 'this proxy is locked to one household';
  const now = Math.floor(Date.now() / 1000);
  if (!isFinite(Number(ts)) || Math.abs(now - Number(ts)) > AUTH_WINDOW_SECONDS) {
    return 'that request is too old — check the device clock';
  }
  const expected = await hmacHex(env.AUTH_SECRET, `${ts}.${rawBody}`);
  return sameSecret(expected, sig) ? null : 'this proxy is locked to one household';
}

/* The picture a recipe page publishes in its structured data.
 *
 * A browser can load another site's image but cannot read its pixels — the
 * canvas is tainted the moment it is drawn, and toDataURL throws — so there
 * is no way to make a thumbnail of it client-side. It has to come back
 * through here, where it arrives same-origin and the canvas stays clean.
 *
 * Signed like /vision rather than open like the page route: this one moves
 * real bytes, and an open image proxy is worth more to a stranger than an
 * open scraper of ld+json. The signature covers the URL, since there is no
 * body to sign. */
async function handleImage(request, env, origin) {
  const target = new URL(request.url).searchParams.get('url');
  if (!target) return json({ ok: false, reason: 'pass ?url=' }, 400, origin);
  const bad = checkTarget(target);
  if (bad) return json({ ok: false, reason: bad }, 400, origin);

  const denied = await checkSignature(env, request, target);
  if (denied) return json({ ok: false, reason: denied }, 403, origin);

  let res;
  try {
    res = await fetch(target, {
      redirect: 'follow',
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: { 'user-agent': UA, accept: 'image/*' },
    });
  } catch {
    return json({ ok: false, reason: 'could not fetch that picture' }, 502, origin);
  }
  if (!res.ok) return json({ ok: false, reason: `that picture returned ${res.status}` }, 502, origin);

  const type = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (!/^image\/(jpeg|png|webp|gif|avif)$/.test(type)) {
    return json({ ok: false, reason: 'that link is not a picture' }, 415, origin);
  }
  const declared = Number(res.headers.get('content-length') || 0);
  if (declared > MAX_IMAGE_BYTES) {
    return json({ ok: false, reason: 'that picture is too large' }, 413, origin);
  }

  /* Read with a cap rather than trusting content-length, which is optional
   * and can lie. Unlike the page route there is nothing useful in a truncated
   * image, so an oversized one is refused outright. */
  const buf = await readCappedBytes(res, MAX_IMAGE_BYTES);
  if (buf === null) return json({ ok: false, reason: 'that picture is too large' }, 413, origin);

  return new Response(buf, {
    status: 200,
    headers: {
      'content-type': type,
      'access-control-allow-origin': origin || '*',
      'cache-control': 'no-store',
    },
  });
}

/* Returns the body as a Uint8Array, or null if it runs past the cap.
 * Distinct from readCapped, which truncates and keeps what it has: half a
 * page of HTML is still worth parsing, half a JPEG is not. */
async function readCappedBytes(res, cap) {
  const reader = res.body?.getReader();
  if (!reader) return null;
  const parts = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > cap) { try { await reader.cancel(); } catch {} return null; }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

async function handleVision(request, env, origin) {
  if (!env || !env.PPQ_API_KEY) {
    return json({ ok: false, reason: 'this proxy has no AI key configured' }, 501, origin);
  }
  const raw = await request.text();
  if (raw.length > MAX_VISION_BYTES) {
    return json({ ok: false, reason: 'those photos are too large together' }, 413, origin);
  }
  const bad = await checkSignature(env, request, raw);
  if (bad) return json({ ok: false, reason: bad }, 401, origin);

  let body;
  try { body = JSON.parse(raw); } catch { return json({ ok: false, reason: 'bad request body' }, 400, origin); }
  if (!body || !Array.isArray(body.messages)) {
    return json({ ok: false, reason: 'bad request body' }, 400, origin);
  }
  if (env.PPQ_MODEL) body.model = env.PPQ_MODEL;

  let res;
  let text;
  try {
    res = await callModel(env, body);
    text = await res.text();
    /* Some ids on PayPerQ carry a leading tilde and are rejected without it;
     * others are rejected with it. Which is which is not discoverable from
     * the id, so rather than make the household guess, toggle it and try the
     * one other spelling. */
    if (!res.ok && invalidModel(text)) {
      const alt = toggleTilde(body.model);
      if (alt) {
        const retry = await callModel(env, { ...body, model: alt });
        const retryText = await retry.text();
        if (retry.ok || !invalidModel(retryText)) { res = retry; text = retryText; }
      }
    }
  } catch (e) {
    const timedOut = String(e).toLowerCase().includes('timeout') || e?.name === 'TimeoutError';
    return json({ ok: false, reason: timedOut ? 'the model took too long' : 'could not reach the AI service' }, 502, origin);
  }

  if (!res.ok) {
    // Pass the upstream reason through where it is useful (no credit, bad
    // key) without ever echoing the key itself.
    let reason = `the AI service returned ${res.status}`;
    try {
      const j = JSON.parse(text);
      const m = j?.error?.message || j?.message;
      if (m) reason = `${reason} \u2014 ${String(m).slice(0, 200)}`;
    } catch {}
    if (res.status === 401 || res.status === 403) reason = 'the AI key was rejected';
    if (res.status === 402) reason = 'the PayPerQ balance is empty';
    return json({ ok: false, reason, status: res.status }, 502, origin);
  }
  let parsed;
  try { parsed = JSON.parse(text); } catch { return json({ ok: false, reason: 'the AI service sent something unreadable' }, 502, origin); }
  return json({ ok: true, response: parsed }, 200, origin);
}

export function toggleTilde(model) {
  if (typeof model !== 'string' || model === '') return null;
  return model.startsWith('~') ? model.slice(1) : `~${model}`;
}

export function invalidModel(text) {
  let m = '';
  try {
    const j = JSON.parse(text);
    m = String(j?.error?.message || j?.message || '');
  } catch { m = String(text || ''); }
  return /not a valid model|invalid model|unknown model|model not found|no such model/i.test(m);
}

function callModel(env, body) {
  return fetch(PPQ_URL, {
    method: 'POST',
    signal: AbortSignal.timeout(VISION_TIMEOUT_MS),
    headers: {
      'authorization': `Bearer ${env.PPQ_API_KEY}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify(body),
  });
}

const ENTITIES = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  // Recipes are full of these, and a stray &frac12; reads as part of the
  // ingredient name rather than a quantity.
  frac12: '\u00bd', frac14: '\u00bc', frac34: '\u00be', frac13: '\u2153', frac23: '\u2154',
  deg: '\u00b0', middot: '\u00b7', times: '\u00d7', ndash: '\u2013', mdash: '\u2014',
  hellip: '\u2026', rsquo: '\u2019', lsquo: '\u2018', ldquo: '\u201c', rdquo: '\u201d',
  eacute: '\u00e9', egrave: '\u00e8', ccedil: '\u00e7', uuml: '\u00fc', ouml: '\u00f6',
};

export function decodeEntities(s) {
  return s.replace(/&(#x?[0-9a-f]+|[a-z][a-z0-9]*);/gi, (whole, name) => {
    const hit = ENTITIES[name.toLowerCase()];
    if (hit !== undefined) return hit;
    const m = /^#(x?)([0-9a-f]+)$/i.exec(name);
    if (!m) return whole;
    const code = parseInt(m[2], m[1] ? 16 : 10);
    return code > 0 && code < 0x110000 ? String.fromCodePoint(code) : whole;
  });
}

/* Markup to something the text parser can read. Not a general HTML-to-text
 * converter: it only has to leave a recipe's lines on their own lines.
 *
 * <main> or <article> is preferred when present, because a recipe page is
 * mostly not the recipe — nav, related posts, comments, and on a food blog
 * several hundred words about someone's holiday. */
export function readableText(html) {
  let s = String(html || '');
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/<(script|style|noscript|svg|template|iframe)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  s = s.replace(/<(nav|header|footer|aside|form|button|select)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ');

  // Whitespace between tags is page formatting, not content.
  s = s.replace(/>\s+</g, '><');

  const main = /<(article|main)\b[^>]*>([\s\S]*?)<\/\1>/i.exec(s);
  if (main && main[2].length > 400) s = main[2];

  /* Every block boundary becomes a line break, opening and closing alike: a
   * heading that follows a list has no closing tag between it and the last
   * item, and "750ml vegetable stock Method" is not a line the parser can do
   * anything with. Runs of breaks then collapse to one, because blank lines
   * carry no meaning for parseRecipeText — it skips them — and single
   * spacing keeps the result the same whether the page was minified or
   * pretty-printed. */
  s = s.replace(/<\/?(p|div|li|tr|h[1-6]|section|ul|ol|dl|dd|dt|blockquote|article|main|table|figcaption|pre)\b[^>]*>/gi, '\n');
  s = s.replace(/<br\s*\/?>/gi, '\n');
  s = s.replace(/<[^>]+>/g, ' ');

  s = decodeEntities(s);
  s = s.replace(/[ \t\u00a0]+/g, ' ');
  s = s.split('\n').map((line) => line.trim()).join('\n');
  s = s.replace(/\n{2,}/g, '\n').trim();
  if (s.length > MAX_TEXT_CHARS) s = s.slice(0, MAX_TEXT_CHARS);
  return s.length >= 120 ? s : '';
}

function extractJsonLdBlocks(html) {
  const out = [];
  const re = /<script[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html)) !== null) { out.push(m[1].trim()); if (out.length >= 12) break; }
  return out;
}

/* Reads at most MAX_BYTES. A whole page can arrive as one chunk, so a chunk
 * that crosses the cap is truncated and kept — dropping it would throw away
 * the start of the page, which is exactly where the JSON-LD usually lives. */
async function readCapped(res) {
  const reader = res.body?.getReader();
  if (!reader) return await res.text();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const room = MAX_BYTES - total;
    if (value.byteLength >= room) {
      chunks.push(value.subarray(0, room));
      total = MAX_BYTES;
      await reader.cancel();
      break;
    }
    chunks.push(value);
    total += value.byteLength;
  }
  const buf = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) { buf.set(c, at); at += c.byteLength; }
  return new TextDecoder('utf-8', { fatal: false }).decode(buf);
}

export default {
  async fetch(request, env) {
    const reqOrigin = request.headers.get('origin');
    const origin = ALLOWED_ORIGINS.includes(reqOrigin) ? reqOrigin : ALLOWED_ORIGINS[0];

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': origin,
          'access-control-allow-methods': 'GET, POST, OPTIONS',
          'access-control-allow-headers': 'content-type, x-ts, x-sig',
          'access-control-max-age': '86400',
          'vary': 'origin',
        },
      });
    }
    const path = new URL(request.url).pathname.replace(/\/+$/, '');
    if (path === '/image') {
      if (request.method !== 'GET') return json({ ok: false, reason: 'GET only' }, 405, origin);
      return handleImage(request, env, origin);
    }
    if (path === '/vision') {
      if (request.method !== 'POST') return json({ ok: false, reason: 'POST only' }, 405, origin);
      return handleVision(request, env, origin);
    }
    if (request.method !== 'GET') return json({ ok: false, reason: 'GET only' }, 405, origin);

    const target = new URL(request.url).searchParams.get('url');
    if (!target) return json({ ok: false, reason: 'pass ?url=' }, 400, origin);
    const bad = checkTarget(target);
    if (bad) return json({ ok: false, reason: bad }, 400, origin);

    let res;
    try {
      res = await fetch(target, {
        redirect: 'follow',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: {
          'user-agent': UA,
          'accept': 'text/html,application/xhtml+xml',
          'accept-language': 'en-GB,en;q=0.9',
        },
      });
    } catch (e) {
      const timedOut = String(e).toLowerCase().includes('timeout') || e?.name === 'TimeoutError';
      return json({ ok: false, reason: timedOut ? 'the site took too long to answer' : 'could not reach that site' }, 502, origin);
    }

    if (!res.ok) {
      // 403 here is usually a bot wall, which is the case the paste-the-page
      // fallback in the app exists for. Say so plainly.
      const wall = res.status === 403 || res.status === 401 || res.status === 429;
      return json({
        ok: false,
        status: res.status,
        reason: wall ? 'the site refused an automated request' : `the site returned ${res.status}`,
      }, 502, origin);
    }

    const type = res.headers.get('content-type') || '';
    if (!/html|xml|text\/plain/i.test(type)) {
      return json({ ok: false, reason: `that is not a web page (${type.split(';')[0] || 'unknown type'})` }, 415, origin);
    }

    const html = await readCapped(res);
    const blocks = extractJsonLdBlocks(html);

    /* Plenty of pages carry JSON-LD that is all breadcrumbs and no recipe, so
     * the text comes along unless a block actually mentions a Recipe. That is
     * a string test, not parsing — which stays in the app. */
    const likely = blocks.some((b) => /"Recipe"/.test(b));
    const text = likely ? '' : readableText(html);
    if (!blocks.length && !text) {
      return json({ ok: false, reason: 'nothing readable on that page' }, 404, origin);
    }
    const out = { ok: true, url: res.url || target, blocks };
    if (text) out.text = text;
    return json(out, 200, origin);
  },
};
