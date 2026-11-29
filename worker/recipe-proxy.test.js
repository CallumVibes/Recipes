/* Worker tests.  node worker/recipe-proxy.test.js
 *
 * Exercises the handler with a stubbed global fetch, so the SSRF guard, the
 * bot-wall path, the content-type check and the size cap are all covered
 * without deploying anything.
 */
import handler from './recipe-proxy.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra) => {
  if (cond) pass++; else { fail++; console.log(`  FAIL  ${name}${extra ? `\n        ${extra}` : ''}`); }
};
const section = (s) => console.log(`\n${s}`);

const ORIGIN = 'https://callumvibes.github.io';
const call = async (url, init = {}) => {
  const req = new Request(`https://proxy.example/?url=${encodeURIComponent(url)}`,
    { headers: { origin: ORIGIN }, ...init });
  const res = await handler.fetch(req);
  let body = null;
  try { body = await res.json(); } catch {}
  return { status: res.status, body, headers: res.headers };
};
const stub = (fn) => { globalThis.fetch = fn; };
const htmlRes = (body, type = 'text/html; charset=utf-8', status = 200, url = 'https://site.example/r') =>
  new Response(body, { status, headers: { 'content-type': type } , url });

section('request handling');
{
  const res = await handler.fetch(new Request('https://proxy.example/', { method: 'OPTIONS', headers: { origin: ORIGIN } }));
  ok('preflight is answered', res.status === 204);
  ok('preflight echoes the allowed origin', res.headers.get('access-control-allow-origin') === ORIGIN);

  const post = await handler.fetch(new Request('https://proxy.example/?url=https://a.example/', { method: 'POST', headers: { origin: ORIGIN } }));
  ok('POST is refused', post.status === 405);

  const none = await handler.fetch(new Request('https://proxy.example/', { headers: { origin: ORIGIN } }));
  ok('missing url is a 400', none.status === 400);

  const foreign = await handler.fetch(new Request('https://proxy.example/', { headers: { origin: 'https://somewhere.else' } }));
  ok('an unlisted origin gets the default, not its own',
    foreign.headers.get('access-control-allow-origin') === ORIGIN);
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
  ok('no JSON-LD is a 404 with a reason', r.status === 404 && /no schema.org/.test(r.body.reason), JSON.stringify(r.body));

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

console.log(`\n${fail === 0 ? 'PASS' : 'FAIL'} — ${pass} passed, ${fail} failed\n`);
process.exit(fail === 0 ? 0 : 1);
