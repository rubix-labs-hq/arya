import { readFile, writeFile, mkdir, realpath, lstat } from 'node:fs/promises'
import { resolve, dirname, join, posix } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { createHash } from 'node:crypto'

const defaultRoot = resolve(fileURLToPath(new URL('../..', import.meta.url)))
// The site's section pages. Each is served at /<section>/ and nowhere else.
export const sections = ['download', 'install', 'help', 'support', 'privacy', 'terms', 'project', 'mac', 'ios', 'ai-editor', 'compare', 'shorts', 'figma', 'free-video-editor-no-watermark', 'capcut-alternative', 'automatic-captions', 'vertical-video-editor']
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const relative = name => typeof name === 'string' && /^[A-Za-z0-9._/-]+$/.test(name) && !name.startsWith('/') && !name.split('/').some(part => !part || part === '.' || part === '..')
async function confinedRead(root, name) {
  if (!relative(name)) throw Error('Invalid public source path')
  const path = join(root, name)
  if (await realpath(path) !== path || !(await lstat(path)).isFile()) throw Error(`Public inputs must be regular files without symlink ancestors: ${name}`)
  return readFile(path)
}
function imports(source) {
  const patterns = [/^\s*(?:import|export)\b[^;\n]*?\bfrom\s*['"]([^'"]+)['"]/gm, /^\s*import\s*['"]([^'"]+)['"]/gm, /\bimport\s*\(\s*['"]([^'"]+)['"]/g]
  return patterns.flatMap(pattern => [...source.matchAll(pattern)].map(match => match[1]))
}
export async function preparePublicOutput({ repoRoot = defaultRoot, outputRoot = join(defaultRoot, 'build/web-public') } = {}) {
  const root = resolve(repoRoot), output = resolve(outputRoot)
  if (await realpath(root) !== root) throw Error('Use a canonical repository root')
  // A new output avoids deleting a previous release or writing through existing links.
  await mkdir(dirname(output), { recursive: true })
  if (await realpath(dirname(output)) !== dirname(output)) throw Error('Output parent must be canonical')
  const files = new Map(), inventory = []
  const add = async (source, target) => {
    if (!relative(target) || files.has(target)) throw Error(`Invalid or duplicate public target: ${target}`)
    const bytes = await confinedRead(root, source)
    files.set(target, bytes); inventory.push({ source, target, bytes: bytes.length, sha256: sha(bytes) })
  }
  const pages = JSON.parse(await confinedRead(root, 'site/public-files.json'))
  if (!Array.isArray(pages) || !pages.length) throw Error('Website allowlist is empty')
  for (const name of pages) {
    if (!relative(name) || !(/^(?:index|404)\.html$/.test(name) || new RegExp(`^(?:${sections.join('|')})/index\\.html$`).test(name) || ['config.json', 'robots.txt', 'llms.txt', 'llms-full.txt', 'favicon.ico', 'site.webmanifest', '.well-known/assetlinks.json'].includes(name) || /^assets\/[A-Za-z0-9._/-]+\.(?:mjs|css|svg|png|jpg|webp|mp4|ttf|woff2?|json|txt)$/.test(name))) throw Error(`Unexpected website file: ${name}`)
    await add(`site/${name}`, name)
  }
  const indexing = JSON.parse(files.get('config.json')?.toString('utf8') ?? '{}').indexing === true
  if (indexing) await add('site/sitemap.xml', 'sitemap.xml')
  await add('LICENSE', 'LICENSE.txt')
  await add('THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.md')
  const resources = JSON.parse(await confinedRead(root, 'editor/browser-public-files.json'))
  if (!Array.isArray(resources) || !resources.length) throw Error('Browser allowlist is empty')
  for (const { source, target } of resources) {
    if (!relative(source) || !relative(target) || !/^(?:web|core|node_modules)\//.test(source) || !/^(?:editor|core|vendor)\//.test(target) || !(/\.(?:html|js|mjs|css|svg|png|ttf|woff2?|txt)$/.test(target) || /^vendor\/[^/]+\/LICENSE$/.test(target))) throw Error(`Unexpected browser mapping: ${source}`)
    await add(`editor/${source}`, target)
  }
  const bare = { preact: 'vendor/preact/dist/preact.module.js', 'preact/hooks': 'vendor/preact/hooks/dist/hooks.module.js', htm: 'vendor/htm/dist/htm.module.js' }
  for (const [target, bytes] of files) {
    if (!/^(?:editor|core)\/.*\.(?:js|mjs)$/.test(target)) continue
    for (const specifier of imports(bytes.toString('utf8'))) {
      const dependency = bare[specifier] ?? (specifier.startsWith('/') ? specifier.slice(1) : specifier.startsWith('.') ? posix.normalize(posix.join(posix.dirname(target), specifier)) : null)
      if (!dependency || !files.has(dependency)) throw Error(`Unmapped browser import ${specifier} in ${target}`)
    }
  }
  for (const [target, bytes] of files) {
    if (!/\.(?:html|css)$/.test(target)) continue
    const source = bytes.toString('utf8')
    const assets = target.endsWith('.html')
      ? [...source.matchAll(/<(?:script|link|img|source)\b[^>]*?\b(?:src|href|srcset)=["']([^"']+)["']/gi), ...source.matchAll(/<video\b[^>]*?\bposter=["']([^"']+)["']/gi)].map(match => match[1])
      : [...source.matchAll(/url\(\s*["']?([^"')\s]+)["']?\s*\)/gi)].map(match => match[1])
    for (const asset of assets) {
      if (/^(?:data:|https?:|blob:|#)/.test(asset)) continue
      // Vercel serves the Web Analytics collector itself once Web Analytics is enabled for the project.
      if (asset === '/_vercel/insights/script.js' && !target.startsWith('editor/')) continue
      const dependency = new URL(asset, `https://arya.invalid/${target}`).pathname.slice(1)
      if (!files.has(dependency)) throw Error(`Unmapped asset ${asset} in ${target}`)
    }
  }
  let entry = files.get('editor/index.html')?.toString('utf8')
  if (!entry?.includes('./browser-local/bootstrap.js')) throw Error('The browser-local entry is missing')
  // The hosted editor's support link and share metadata. Added only here, so the editor files that
  // the native apps bundle never carry a website or checkout URL.
  const siteConfig = JSON.parse(files.get('config.json')?.toString('utf8') ?? '{}')
  const siteURL = siteConfig.siteURL
  if (siteURL) {
    const site = new URL(siteURL)
    if (site.protocol !== 'https:' || site.pathname !== '/' || site.search || site.hash || site.username || site.password) throw Error('siteURL must be an https origin')
    if (entry.includes('arya-support-url') || entry.split('<head>\n').length !== 2 || entry.split('</head>').length !== 2) throw Error('Unexpected browser-local head')
    const esc = value => String(value).replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]))
    const supportURL = new URL('/support/?channel=web-beta', site).href
    const editorURL = new URL('/editor/', site).href
    const editorTitle = 'Arya Browser Editor | Edit video in Chrome or Edge'
    const editorDescription = 'Edit video, color, motion and audio in Chrome or Edge with local browser storage. No install or upload. No assistant, Figma import or transcription.'
    const shareAlt = 'Arya. Your edit. Every layer. The Color inspector of the Mac app, with a waveform scope and four color wheels.'
    const mobileCfg = siteConfig.mobileRelease
    const editorAppId = mobileCfg?.ready === true && /^\d+$/.test(String(mobileCfg?.appId ?? '')) ? String(mobileCfg.appId) : null
    const editorPt = editorAppId && /^\d{1,16}$/.test(String(mobileCfg?.providerToken ?? '')) ? String(mobileCfg.providerToken) : null
    const headTags = [
      '<meta name="theme-color" content="#151615">',
      `<meta name="description" content="${esc(editorDescription)}">`,
      `<link rel="canonical" href="${esc(editorURL)}">`,
      ...(editorAppId ? [`<meta name="apple-itunes-app" content="app-id=${editorAppId}${editorPt ? `, affiliate-data=pt=${editorPt}&amp;ct=smart-banner-editor` : ''}">`] : []),
      `<meta property="og:title" content="${esc(editorTitle)}">`,
      `<meta property="og:description" content="${esc(editorDescription)}">`,
      '<meta property="og:type" content="website">',
      '<meta property="og:site_name" content="Arya">',
      '<meta property="og:locale" content="en_US">',
      `<meta property="og:url" content="${esc(editorURL)}">`,
    ]
    const previewBytes = files.get('assets/brand/link-preview.png')
    if (previewBytes) {
      if (previewBytes.length < 33 || previewBytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || previewBytes.toString('ascii', 12, 16) !== 'IHDR') {
        throw Error('Hosted editor preview image must be a valid PNG')
      }
      const imageURL = new URL('/assets/brand/link-preview.png', site).href
      headTags.push(
        `<meta property="og:image" content="${esc(imageURL)}">`,
        `<meta property="og:image:width" content="${previewBytes.readUInt32BE(16)}">`,
        `<meta property="og:image:height" content="${previewBytes.readUInt32BE(20)}">`,
        '<meta property="og:image:type" content="image/png">',
        `<meta property="og:image:alt" content="${esc(shareAlt)}">`,
        '<meta name="twitter:card" content="summary_large_image">',
        `<meta name="twitter:title" content="${esc(editorTitle)}">`,
        `<meta name="twitter:description" content="${esc(editorDescription)}">`,
        `<meta name="twitter:image" content="${esc(imageURL)}">`,
        `<meta name="twitter:image:alt" content="${esc(shareAlt)}">`,
      )
    }
    if (files.has('favicon.ico')) headTags.push('<link rel="icon" href="/favicon.ico" sizes="16x16 32x32 48x48">')
    if (files.has('assets/brand/apple-touch-icon.png')) headTags.push('<link rel="apple-touch-icon" href="/assets/brand/apple-touch-icon.png">')
    if (files.has('site.webmanifest')) headTags.push('<link rel="manifest" href="/site.webmanifest">')
    entry = entry
      .replace('<head>\n', `<head>\n  <meta name="arya-support-url" content="${supportURL}">\n`)
      .replace('<title>Arya browser beta</title>', `<title>${esc(editorTitle)}</title>`)
      .replace('</head>', `  ${headTags.join('\n  ')}\n</head>`)
    const entryBytes = Buffer.from(entry)
    files.set('editor/index.html', entryBytes)
    Object.assign(inventory.find(row => row.target === 'editor/index.html'), { bytes: entryBytes.length, sha256: sha(entryBytes), transform: 'support-link-meta' })
  }
  const hashes = [...entry.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)].filter(match => !/\bsrc\s*=/.test(match[1]) && match[2].trim()).map(match => `'sha256-${createHash('sha256').update(match[2]).digest('base64')}'`)
  // Marketing pages carry two kinds of inline script: JSON-LD and the classic navigation bootstrap from build.mjs.
  // Each is allowed by the hash of its exact text, never by 'unsafe-inline'. The editor has its own policy below.
  const structuredHashes = [...files].filter(([name]) => name.endsWith('.html') && !name.startsWith('editor/')).flatMap(([, bytes]) => [...bytes.toString('utf8').matchAll(/<script(?: type="application\/ld\+json")?>([\s\S]*?)<\/script>/g)].map(match => `'sha256-${createHash('sha256').update(match[1]).digest('base64')}'`));
  const marketing = `default-src 'self'; script-src 'self' ${[...new Set(structuredHashes)].join(' ')}; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`
  const editor = `default-src 'self'; script-src 'self' ${hashes.join(' ')}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; media-src 'self' blob:; worker-src 'self' blob:; connect-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'`
  const routes = [
    { src: '/(.*)', headers: { 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'strict-origin-when-cross-origin', ...(indexing ? {} : { 'X-Robots-Tag': 'noindex, nofollow' }), 'Cache-Control': 'public, max-age=0, must-revalidate', 'Permissions-Policy': 'camera=(), microphone=(), geolocation=()' }, continue: true },
    { src: '/((?!editor(?:/|$)).*)', headers: { 'Content-Security-Policy': marketing }, continue: true },
    { src: '/editor(?:/.*)?', headers: { 'Content-Security-Policy': editor, 'X-Robots-Tag': 'noindex, nofollow', 'Cache-Control': 'no-cache' }, continue: true },
    { src: '/assets/(.*)', headers: { 'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400' }, continue: true },
    { src: '/config\\.json', headers: { 'Cache-Control': 'no-store' }, continue: true },
    { src: '/api(?:/.*)?', headers: { 'Cache-Control': 'no-store' }, continue: true },
    { src: '/favicon\\.ico', headers: { 'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400' }, continue: true },
    // Digital Asset Links for the Android Play app (app.editwitharya), so it opens the editor full screen.
    { src: '/\\.well-known/assetlinks\\.json', headers: { 'Cache-Control': 'public, max-age=3600', 'Content-Type': 'application/json' }, continue: true },
    { src: '/site\\.webmanifest', headers: { 'Cache-Control': 'public, max-age=3600, stale-while-revalidate=86400', 'Content-Type': 'application/manifest+json; charset=utf-8' }, continue: true },
    // Each page has one address, the one in its canonical link and the sitemap. Without the slash a
    // section would otherwise answer at a second URL with the same content.
    { src: `^/(${sections.join('|')})$`, status: 308, headers: { Location: '/$1/' } },
    // Without the slash the editor page loads but its relative styles and scripts resolve against the site root.
    { src: '^/editor$', status: 308, headers: { Location: '/editor/' } },
    { handle: 'filesystem' }, { src: '/.*', dest: '/404.html', status: 404 },
  ]
  await mkdir(output)
  const build = join(output, '.vercel/output')
  for (const [name, bytes] of files) { const target = join(build, 'static', name); await mkdir(dirname(target), { recursive: true }); await writeFile(target, bytes, { flag: 'wx' }) }
  const buildConfig = JSON.stringify({ version: 3, routes }, null, 2) + '\n'
  await writeFile(join(build, 'config.json'), buildConfig, { flag: 'wx' })
  let functions = []
  let hasTipReceiver = false
  try { await confinedRead(root, 'services/tips/package.json'); hasTipReceiver = true }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  if (hasTipReceiver) {
    await confinedRead(root, 'services/tips/build.mjs')
    await confinedRead(root, 'services/tips/webhook.cjs')
    const { buildTipsFunction } = await import(pathToFileURL(join(root, 'services/tips/build.mjs')))
    await mkdir(join(build, 'functions/api/tips'), { recursive: true })
    functions.push(...await buildTipsFunction(join(build, 'functions/api/tips/webhook.func')))
  }
  let hasFeedbackReceiver = false
  try { await confinedRead(root, 'services/feedback/package.json'); hasFeedbackReceiver = true }
  catch (error) { if (error.code !== 'ENOENT') throw error }
  if (hasFeedbackReceiver) {
    await confinedRead(root, 'services/feedback/build.mjs')
    await confinedRead(root, 'services/feedback/feedback.cjs')
    const { buildFeedbackFunction } = await import(pathToFileURL(join(root, 'services/feedback/build.mjs')))
    await mkdir(join(build, 'functions/api'), { recursive: true })
    functions.push(...await buildFeedbackFunction(join(build, 'functions/api/feedback.func')))
  }
  const receipt = { owner: 'arya-public-static-builder-v1', status: 'prepared-not-deployed', buildConfigSHA256: sha(Buffer.from(buildConfig)), fileCount: files.size, fingerprint: sha(Buffer.from(JSON.stringify([...inventory, ...functions]))), files: inventory, functions }
  await writeFile(join(output, 'receipt.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' })
  return receipt
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const receipt = await preparePublicOutput()
  console.log(JSON.stringify({ status: receipt.status, fileCount: receipt.fileCount, fingerprint: receipt.fingerprint }))
}
