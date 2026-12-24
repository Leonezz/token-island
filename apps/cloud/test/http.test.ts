/**
 * HTTP-level contract tests: caching (ETag + 304), static pixel fonts, HEAD
 * semantics, 404 shapes and method handling — identical on both runtimes.
 */

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { bearer, postJson, registerUser, request, startTestServer, type TestServer } from './helpers.js';

let server: TestServer;
let apiKey = '';

before(async () => {
  server = await startTestServer();
  const user = await registerUser(server.baseUrl, 'httpuser');
  apiKey = user.apiKey;
});

after(async () => {
  await server.cleanup();
});

test('SVG responses carry a content-hash ETag and honour If-None-Match with 304', async () => {
  const first = await request(server.baseUrl, '/u/httpuser/badge.svg?metric=tokens');
  assert.equal(first.status, 200);
  const etag = first.headers.get('etag');
  assert.ok(etag, 'ETag header missing');
  assert.match(etag, /^"[0-9a-f]{64}"$/);

  const cached = await request(server.baseUrl, '/u/httpuser/badge.svg?metric=tokens', {
    headers: { 'if-none-match': etag },
  });
  assert.equal(cached.status, 304);
  assert.equal(cached.text, '');
  assert.equal(cached.headers.get('etag'), etag);
});

test('HEAD returns headers without a body for HTML, JSON and SVG', async () => {
  for (const path of ['/healthz', '/u/httpuser', '/u/httpuser/badge.svg', '/fonts/Silkscreen-Regular.ttf']) {
    const result = await request(server.baseUrl, path, { method: 'HEAD' });
    assert.equal(result.status, 200, path);
    assert.equal(result.text, '', `${path}: HEAD body must be empty`);
  }
});

test('pixel fonts are served from /fonts/* with the right content type', async () => {
  for (const [file, type] of [
    ['Silkscreen-Regular.ttf', 'font/ttf'],
    ['Silkscreen-Bold.ttf', 'font/ttf'],
    ['VT323-Regular.ttf', 'font/ttf'],
    ['OFL-ofl-silkscreen.txt', 'text/plain'],
  ] as const) {
    const response = await fetch(`${server.baseUrl}/fonts/${file}`);
    assert.equal(response.status, 200, file);
    assert.match(String(response.headers.get('content-type')), new RegExp(type), file);
    assert.match(String(response.headers.get('cache-control')), /public, max-age=3600/, file);
    const bytes = await response.arrayBuffer();
    assert.ok(bytes.byteLength > 1000, `${file}: body looks empty`);
  }
  // Dashboard uses self-contained system/tabular-mono stacks (no external font CDN).
  const dashboard = await request(server.baseUrl, '/u/httpuser');
  assert.match(dashboard.text, /font-variant-numeric:\s*tabular-nums/);
  assert.doesNotMatch(dashboard.text, /fonts\.googleapis\.com/);

  const traversal = await fetch(`${server.baseUrl}/fonts/..%2F..%2Fpackage.json`);
  assert.equal(traversal.status, 404);
});

test('unknown users: 404 HTML page, 404 pixel SVG assets with a NO DATA label', async () => {
  for (const [path, contentType] of [
    ['/u/no-such-user/badge.svg', /image\/svg\+xml/],
    ['/u/no-such-user/chart.svg', /image\/svg\+xml/],
    ['/u/no-such-user/card.svg', /image\/svg\+xml/],
  ] as const) {
    const result = await request(server.baseUrl, path);
    assert.equal(result.status, 404, path);
    assert.match(String(result.headers.get('content-type')), contentType);
    assert.match(result.text, /^<svg /);
    assert.match(result.text, /NO DATA|unknown user/i);
    assert.match(String(result.headers.get('cache-control')), /public, max-age=60/);
  }
  const page = await request(server.baseUrl, '/u/no-such-user');
  assert.equal(page.status, 404);
  assert.match(page.text, /Profile not found/);
});

