import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath, symlink, access } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { preparePublicOutput, sections } from '../scripts/prepare-public.mjs'

async function fixture(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'arya-public-package-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const repo = join(root, 'repo'), output = join(root, 'output')
  const put = async (name, value) => { const path = join(repo, name); await mkdir(join(path, '..'), { recursive: true }); await writeFile(path, value) }
  await put('LICENSE', 'MIT License\nCopyright (c) 2026 Rubix Labs\n')
  await put('THIRD_PARTY_NOTICES.md', 'Dependency notices\n')
  await put('site/public-files.json', JSON.stringify(['index.html', '404.html']))
  await put('site/index.html', '<h1>Arya</h1>'); await put('site/404.html', '<h1>Page not found</h1>')
  await put('editor/browser-public-files.json', JSON.stringify([
    { source: 'web/browser-local.html', target: 'editor/index.html' },
    { source: 'web/browser-local/bootstrap.js', target: 'editor/browser-local/bootstrap.js' },
    { source: 'core/model.js', target: 'core/model.js' },
  ]))
  await put('editor/web/browser-local.html', '<script type="importmap">{"imports":{}}</script><script type="module" src="./browser-local/bootstrap.js"></script>')
  await put('editor/web/browser-local/bootstrap.js', "import { model } from '/core/model.js'\nconsole.log(model)")
  await put('editor/core/model.js', 'export const model = 1')
  await put('editor/server.mjs', 'private server'); await put('.env', 'private setting')
  return { repo, output, put }
}
test('marketing CSP allows each inline page script by the hash of its exact text', async t => {
  const f = await fixture(t)
  const bootstrap = "document.documentElement.classList.add('has-navigation')"
  const data = '{"@context":"https://schema.org"}'
  await f.put('site/index.html', `<script>${bootstrap}</script><script type="application/ld+json">${data}</script><h1>Arya</h1>`)
  await preparePublicOutput({ repoRoot: f.repo, outputRoot: f.output })
  const config = JSON.parse(await readFile(join(f.output, '.vercel/output/config.json')))
  const marketing = config.routes[1].headers['Content-Security-Policy']
  const { createHash } = await import('node:crypto')
  const hash = text => `'sha256-${createHash('sha256').update(text).digest('base64')}'`
  assert.ok(marketing.includes(hash(bootstrap)), 'navigation bootstrap must be allowed')
  assert.ok(marketing.includes(hash(data)), 'structured data must be allowed')
  assert.ok(!marketing.includes(hash('{"imports":{}}')), 'editor inline scripts stay out of the marketing policy')
  assert.doesNotMatch(marketing, /unsafe-inline/)
})

