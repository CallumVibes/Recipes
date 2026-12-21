/* Worker tests.  node worker/recipe-proxy.test.js
 *
 * Exercises the handler with a stubbed global fetch, so the SSRF guard, the
 * bot-wall path, the content-type check and the size cap are all covered
 * without deploying anything.
 */
import handler from './recipe-proxy.js';
import { readableText, decodeEntities } from './recipe-proxy.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) pass++; else { fail++; console.log(`  FAIL  ${name}${extra ? `\n        ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

const ORIGIN = 'https://callumvibes.github.io';

/* The custom domain. Its own test because this is the failure that looks
 * like a broken proxy: the worker answers perfectly, the browser drops the
 * response for want of a CORS header, and the app says import failed. */
const LIVE_ORIGIN = 'https://recipelist.net';

const call = async (url, init = {}, env) => {
  const req = new Request(`https://proxy.example/?url=${encodeURIComponent(url)}`,
    { headers: { origin: ORIGIN }, ...init });
  const res = await handler.fetch(req, env);
  let body = null;
  try { body = await res.json(); } catch {}
  return { status: res.status, body, headers: res.headers };
};
const stub = (fn) => { globalThis.fetch = fn; };
const htmlRes = (body, type = 'text/html; charset=utf-8', status = 200, url = 'https://site.example/r') =>
  new Response(body, { status, headers: { 'content-type': type } , url });

section('request handling');
{
  const res = await handler.fetch(new Request('https://proxy.example/', { method: 'OPTIONS', headers: { origin: ORIGIN } }), {});
  ok('preflight is answered', res.status === 204);
  ok('preflight echoes the allowed origin', res.headers.get('access-control-allow-origin') === ORIGIN);

  const post = await handler.fetch(new Request('https://proxy.example/?url=https://a.example/', { method: 'POST', headers: { origin: ORIGIN } }), {});
  ok('POST is refused', post.status === 405);

  const none = await handler.fetch(new Request('https://proxy.example/', { headers: { origin: ORIGIN } }), {});
  ok('missing url is a 400', none.status === 400);

  /* The live site. If this one ever fails, every import in the app fails
   * with it, and the app has no way to tell you why — the worker's answer is
   * correct and the browser discards it. */
  const live = await handler.fetch(new Request('https://proxy.example/', { method: 'OPTIONS', headers: { origin: LIVE_ORIGIN } }), {});
  ok('the live domain is allowed', live.headers.get('access-control-allow-origin') === LIVE_ORIGIN);

  const www = await handler.fetch(new Request('https://proxy.example/', { method: 'OPTIONS', headers: { origin: 'https://www.recipelist.net' } }), {});
  ok('and so is www', www.headers.get('access-control-allow-origin') === 'https://www.recipelist.net');

  const foreign = await handler.fetch(new Request('https://proxy.example/', { headers: { origin: 'https://somewhere.else' } }), {});
  /* The property is that an unlisted origin is never echoed back — echoing
   * it would hand CORS access to any site that asked. Which of the allowed
   * origins it falls back to is an ordering detail, and pinning that detail
   * broke this test the moment the custom domain went to the front. */
  ok('an unlisted origin is never echoed back',
    foreign.headers.get('access-control-allow-origin') !== 'https://somewhere.else');
  ok('it gets an allowed origin instead',
    [LIVE_ORIGIN, 'https://www.recipelist.net', ORIGIN, 'http://localhost:8080']
      .includes(foreign.headers.get('access-control-allow-origin')));
}

section('target checks (SSRF guard)');
{
  for (const [target, why] of [
    ['http://localhost:8080/admin', 'localhost'],
    ['http://127.0.0.1/', 'loopback v4'],
    ['http://192.168.1.1/', 'private 192.168'],
    ['http://10.0.0.5/', 'private 10.x'],
    ['http://172.16.0.1/', 'private 172.16'],
    ['http://169.254.169.254/latest/meta-data/', 'link-local metadata'],
    ['file:///etc/passwd', 'file scheme'],
    ['ftp://site.example/x', 'ftp scheme'],
    ['http://intranet/', 'no dot in hostname'],
    ['not a url at all', 'unparseable'],
  ]) {
    const r = await call(target);
    ok(`refuses ${why}`, r.status === 400 && r.body?.ok === false, `got ${r.status} ${JSON.stringify(r.body)}`);
  }
  ok('172.32 is public and allowed through to fetch', await (async () => {
    stub(async () => htmlRes('<html></html>'));
    const r = await call('http://172.32.0.1/');
    return r.status !== 400;
  })());
}

