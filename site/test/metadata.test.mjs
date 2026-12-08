// Search and share metadata across the generated pages: one address per page, unique titles,
// complete link previews and icons that every browser and home screen can fetch.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve, join } from 'node:path';
import { sections } from '../scripts/prepare-public.mjs';
import { pageLastModified } from '../scripts/discovery.mjs';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const config = JSON.parse(await readFile(join(root, 'config.json'), 'utf8'));
const published = new Set(JSON.parse(await readFile(join(root, 'public-files.json'), 'utf8')));
const routes = ['', ...sections];
const pages = await Promise.all(routes.map(async route => ({ route, html: await readFile(join(root, route, 'index.html'), 'utf8') })));
const notFound = await readFile(join(root, '404.html'), 'utf8');
const head = html => html.slice(0, html.indexOf('</head>'));
const meta = (html, key) => [...head(html).matchAll(/<meta (?:name|property)="([^"]+)" content="([^"]*)">/g)].filter(m => m[1] === key).map(m => m[2]);
const links = (html, rel) => [...head(html).matchAll(/<link rel="([^"]+)" href="([^"]+)"[^>]*>/g)].filter(m => m[1] === rel).map(m => m[2]);
const pageURL = route => new URL(route ? `/${route}/` : '/', config.siteURL).href;

test('each page has one canonical address that its share tags, structured data and the sitemap agree on', async () => {
  const sitemap = await readFile(join(root, 'sitemap.xml'), 'utf8');
  const entries = [...sitemap.matchAll(/<url><loc>([^<]+)<\/loc><lastmod>([^<]+)<\/lastmod><\/url>/g)].map(([, loc, lastmod]) => ({ loc, lastmod }));
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
  assert.equal(entries.length, routes.length, 'every sitemap URL must include a <lastmod> tag');
  assert.equal(locs.length, routes.length);
  assert.deepEqual(locs.sort(), routes.map(pageURL).sort());
  const byLoc = new Map(entries.map(entry => [entry.loc, entry.lastmod]));
  for (const { route, html } of pages) {
    const url = pageURL(route);
    const lastmod = byLoc.get(url);
    assert.match(lastmod ?? '', /^\d{4}-\d{2}-\d{2}$/, `${route} lastmod must be YYYY-MM-DD`);
    assert.equal(new Date(`${lastmod}T00:00:00Z`).toISOString().slice(0, 10), lastmod, `${route} lastmod must be a valid calendar date`);
    assert.equal(lastmod, pageLastModified[route], `${route} lastmod must match pageLastModified`);
    assert.deepEqual(links(html, 'canonical'), [url], route);
    assert.deepEqual(meta(html, 'og:url'), [url], route);
    const data = JSON.parse(html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1]);
    const webPage = data['@graph'].find(node => node['@type'] === 'WebPage');
    assert.equal(webPage.url, url, route);
    if (webPage.dateModified) assert.equal(lastmod, webPage.dateModified, `${route} sitemap lastmod must match WebPage.dateModified`);
    assert.equal(meta(html, 'robots').length, 0, `${route} must stay indexable`);
  }
  assert.deepEqual(links(notFound, 'canonical'), []);
  assert.deepEqual(meta(notFound, 'robots'), ['noindex']);
  const robots = await readFile(join(root, 'robots.txt'), 'utf8');
  assert.match(robots, new RegExp(`^Sitemap: ${new URL('/sitemap.xml', config.siteURL).href}$`, 'm'));
  const disallowed = [...robots.matchAll(/^Disallow: (\S*)$/gm)].map(m => m[1]);
  assert.deepEqual(disallowed, ['/editor/', '/api/']);
});

test('titles and descriptions are unique, present and short enough to show in full', () => {
  const titles = pages.map(({ html }) => html.match(/<title>([^<]+)<\/title>/)[1]);
  const descriptions = pages.map(({ html }) => meta(html, 'description')[0]);
  assert.equal(new Set(titles).size, pages.length, 'duplicate page title');
  assert.equal(new Set(descriptions).size, pages.length, 'duplicate page description');
  for (const [i, { route, html }] of pages.entries()) {
    assert.ok(titles[i].includes('Arya') && titles[i].length <= 60, `${route} title: ${titles[i]}`);
    assert.ok(descriptions[i].length >= 50 && descriptions[i].length <= 160, `${route} description length ${descriptions[i].length}`);
    assert.deepEqual(meta(html, 'og:title'), [titles[i]], route);
    assert.deepEqual(meta(html, 'og:description'), [descriptions[i]], route);
    assert.deepEqual(meta(html, 'twitter:title'), meta(html, 'og:title'), route);
    assert.deepEqual(meta(html, 'twitter:description'), meta(html, 'og:description'), route);
  }
});