test('ingest/auth/me round trip survives the shared Web-API handler', async () => {
  const me = await request(server.baseUrl, '/api/v1/me', { headers: bearer(apiKey) });
  assert.equal(me.status, 200);
  assert.equal(me.json.username, 'httpuser');

  const ingest = await postJson(
    server.baseUrl,
    '/api/v1/ingest',
    {
      days: [
        {
          date: new Date().toISOString().slice(0, 10),
          inputTokens: 10,
          outputTokens: 20,
          cacheReadTokens: 30,
          cacheWriteTokens: 40,
          totalTokens: 999,
          costUsd: 0.5,
          messages: 2,
        },
      ],
    },
    bearer(apiKey),
  );
  assert.equal(ingest.status, 200);
  assert.equal(ingest.json.ok, true);

  const badge = await request(server.baseUrl, '/u/httpuser/badge.svg?metric=day');
  assert.equal(badge.status, 200);
});

test('favicon is a bare 204 and unknown API routes are JSON 404s', async () => {
  const favicon = await request(server.baseUrl, '/favicon.ico');
  assert.equal(favicon.status, 204);

  const missing = await request(server.baseUrl, '/api/v1/nope');
  assert.equal(missing.status, 404);
  assert.equal(missing.json.error.code, 'not_found');

  const badPost = await postJson(server.baseUrl, '/api/v1/nope', {});
  assert.equal(badPost.status, 404);
});

test('unsupported methods return 405 with an Allow header', async () => {
  const put = await request(server.baseUrl, '/api/v1/ingest', { method: 'PUT' });
  assert.equal(put.status, 405);
  assert.equal(put.json.error.code, 'method_not_allowed');
  assert.match(String(put.headers.get('allow')), /GET, HEAD, POST/);
});

const production = { 'x-forwarded-host': 'tokens.zhuwenq.cc', 'x-forwarded-proto': 'https' };
const official = 'https://tokens.zhuwenq.cc';

test('only the two canonical product pages opt in to search on the official host', async (t) => {
  const site = await startTestServer({ publicUrl: official, allowRegister: false });
  t.after(() => site.cleanup());
  const get = (path: string) => request(site.baseUrl, path, { headers: production });
  for (const [path, lang] of [['/', 'en'], ['/zh/', 'zh-Hans']] as const) {
    const { status, headers, text } = await get(path);
    assert.equal(status, 200);
    assert.equal(headers.get('content-language'), lang);
    assert.equal(headers.get('x-robots-tag'), null);
    assert.doesNotMatch(String(headers.get('content-security-policy')), /unsafe-inline/);
    assert.ok(text.includes(`<html lang="${lang}">`));
    assert.ok(text.includes(`rel="canonical" href="${official}${path}"`));
    assert.equal(text.includes('google-site-verification'), path === '/');
    const ids = [...text.matchAll(/\sid="([^"]+)"/g)].map(match => match[1]);
    assert.equal(new Set(ids).size, ids.length, 'Demo controls and FAQ anchors must have unique IDs');
    for (const link of text.matchAll(/\shref="#([^"]+)"/g)) assert.ok(ids.includes(link[1]), link[0]);
    for (const [locale, target] of [['en', '/'], ['zh-Hans', '/zh/'], ['x-default', '/']]) {
      assert.ok(text.includes(`hreflang="${locale}" href="${official}${target}"`));
    }
    assert.doesNotMatch(text, /\/u\/demo|\/api\/v1\/register|Demo data missing|\/healthz/);
    assert.match(text, /TokenIsland-[\d.]+-universal\.dmg/);
    assert.match(text, /Sign in with GitHub/);
    assert.match(text, /Unlisted/);
    const metadata = JSON.parse(text.match(/<script type="application\/ld\+json">([^<]+)<\/script>/)![1]!);
    assert.equal(metadata.url, official + path);
    assert.equal(metadata.name, 'Token Island');
    const head = await request(site.baseUrl, path, { method: 'HEAD', headers: production });
    assert.equal(head.status, 200);
    assert.equal(head.text, '');
    assert.equal(head.headers.get('x-robots-tag'), null);
  }
  const robot = await get('/robots.txt');
  assert.deepEqual(robot.text.split('\n').filter(Boolean), [
    'User-agent: *', 'Disallow: /', 'Allow: /$', 'Allow: /zh/$', 'Allow: /landing/',
    'Allow: /favicon.ico$', 'Allow: /sitemap.xml$', 'Sitemap: ' + official + '/sitemap.xml',
  ]);
  const map = await get('/sitemap.xml');
  assert.match(String(map.headers.get('content-type')), /^application\/xml/);
  assert.deepEqual([...map.text.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]), [official + '/', official + '/zh/']);
  assert.equal((map.text.match(/<xhtml:link/g) ?? []).length, 6);
  const redirect = await fetch(site.baseUrl + '/zh', { headers: production, redirect: 'manual' });
  assert.equal(redirect.status, 308);
  assert.equal(redirect.headers.get('location'), '/zh/');
  for (const path of ['/?theme=dark', '/zh/?from=github', '/zh/other', '/u/unknown', '/api/v1/me', '/healthz']) {
    const result = await get(path);
    assert.match(String(result.headers.get('x-robots-tag')), /noindex/, path);
    assert.doesNotMatch(result.text, /google-site-verification/);
  }
  // A Worker preview shares production config but has its own origin.
  for (const path of ['/', '/zh/']) {
    const page = await request(site.baseUrl, path);
    assert.match(String(page.headers.get('x-robots-tag')), /noindex/);
    assert.doesNotMatch(page.text, /google-site-verification/);
  }
  assert.equal((await request(site.baseUrl, '/robots.txt')).text, 'User-agent: *\nDisallow: /\n');
  assert.equal((await request(site.baseUrl, '/sitemap.xml')).status, 404);
});