section('happy path');
{
  const ld = '{"@type":"Recipe","name":"Soup"}';
  stub(async () => htmlRes(
    `<html><head><script type="application/ld+json">${ld}</script>` +
    `<script type="application/ld+json">{"@type":"BreadcrumbList"}</script></head><body>x</body></html>`));
  const r = await call('https://site.example/soup');
  ok('200', r.status === 200, JSON.stringify(r.body));
  ok('ok flag', r.body?.ok === true);
  ok('both blocks returned', r.body?.blocks?.length === 2);
  ok('block content is the raw JSON', r.body.blocks[0] === ld);
  ok('CORS header present', r.headers.get('access-control-allow-origin') === ORIGIN);
}

section('failure paths');
{
  stub(async () => htmlRes('<html><body>no structured data</body></html>'));
  let r = await call('https://site.example/x');
  // Too little text to be worth parsing either; a page with real text on it
  // falls back to that instead, which is covered further down.
  ok('nothing usable on the page is a 404 with a reason',
    r.status === 404 && /nothing readable/.test(r.body.reason), JSON.stringify(r.body));

  stub(async () => htmlRes('{}', 'application/json'));
  r = await call('https://site.example/x.json');
  ok('non-HTML is refused', r.status === 415 && /not a web page/.test(r.body.reason), JSON.stringify(r.body));

  stub(async () => htmlRes('forbidden', 'text/html', 403));
  r = await call('https://site.example/walled');
  ok('403 is reported as a bot wall', r.status === 502 && /refused an automated request/.test(r.body.reason), JSON.stringify(r.body));

  stub(async () => htmlRes('gone', 'text/html', 404));
  r = await call('https://site.example/missing');
  ok('other statuses are passed through in the reason', /returned 404/.test(r.body.reason), JSON.stringify(r.body));

  stub(async () => { const e = new Error('The operation timed out'); e.name = 'TimeoutError'; throw e; });
  r = await call('https://site.example/slow');
  ok('timeout has its own message', r.status === 502 && /took too long/.test(r.body.reason), JSON.stringify(r.body));

  stub(async () => { throw new Error('getaddrinfo ENOTFOUND'); });
  r = await call('https://nope.example/');
  ok('unreachable site', r.status === 502 && /could not reach/.test(r.body.reason), JSON.stringify(r.body));
}

section('size cap');
{
  // 4 MB of filler with the recipe at the very start: must still be found,
  // and the read must stop rather than buffering the lot.
  const head = '<script type="application/ld+json">{"@type":"Recipe","name":"Early"}</script>';
  stub(async () => htmlRes(head + 'x'.repeat(4_000_000)));
  const r = await call('https://site.example/huge');
  ok('recipe at the start of an oversized page is found', r.status === 200 && r.body.blocks.length === 1,
    `${r.status} ${JSON.stringify(r.body).slice(0, 120)}`);
}

section('block count cap');
{
  const many = Array.from({ length: 20 }, (_, i) =>
    `<script type="application/ld+json">{"@type":"Thing","n":${i}}</script>`).join('');
  stub(async () => htmlRes(many));
  const r = await call('https://site.example/many');
  ok('stops at twelve blocks', r.body?.blocks?.length === 12, String(r.body?.blocks?.length));
}