test('every page shares a large preview image that the deploy publishes', () => {
  for (const { route, html } of pages) {
    const [image] = meta(html, 'og:image');
    assert.ok(image?.startsWith(`${config.siteURL}/`), route);
    assert.ok(published.has(new URL(image).pathname.slice(1)), `${route} preview image is not published`);
    assert.deepEqual(meta(html, 'twitter:image'), [image], route);
    assert.deepEqual(meta(html, 'twitter:card'), ['summary_large_image'], route);
    for (const key of ['og:image:alt', 'twitter:image:alt', 'og:image:width', 'og:image:height', 'og:site_name', 'og:type', 'og:locale']) assert.equal(meta(html, key).length, 1, `${route} ${key}`);
  }
});

test('every icon a page links is published, and /favicon.ico exists for clients that only ask for that', () => {
  for (const html of [...pages.map(page => page.html), notFound]) {
    const icons = [...links(html, 'icon'), ...links(html, 'apple-touch-icon')];
    assert.ok(icons.includes('/favicon.ico'));
    assert.ok(icons.includes('/assets/brand/apple-touch-icon.png'));
    for (const href of icons) assert.ok(published.has(href.slice(1)), `${href} is not in public-files.json`);
  }
});

test('favicon.ico holds 16, 32 and 48 pixel PNG images', async () => {
  const ico = await readFile(join(root, 'favicon.ico'));
  assert.equal(ico.readUInt16LE(0), 0); assert.equal(ico.readUInt16LE(2), 1);
  const sizes = [];
  for (let i = 0; i < ico.readUInt16LE(4); i++) {
    const entry = 6 + 16 * i, size = ico.readUInt8(entry), length = ico.readUInt32LE(entry + 8), offset = ico.readUInt32LE(entry + 12);
    const png = ico.subarray(offset, offset + length);
    assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(png.readUInt32BE(16), size); assert.equal(png.readUInt32BE(20), size);
    sizes.push(size);
  }
  assert.deepEqual(sizes, [16, 32, 48]);
});

test('the home screen icon is a 180 pixel opaque PNG, so iOS does not fill its corners with black', async () => {
  const png = await readFile(join(root, 'assets/brand/apple-touch-icon.png'));
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(16), 180); assert.equal(png.readUInt32BE(20), 180);
  // IHDR colour type 2 is RGB without alpha.
  assert.equal(png.readUInt8(25), 2);
  assert.ok(!png.includes(Buffer.from('tRNS')), 'a transparency chunk would add alpha back');
});

test('every page links site.webmanifest, which is published and declares verified icons', async () => {
  assert.ok(published.has('site.webmanifest'), 'site.webmanifest must be in public-files.json');
  for (const html of [...pages.map(page => page.html), notFound]) {
    assert.deepEqual(links(html, 'manifest'), ['/site.webmanifest']);
    assert.deepEqual(meta(html, 'viewport'), ['width=device-width, initial-scale=1, viewport-fit=cover']);
  }
  const manifest = JSON.parse(await readFile(join(root, 'site.webmanifest'), 'utf8'));
  assert.equal(manifest.id, '/');
  assert.equal(manifest.name, config.brand);
  assert.equal(manifest.short_name, config.brand);
  assert.equal(manifest.lang, 'en');
  assert.equal(manifest.dir, 'ltr');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.display, 'browser');
  assert.equal(manifest.theme_color, '#151615');
  assert.equal(manifest.background_color, '#151615');
  assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
  for (const icon of manifest.icons) {
    assert.ok(icon.src.startsWith('/'), icon.src);
    assert.equal(icon.purpose, 'any', icon.src);
    assert.ok(published.has(icon.src.slice(1)), `${icon.src} must be in public-files.json`);
    const bytes = await readFile(join(root, icon.src.slice(1)));
    if (icon.type === 'image/png') {
      const [width, height] = icon.sizes.split('x').map(Number);
      assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      assert.equal(bytes.readUInt32BE(16), width);
      assert.equal(bytes.readUInt32BE(20), height);
    }
  }
});