test('public dashboards and embeds keep working but cannot opt in to indexing', async (t) => {
  const site = await startTestServer({ publicUrl: official, githubClientId: 'test-client' });
  t.after(() => site.cleanup());
  await registerUser(site.baseUrl, 'example-user');
  for (const path of [
    '/u/example-user', '/u/example-user/badge.svg?metric=tokens&theme=auto',
    '/u/example-user/chart.svg?type=heatmap&theme=auto', '/u/example-user/card.svg?theme=auto',
    '/api/v1/u/example-user', '/api/v1/auth/github/config',
  ]) {
    for (const method of ['GET', 'HEAD']) {
      const result = await request(site.baseUrl, path, { headers: production, method });
      assert.equal(result.status, 200, path);
      assert.match(String(result.headers.get('x-robots-tag')), /noindex, nofollow/, path);
      if (method === 'HEAD') assert.equal(result.text, '');
    }
  }
  assert.doesNotMatch((await request(site.baseUrl, '/', { headers: production })).text, /example-user/);
});

test('self-hosts keep setup and search defaults, and site assets have matching content types', async () => {
  for (const path of ['/', '/zh/', '/sitemap.xml', '/robots.txt', '/u/httpuser']) {
    const result = await request(server.baseUrl, path, { headers: production });
    assert.match(String(result.headers.get('x-robots-tag')), /noindex/);
    if (path === '/') assert.match(result.text, /\/api\/v1\/register/);
    if (path === '/robots.txt') assert.equal(result.text, 'User-agent: *\nDisallow: /\n');
    if (path === '/sitemap.xml' || path === '/zh/') assert.equal(result.status, 404);
  }
  for (const [file, type] of [
    ['site.css', 'text/css'], ['site.js', 'text/javascript'], ['sample.js', 'text/javascript'],
    ['island.png', 'image/png'], ['preview.png', 'image/png'], ['icon.png', 'image/png'],
    ['tokens.svg', 'image/svg+xml'], ['card.svg', 'image/svg+xml'], ['chart-heatmap.svg', 'image/svg+xml'],
  ] as const) {
    const asset = await fetch(server.baseUrl + '/landing/' + file);
    assert.equal(asset.status, 200, file);
    assert.ok(asset.headers.get('content-type')?.startsWith(type), file);
    assert.match(String(asset.headers.get('x-robots-tag')), /noindex/);
    assert.ok((await asset.arrayBuffer()).byteLength > 0);
  }
  assert.equal((await request(server.baseUrl, '/landing/..%2Ffonts%2FVT323-Regular.ttf')).status, 404);
});