section('the vision route');
{
  const { signRequest } = await import('../vision.js');
  const SECRET = 'f'.repeat(64);
  const BODY = JSON.stringify({ model: 'm', messages: [{ role: 'user', content: 'x' }] });
  const post = async (env, { body = BODY, ts, sig, path = '/vision', method = 'POST' } = {}) => {
    const headers = { origin: ORIGIN, 'content-type': 'application/json' };
    if (ts !== undefined) headers['x-ts'] = String(ts);
    if (sig !== undefined) headers['x-sig'] = sig;
    const res = await handler.fetch(
      new Request(`https://proxy.example${path}`, { method, headers, body: method === 'POST' ? body : undefined }), env);
    let out = null; try { out = await res.json(); } catch {}
    return { status: res.status, body: out, headers: res.headers };
  };
  const signed = async (env, body = BODY) => {
    const ts = Math.floor(Date.now() / 1000);
    return post(env, { body, ts, sig: await signRequest(SECRET, ts, body) });
  };
  const upstreamOk = () => stub(async () => new Response(
    JSON.stringify({ choices: [{ message: { content: '{"@type":"Recipe","name":"Dal"}' } }] }),
    { status: 200, headers: { 'content-type': 'application/json' } }));

  let r = await post({});
  ok('no key configured is a clear 501', r.status === 501 && /no AI key/.test(r.body.reason), JSON.stringify(r.body));

  r = await post({ PPQ_API_KEY: 'sk-x' }, { method: 'GET' });
  ok('GET on /vision is refused', r.status === 405);

  // Unauthenticated when no AUTH_SECRET is configured — deliberate, so it can
  // be stood up before the household secret is pasted in.
  upstreamOk();
  r = await post({ PPQ_API_KEY: 'sk-x' });
  ok('runs open when AUTH_SECRET is unset', r.status === 200 && r.body.ok === true, JSON.stringify(r.body));

  const env = { PPQ_API_KEY: 'sk-x', AUTH_SECRET: SECRET };
  r = await post(env);
  ok('an unsigned request is refused once locked', r.status === 401, JSON.stringify(r.body));
  r = await post(env, { ts: Math.floor(Date.now() / 1000), sig: 'de'.repeat(32) });
  ok('a wrong signature is refused', r.status === 401);
  r = await post(env, { ts: Math.floor(Date.now() / 1000) - 4000, sig: 'de'.repeat(32) });
  ok('a stale timestamp is refused', r.status === 401 && /too old/.test(r.body.reason), JSON.stringify(r.body));

  upstreamOk();
  r = await signed(env);
  ok('a correctly signed request goes through', r.status === 200 && r.body.ok === true, JSON.stringify(r.body));
  ok('the model reply is passed back', r.body.response.choices[0].message.content.includes('Dal'));
  ok('the reply is not cached', r.headers.get('cache-control') === 'no-store');

  // Signature covers the body: swapping it after signing must fail.
  const ts = Math.floor(Date.now() / 1000);
  const sig = await signRequest(SECRET, ts, BODY);
  r = await post(env, { ts, sig, body: JSON.stringify({ model: 'expensive', messages: [] }) });
  ok('a tampered body is refused', r.status === 401);

  // The key must never leave the worker.
  let seen = null;
  stub(async (url, init) => { seen = { url, init }; return new Response('{"choices":[]}', { status: 200, headers: { 'content-type': 'application/json' } }); });
  await signed(env);
  ok('calls PayPerQ', String(seen.url).includes('api.ppq.ai'));
  ok('sends the key as a bearer token', seen.init.headers.authorization === 'Bearer sk-x');
  ok('the key is never in the response', !JSON.stringify(r.body || {}).includes('sk-x'));

  // PPQ_MODEL overrides whatever the device asked for.
  stub(async (url, init) => { seen = { url, init }; return new Response('{"choices":[]}', { status: 200, headers: { 'content-type': 'application/json' } }); });
  await signed({ ...env, PPQ_MODEL: 'pinned/model' });
  ok('a pinned model overrides the request', JSON.parse(seen.init.body).model === 'pinned/model');

  // Upstream failures become readable reasons.
  for (const [status, re] of [[401, /key was rejected/], [402, /balance is empty/], [500, /returned 500 \u2014 upstream/]]) {
    stub(async () => new Response('{"error":{"message":"upstream"}}', { status, headers: { 'content-type': 'application/json' } }));
    const f = await signed(env);
    ok(`upstream ${status} is explained`, f.status === 502 && re.test(f.body.reason), JSON.stringify(f.body));
  }
  stub(async () => { const e = new Error('timed out'); e.name = 'TimeoutError'; throw e; });
  r = await signed(env);
  ok('a slow model is explained', r.status === 502 && /took too long/.test(r.body.reason), JSON.stringify(r.body));

  stub(async () => new Response('not json', { status: 200, headers: { 'content-type': 'application/json' } }));
  r = await signed(env);
  ok('an unreadable upstream reply is caught', r.status === 502);

  r = await post(env, { body: 'x'.repeat(7_000_000) });
  ok('an oversized image is refused before anything else', r.status === 413, JSON.stringify(r.body));

  upstreamOk();
  const tsb = Math.floor(Date.now() / 1000);
  r = await post(env, { body: 'not json', ts: tsb, sig: await signRequest(SECRET, tsb, 'not json') });
  ok('a signed but malformed body is a 400', r.status === 400);

  // The URL route must still work with an env present.
  stub(async () => htmlRes('<script type="application/ld+json">{"@type":"Recipe","name":"S"}</script>'));
  const g = await call('https://site.example/x', {}, env);
  ok('the page route is unaffected', g.status === 200 && g.body.ok === true, JSON.stringify(g.body));
}