test('static package contains only explicit files and separates editor CSP from marketing', async t => {
  const f = await fixture(t), result = await preparePublicOutput({ repoRoot: f.repo, outputRoot: f.output })
  assert.equal(result.fileCount, 7); assert.equal(result.status, 'prepared-not-deployed')
  assert.equal(await readFile(join(f.output, '.vercel/output/static/LICENSE.txt'), 'utf8'), await readFile(join(f.repo, 'LICENSE'), 'utf8'))
  assert.equal(await readFile(join(f.output, '.vercel/output/static/THIRD_PARTY_NOTICES.md'), 'utf8'), await readFile(join(f.repo, 'THIRD_PARTY_NOTICES.md'), 'utf8'))
  const config = JSON.parse(await readFile(join(f.output, '.vercel/output/config.json')))
  assert.equal(config.routes.at(-1).status, 404)
  assert.match(config.routes[2].headers['Content-Security-Policy'], /sha256-/)
  assert.doesNotMatch(config.routes[1].headers['Content-Security-Policy'], /unsafe-inline/)
  assert.equal(config.routes[0].headers['X-Frame-Options'], 'DENY')
  assert.equal(config.routes[0].headers['Cache-Control'], 'public, max-age=0, must-revalidate')
  assert.equal(config.routes[2].headers['Cache-Control'], 'no-cache')
  assert.equal(config.routes.find(route => route.src === '/config\\.json')?.headers['Cache-Control'], 'no-store')
  assert.equal(config.routes.find(route => route.src === '/api(?:/.*)?')?.headers['Cache-Control'], 'no-store')
  assert.equal(config.routes[3].src, '/assets/(.*)')
  assert.equal(config.routes[3].continue, true)
  assert.equal(config.routes[3].headers['Cache-Control'], 'public, max-age=3600, stale-while-revalidate=86400')
  // /editor loads the page with every relative file pointing at the site root, so it goes to /editor/ first.
  const files = config.routes.findIndex(route => route.handle === 'filesystem')
  assert.deepEqual(config.routes[files - 1], { src: '^/editor$', status: 308, headers: { Location: '/editor/' } })
  // Each section answers only at its slash address, the one its canonical link names.
  const sectionRedirect = config.routes[files - 2]
  assert.deepEqual(sectionRedirect, { src: `^/(${sections.join('|')})$`, status: 308, headers: { Location: '/$1/' } })
  for (const section of sections) assert.ok(new RegExp(sectionRedirect.src).test(`/${section}`))
  for (const path of ['/download/', '/downloads', '/download/x', '/', '/editor']) assert.ok(!new RegExp(sectionRedirect.src).test(path), path)
  assert.equal(config.routes.filter(route => route.status === 308).length, 2)
  assert.deepEqual(config.routes.find(route => route.src === '/favicon\\.ico')?.headers, { 'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400' })
  assert.deepEqual(config.routes.find(route => route.src === '/site\\.webmanifest')?.headers, { 'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400', 'Content-Type': 'application/manifest+json; charset=utf-8' })
  for (const path of ['editor/server.mjs', '.env', 'receipt.json']) await assert.rejects(access(join(f.output, '.vercel/output/static', path)))
})
test('search indexing follows the site config and always excludes the editor', async t => {
  const f = await fixture(t)
  const headers = async output => JSON.parse(await readFile(join(output, '.vercel/output/config.json'))).routes
  let routes = (await preparePublicOutput({ repoRoot: f.repo, outputRoot: f.output }), await headers(f.output))
  assert.equal(routes[0].headers['X-Robots-Tag'], 'noindex, nofollow')
  await rm(f.output, { recursive: true })
  await f.put('site/public-files.json', JSON.stringify(['index.html', '404.html', 'config.json']))
  await f.put('site/config.json', JSON.stringify({ indexing: true })); await f.put('site/sitemap.xml', '<urlset></urlset>')
  routes = (await preparePublicOutput({ repoRoot: f.repo, outputRoot: f.output }), await headers(f.output))
  assert.equal(routes[0].headers['X-Robots-Tag'], undefined)
  assert.equal(routes[2].headers['X-Robots-Tag'], 'noindex, nofollow')
  assert.equal(await readFile(join(f.output, '.vercel/output/static/sitemap.xml'), 'utf8'), '<urlset></urlset>')
})
test('an unmapped module or asset refuses packaging before creating output', async t => {
  const f = await fixture(t)
  await f.put('editor/web/browser-local/bootstrap.js', "import '/core/private.js'")
  await assert.rejects(preparePublicOutput({ repoRoot: f.repo, outputRoot: f.output }), /Unmapped browser import/)
  await assert.rejects(access(f.output))
  await f.put('editor/web/browser-local/bootstrap.js', '')
  await f.put('editor/web/browser-local.html', '<script src="./browser-local/bootstrap.js"></script><img src="./missing.png">')
  await assert.rejects(preparePublicOutput({ repoRoot: f.repo, outputRoot: f.output }), /Unmapped asset/)
})
test('traversal and linked inputs cannot enter a public package', async t => {
  const f = await fixture(t)
  await f.put('editor/browser-public-files.json', JSON.stringify([{ source: '../.env', target: 'editor/index.html' }]))
  await assert.rejects(preparePublicOutput({ repoRoot: f.repo, outputRoot: f.output }), /Unexpected browser mapping/)
  await f.put('editor/browser-public-files.json', JSON.stringify([{ source: 'web/browser-local.html', target: 'editor/index.html' }]))
  await rm(join(f.repo, 'editor/web/browser-local.html')); await symlink(join(f.repo, '.env'), join(f.repo, 'editor/web/browser-local.html'))
  await assert.rejects(preparePublicOutput({ repoRoot: f.repo, outputRoot: f.output }), /without symlink/)
})
test('an existing output is preserved instead of overwritten', async t => {
  const f = await fixture(t); await mkdir(f.output); await writeFile(join(f.output, 'keep'), 'preserved')
  await assert.rejects(preparePublicOutput({ repoRoot: f.repo, outputRoot: f.output }), { code: 'EEXIST' })
  assert.equal(await readFile(join(f.output, 'keep'), 'utf8'), 'preserved')
})
test('the current repository packages with complete module and asset mappings', async t => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'arya-public-current-')))
  t.after(() => rm(root, { recursive: true, force: true }))
  const result = await preparePublicOutput({ outputRoot: join(root, 'output') })
  assert.ok(result.fileCount > 169); assert.equal(result.files.some(row => row.target === 'editor/index.html'), true)
  assert.equal(result.files.some(row => row.target === 'site.webmanifest'), true)
  // The Android Play app verifies the site through Digital Asset Links, served as JSON without a redirect.
  const links = JSON.parse(await readFile(join(root, 'output/.vercel/output/static/.well-known/assetlinks.json'), 'utf8'))
  assert.equal(links[0].target.package_name, 'app.editwitharya')
  assert.ok(links[0].target.sha256_cert_fingerprints.length > 0 && links[0].target.sha256_cert_fingerprints.every(value => /^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(value)))
  const linkRoute = JSON.parse(await readFile(join(root, 'output/.vercel/output/config.json'), 'utf8')).routes.find(route => route.src === '/\\.well-known/assetlinks\\.json')
  assert.equal(linkRoute?.headers['Content-Type'], 'application/json')
  const editorHTML = await readFile(join(root, 'output/.vercel/output/static/editor/index.html'), 'utf8')
  assert.match(editorHTML, /<title>Arya Browser Editor \| Edit video in Chrome or Edge<\/title>/)
  assert.match(editorHTML, /<link rel="canonical" href="https:\/\/editwitharya\.app\/editor\/">/)
  assert.match(editorHTML, /<meta name="apple-itunes-app" content="app-id=6826357116, affiliate-data=pt=127784283&amp;ct=smart-banner-editor">/)
  assert.match(editorHTML, /<meta name="description" content="[^"]{50,160}">/)
  assert.match(editorHTML, /<meta property="og:title" content="Arya Browser Editor \| Edit video in Chrome or Edge">/)
  assert.match(editorHTML, /<meta property="og:url" content="https:\/\/editwitharya\.app\/editor\/">/)
  assert.match(editorHTML, /<meta property="og:image" content="https:\/\/editwitharya\.app\/assets\/brand\/link-preview\.png">/)
  assert.match(editorHTML, /<meta property="og:image:width" content="1200">/)
  assert.match(editorHTML, /<meta property="og:image:height" content="630">/)
  assert.match(editorHTML, /<meta name="twitter:card" content="summary_large_image">/)
  assert.match(editorHTML, /<meta name="twitter:image" content="https:\/\/editwitharya\.app\/assets\/brand\/link-preview\.png">/)
  assert.match(editorHTML, /<link rel="apple-touch-icon" href="\/assets\/brand\/apple-touch-icon\.png">/)
  assert.match(editorHTML, /<link rel="manifest" href="\/site\.webmanifest">/)
  assert.ok(editorHTML.indexOf('<meta charset="utf-8">') > 0 && editorHTML.indexOf('<meta charset="utf-8">') < 1024, 'charset meta stays in the first 1024 bytes')
  // The tip receiver is deployed as this bundle, so it has to be packaged and has to load.
  const bundle = join(root, 'output/.vercel/output/functions/api/tips/webhook.func')
  const settings = JSON.parse(await readFile(join(bundle, '.vc-config.json'), 'utf8'))
  assert.equal(settings.handler, 'index.js')
  const receiver = createRequire(import.meta.url)(join(bundle, 'index.js'))
  assert.equal(typeof receiver, 'function'); assert.equal(typeof receiver.createHandler, 'function')
  const reply = {}
  await receiver.createHandler({ secret: 'test-only' })({ method: 'GET', headers: {} }, { setHeader() {}, writeHead(status) { reply.status = status }, end() {} })
  assert.equal(reply.status, 405)

  // The feedback receiver is deployed alongside the tip receiver and must load cleanly.
  const fbBundle = join(root, 'output/.vercel/output/functions/api/feedback.func')
  const fbSettings = JSON.parse(await readFile(join(fbBundle, '.vc-config.json'), 'utf8'))
  assert.equal(fbSettings.handler, 'index.js')
  const fbReceiver = createRequire(import.meta.url)(join(fbBundle, 'index.js'))
  assert.equal(typeof fbReceiver, 'function'); assert.equal(typeof fbReceiver.createHandler, 'function')
  const fbReply = {}
  await fbReceiver.createHandler({ resendApiKey: 'test-only' })({ method: 'GET', headers: {} }, { setHeader() {}, writeHead(status) { fbReply.status = status }, end() {} })
  assert.equal(fbReply.status, 405)
})

