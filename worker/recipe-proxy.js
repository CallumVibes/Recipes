/* Recipe import proxy — a single-file Cloudflare Worker.
 *
 * The browser cannot fetch a recipe page itself: CORS. This is the smallest
 * thing that fixes that. It is deliberately dumb — it does not understand
 * recipes. It fetches the page, pulls out the <script type="application/ld+json">
 * blocks, and returns those. All parsing stays client-side in importer.js, so
 * there is one implementation of it and nothing here to keep in step.
 *
 * Returning only the JSON-LD blocks rather than the page does three things:
 * the response is a few KB instead of a megabyte, which matters on the kitchen
 * wifi; the worker is close to useless as a general-purpose open proxy; and it
 * never holds anything of yours — recipes are encrypted client-side and this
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
 *   4xx/5xx {"ok":false,"reason":"..."}
 */

const ALLOWED_ORIGINS = [
  'https://callumvibes.github.io',
  'http://localhost:8080',
];

const MAX_BYTES = 3_000_000;        // stop reading a page after this
const FETCH_TIMEOUT_MS = 10_000;
const UA = 'Mozilla/5.0 (Linux; Android 11) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120 Mobile Safari/537.36';

const json = (body, status, origin) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'access-control-allow-origin': origin || ALLOWED_ORIGINS[0],
      'cache-control': 'public, max-age=3600',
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
  async fetch(request) {
    const reqOrigin = request.headers.get('origin');
    const origin = ALLOWED_ORIGINS.includes(reqOrigin) ? reqOrigin : ALLOWED_ORIGINS[0];

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': origin,
          'access-control-allow-methods': 'GET, OPTIONS',
          'access-control-max-age': '86400',
          'vary': 'origin',
        },
      });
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
    if (!blocks.length) return json({ ok: false, reason: 'no schema.org recipe data on that page' }, 404, origin);
    return json({ ok: true, url: res.url || target, blocks }, 200, origin);
  },
};