section('the two spellings of a model id');
{
  const env = { PPQ_API_KEY: 'sk-x' };
  const send = async (model) => {
    const body = JSON.stringify({ model, messages: [{ role: 'user', content: 'x' }] });
    const res = await handler.fetch(new Request('https://proxy.example/vision', {
      method: 'POST', headers: { origin: ORIGIN, 'content-type': 'application/json' }, body,
    }), env);
    let out = null; try { out = await res.json(); } catch {}
    return { status: res.status, body: out };
  };
  const invalid = (m) => new Response(
    JSON.stringify({ error: { message: `${m} is not a valid model ID` } }),
    { status: 400, headers: { 'content-type': 'application/json' } });
  const answer = () => new Response(
    JSON.stringify({ choices: [{ message: { content: '{"title":"Dal"}' } }] }),
    { status: 200, headers: { 'content-type': 'application/json' } });

  // Rejected without the tilde, accepted with it.
  let asked = [];
  stub(async (_url, init) => {
    const m = JSON.parse(init.body).model;
    asked.push(m);
    return m.startsWith('~') ? answer() : invalid(m);
  });
  let r = await send('deepseek/x');
  ok('a tilde-only id is retried with the tilde', r.status === 200 && r.body.ok === true,
    JSON.stringify({ asked, body: r.body }));
  ok('and only the two spellings are tried', asked.join() === 'deepseek/x,~deepseek/x', asked.join());

  // And the other way round.
  asked = [];
  stub(async (_url, init) => {
    const m = JSON.parse(init.body).model;
    asked.push(m);
    return m.startsWith('~') ? invalid(m) : answer();
  });
  r = await send('~qwen/y');
  ok('a stray tilde is retried without it', r.status === 200 && r.body.ok === true, JSON.stringify(r.body));
  ok('the model sent on is the one that worked', asked.join() === '~qwen/y,qwen/y', asked.join());

  // A model that is wrong both ways reports the real reason, not a retry artefact.
  asked = [];
  stub(async (_url, init) => { asked.push(JSON.parse(init.body).model); return invalid('nope/z'); });
  r = await send('nope/z');
  ok('a genuinely unknown model still reports itself',
    r.status === 502 && /not a valid model/.test(r.body.reason), JSON.stringify(r.body));
  ok('it does not retry forever', asked.length === 2, String(asked.length));

  // Any other failure must not be retried: a second call costs money and the
  // answer would be the same.
  asked = [];
  stub(async (_url, init) => {
    asked.push(JSON.parse(init.body).model);
    return new Response(JSON.stringify({ error: { message: 'insufficient balance' } }),
      { status: 402, headers: { 'content-type': 'application/json' } });
  });
  r = await send('qwen/y');
  ok('an empty balance is not retried', asked.length === 1, String(asked.length));
  ok('and is still reported plainly', /balance is empty/.test(r.body.reason), JSON.stringify(r.body));
}