test('the hosted editor loads every stylesheet the local editor loads', async () => {
  const repo = join(import.meta.dirname, '../..')
  const sheets = html => [...html.matchAll(/<link\b[^>]*rel="stylesheet"[^>]*href="\.?\/([^"]+)"/g)].map(match => match[1])
  const local = sheets(await readFile(join(repo, 'editor/web/index.html'), 'utf8'))
  const hosted = sheets(await readFile(join(repo, 'editor/web/browser-local.html'), 'utf8'))
  const mapped = new Set(JSON.parse(await readFile(join(repo, 'editor/browser-public-files.json'), 'utf8')).map(row => row.target))
  for (const sheet of local) {
    assert.ok(hosted.includes(sheet), `hosted editor does not link ${sheet}`)
    assert.ok(mapped.has(`editor/${sheet}`), `hosted editor does not package ${sheet}`)
  }
})
test('the hosted editor gets its support link from siteURL at publish time only', async t => {
  const f = await fixture(t)
  await f.put('site/public-files.json', JSON.stringify(['index.html', '404.html', 'config.json']))
  await f.put('site/config.json', JSON.stringify({ siteURL: 'https://editwitharya.app' }))
  const page = '<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n<script type="importmap">{"imports":{}}</script><script type="module" src="./browser-local/bootstrap.js"></script>\n</head>\n</html>\n'
  await f.put('editor/web/browser-local.html', page)
  const result = await preparePublicOutput({ repoRoot: f.repo, outputRoot: f.output })
  const published = await readFile(join(f.output, '.vercel/output/static/editor/index.html'), 'utf8')
  assert.match(published, /<head>\n  <meta name="arya-support-url" content="https:\/\/editwitharya\.app\/support\/\?channel=web-beta">\n/)
  assert.equal(await readFile(join(f.repo, 'editor/web/browser-local.html'), 'utf8'), page, 'the bundled source page is unchanged')
  assert.equal(result.files.find(row => row.target === 'editor/index.html').transform, 'support-link-meta')
  const config = JSON.parse(await readFile(join(f.output, '.vercel/output/config.json')))
  assert.match(config.routes[2].headers['Content-Security-Policy'], /sha256-/)
})
test('an insecure siteURL is refused before publishing', async t => {
  const f = await fixture(t)
  await f.put('site/public-files.json', JSON.stringify(['index.html', '404.html', 'config.json']))
  await f.put('site/config.json', JSON.stringify({ siteURL: 'http://editwitharya.app' }))
  await f.put('editor/web/browser-local.html', '<head>\n<script type="module" src="./browser-local/bootstrap.js"></script>')
  await assert.rejects(preparePublicOutput({ repoRoot: f.repo, outputRoot: f.output }), /https origin/)
})