section('falling back to the page text');
{
  const page = (body, type = 'text/html') => stub(async () => new Response(body,
    { status: 200, headers: { 'content-type': type } }));
  const get = async (url = 'https://example.com/r') => {
    const res = await handler.fetch(
      new Request(`https://proxy.example/?url=${encodeURIComponent(url)}`, { headers: { origin: ORIGIN } }), {});
    let out = null; try { out = await res.json(); } catch {}
    return { status: res.status, body: out };
  };

  const RECIPE_LD = '<script type="application/ld+json">{"@type":"Recipe","name":"Dal"}<\/script>';
  const BREADCRUMB_LD = '<script type="application/ld+json">{"@type":"BreadcrumbList"}<\/script>';
  const BODY = `<h1>Pea soup</h1><ul><li>1 onion</li><li>200g peas</li></ul>
    <p>Soften the onion.</p><p>Add the peas and simmer.</p>
    <p>${'Long enough to be worth parsing. '.repeat(6)}</p>`;

  page(`<html><body>${RECIPE_LD}${BODY}</body></html>`);
  let r = await get();
  ok('a real recipe block is enough on its own', r.body.ok && r.body.blocks.length === 1);
  ok('and the page text is not sent as well', r.body.text === undefined,
    'the whole point of the json-ld route is a small response');

  page(`<html><body>${BREADCRUMB_LD}${BODY}</body></html>`);
  r = await get();
  ok('json-ld with no Recipe in it still sends the text', r.body.ok && typeof r.body.text === 'string');
  ok('and keeps the blocks, so the app decides', r.body.blocks.length === 1);

  page(`<html><body>${BODY}</body></html>`);
  r = await get();
  ok('no structured data at all sends the text', r.body.ok && r.body.blocks.length === 0);
  ok('list items are single-spaced, so the parser keeps them together',
    r.body.text.includes('1 onion\n200g peas'), JSON.stringify(r.body.text));

  page('<html><body><p>Hi</p></body></html>');
  r = await get();
  ok('a page with nothing on it is a 404, not an empty success', r.status === 404, JSON.stringify(r.body));
}

section('html to something the parser can read');
{
  ok('scripts and styles go entirely',
    !/alert|color:/.test(readableText('<script>alert(1)</script><style>a{color:red}</style>' + 'x'.repeat(200))));
  ok('so does the furniture around the recipe',
    !/Sign up|Copyright/.test(readableText(
      `<nav>Sign up</nav><p>${'Real content here. '.repeat(10)}</p><footer>Copyright</footer>`)));

  const withArticle = readableText(
    `<div>${'Sidebar waffle. '.repeat(40)}</div><article>${'The actual recipe. '.repeat(40)}</article>`);
  ok('an <article> wins when the page has one',
    withArticle.includes('The actual recipe') && !withArticle.includes('Sidebar waffle'));
  ok('but a tiny <article> is ignored',
    readableText(`<article>Ad</article><p>${'The real page. '.repeat(40)}</p>`).includes('The real page'));

  ok('<br> breaks a line', readableText(`1 onion<br>200g peas<br>${'and more text. '.repeat(20)}`)
    .startsWith('1 onion\n200g peas'));
  ok('entities are decoded', decodeEntities('salt &amp; pepper &#189; tsp') === 'salt & pepper ½ tsp');
  ok('a named entity with a digit in it decodes too',
    decodeEntities('1&frac12; tsp cumin') === '1½ tsp cumin',
    'the quantity is unreadable otherwise');

  ok('a heading straight after a list is not glued to the last item',
    readableText(`<ul><li>750ml stock</li></ul><h2>Method</h2><p>${'Soften the onion. '.repeat(20)}</p>`)
      .includes('750ml stock\nMethod'));
  ok('line breaks never double up',
    !/\n\n/.test(readableText(`<p>a</p>\n\n<p>b</p><ul>\n<li>c</li>\n<li>d</li>\n</ul>${'<p>padding here. </p>'.repeat(20)}`)));
  ok('a bare ampersand survives', decodeEntities('salt & pepper') === 'salt & pepper');
  ok('an unknown entity is left alone', decodeEntities('&zzz;') === '&zzz;');
  ok('nbsp becomes a space', decodeEntities('1&nbsp;onion') === '1 onion');

  ok('a page with nothing to read gives nothing', readableText('<p>Hi</p>') === '');
  ok('and so does an empty one', readableText('') === '' && readableText(null) === '');

  const long = readableText('<p>' + 'word '.repeat(20000) + '</p>');
  ok('a huge page is capped', long.length <= 24000, String(long.length));
}

section('fetching a recipe photograph');
{
  const PIXEL = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const img = (type = 'image/jpeg', body = PIXEL, status = 200, headers = {}) =>
    stub(async () => new Response(body, { status, headers: { 'content-type': type, ...headers } }));
  const get = async (url = 'https://cdn.example.com/soup.jpg', env = {}, extra = {}) => {
    const res = await handler.fetch(new Request(
      `https://proxy.example/image?url=${encodeURIComponent(url)}`,
      { headers: { origin: ORIGIN, ...extra } }), env);
    const type = res.headers.get('content-type') || '';
    let body = null;
    if (type.startsWith('image/')) body = new Uint8Array(await res.arrayBuffer());
    else { try { body = await res.json(); } catch {} }
    return { status: res.status, type, body, cors: res.headers.get('access-control-allow-origin') };
  };

  img();
  let r = await get();
  ok('an image comes back as bytes', r.status === 200 && r.body instanceof Uint8Array, JSON.stringify(r.body));
  ok('with its own content type', r.type === 'image/jpeg', r.type);
  ok('and CORS, or the canvas is tainted and this was all pointless',
    r.cors === ORIGIN || r.cors === '*', String(r.cors));
  ok('the bytes are unchanged', r.body.length === PIXEL.length && r.body[0] === 0xff);

  img('image/webp'); ok('webp is allowed', (await get()).status === 200);
  img('image/png'); ok('png too', (await get()).status === 200);

  /* The whole point is to hand bytes to a canvas. Anything that is not an
   * image is either a mistake or someone using this as an open proxy. */
  img('text/html');
  r = await get();
  ok('html is refused', r.status === 415 && /not a picture/.test(r.body.reason), JSON.stringify(r.body));
  img('application/json');
  ok('so is json', (await get()).status === 415);

  img('image/jpeg', PIXEL, 404);
  r = await get();
  ok('an upstream 404 is reported, not passed off as a picture',
    r.status === 502 && /404/.test(r.body.reason), JSON.stringify(r.body));

  img('image/jpeg', PIXEL, 200, { 'content-length': '99000000' });
  r = await get();
  ok('an oversized picture is refused on content-length',
    r.status === 413 && /too large/.test(r.body.reason), JSON.stringify(r.body));

  // content-length is optional and can lie, so the read is capped as well.
  img('image/jpeg', new Uint8Array(9_000_000));
  ok('and refused again when it lies about its size', (await get()).status === 413);

  // The SSRF guard from the page route has to cover this one too.
  img();
  ok('a local address is refused', (await get('http://127.0.0.1/x.jpg')).status === 400);
  ok('so is a private range', (await get('http://192.168.1.1/x.jpg')).status === 400);

  r = await get('https://cdn.example.com/a.jpg', {});
  ok('no url at all is a 400', (await (async () => {
    const res = await handler.fetch(new Request('https://proxy.example/image', { headers: { origin: ORIGIN } }), {});
    return { status: res.status };
  })()).status === 400);

  // Signed like /vision: this one moves real bytes.
  img();
  r = await get('https://cdn.example.com/soup.jpg', { AUTH_SECRET: 'sek' });
  ok('an unsigned request is refused when the proxy is locked',
    r.status === 403 && /one household/.test(r.body.reason), JSON.stringify(r.body));

  const url = 'https://cdn.example.com/soup.jpg';
  const ts = String(Math.floor(Date.now() / 1000));
  const { signRequest: sign } = await import('../vision.js');
  const sig = await sign('sek', ts, url);
  img();
  r = await get(url, { AUTH_SECRET: 'sek' }, { 'x-ts': ts, 'x-sig': sig });
  ok('a correctly signed one gets through', r.status === 200, JSON.stringify(r.body));
  img();
  r = await get(url, { AUTH_SECRET: 'sek' }, { 'x-ts': ts, 'x-sig': 'deadbeef' });
  ok('a wrong signature does not', r.status === 403);

  ok('POST is refused', (await (async () => {
    const res = await handler.fetch(new Request(`https://proxy.example/image?url=${encodeURIComponent(url)}`,
      { method: 'POST', headers: { origin: ORIGIN } }), {});
    return { status: res.status };
  })()).status === 405);
}

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
