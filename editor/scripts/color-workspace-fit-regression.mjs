// Real-browser check that the Color page's nodes and scopes column stays inside the workspace.
// Tablet widths and a desktop beside the open assistant leave the Color workspace 520-900px wide,
// where that column sits at its 300px floor.
// Usage: node scripts/color-workspace-fit-regression.mjs <editor root> <output folder>
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(process.argv[2]), out = path.resolve(process.argv[3])
await fs.mkdir(out, { recursive: true })
const { chromium } = await import(process.env.ARYA_PLAYWRIGHT_MODULE || 'playwright')
const { newProject } = await import(pathToFileURL(path.join(root, 'core/project.js')))
const project = newProject('Color workspace fit')
project.tracks[2].clips.push({ id: 'c1', kind: 'title', start: 0, dur: 4, title: { text: 'Graded title', size: 96 } })
const plugins = (await fs.readdir(path.join(root, 'web/ui/plugins'))).filter(f => f.endsWith('.js')).sort()
// The real entry point, so the controls carry the accessible names the editor gives them.
const fixture = `await import('/main.js');const {set}=await import('/ui/store.js');window.fixture={set};window.ready=true;`
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png' }
const failures = [], missing = [], results = []

async function serve(route) {
  const request = route.request(), pathname = new URL(request.url()).pathname
  const json = data => route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) })
  if (pathname.startsWith('/api/')) {
    if (pathname === '/api/project') return json({ project, version: 1, root: '/disposable/color-fit' })
    if (pathname === '/api/events') return route.fulfill({ contentType: 'text/event-stream', body: 'event: hello\ndata: {}\n\n' })
    if (pathname === '/api/files') return json({ dir: '', files: [] })
    if (pathname === '/api/luts') return json({ luts: [] })
    return json({})
  }
  if (pathname === '/fixture.js') return route.fulfill({ contentType: 'text/javascript', body: fixture })
  if (pathname === '/ui/plugins-index.js') return route.fulfill({ contentType: 'text/javascript', body: plugins.map(f => `import './plugins/${f}'`).join('\n') })
  const relative = pathname.startsWith('/vendor/') ? 'node_modules/' + pathname.slice(8) : pathname.startsWith('/core/') ? pathname.slice(1) : 'web' + (pathname === '/' ? '/index.html' : pathname)
  try {
    let body = await fs.readFile(path.join(root, relative))
    if (pathname === '/') body = Buffer.from(body.toString().replace('src="/main.js"', 'src="/fixture.js"'))
    return route.fulfill({ contentType: types[path.extname(relative)] ?? 'application/octet-stream', body })
  } catch { missing.push(pathname); return route.fulfill({ status: 404, body: '' }) }
}

const SCOPES = ['Waveform', 'Parade', 'Vectorscope', 'Histogram']
const browser = await chromium.launch({ executablePath: process.env.REEL_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true })
try {
  for (const [label, viewport, chatOpen, hasTouch = false] of [
    ['ipad-portrait', { width: 820, height: 1180 }, false],
    ['ipad-portrait-touch', { width: 820, height: 1180 }, false, true],
    ['ipad-mini', { width: 768, height: 1024 }, false],
    ['narrowest-side-by-side', { width: 560, height: 900 }, false],
    ['desktop-assistant', { width: 1200, height: 900 }, true],
    ['desktop', { width: 1440, height: 900 }, false],
    ['stacked', { width: 500, height: 900 }, false],
    ['phone-landscape-touch', { width: 844, height: 390 }, false, true],
  ]) {
    const context = await browser.newContext({ viewport, hasTouch })
    context.on('page', p => p.on('pageerror', e => failures.push(e.message)))
    await context.route('**/*', serve)
    const page = await context.newPage()
    await page.goto('http://arya-color-fit.test/')
    await page.waitForFunction(() => window.ready, null, { timeout: 10000 })
    await page.evaluate(chatOpen => window.fixture.set({ page: 'color', selection: ['c1'], chatOpen }), chatOpen)
    await page.locator('.color-side .scopes').waitFor()
    await page.waitForTimeout(250)
    const name = `Color nodes and scopes stay inside the workspace at ${label} ${viewport.width}px`
    try {
      assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), hasTouch, 'Touch cases use 44px coarse-pointer targets')
      const m = await page.evaluate(() => {
        const workspace = document.querySelector('.page.color'), side = document.querySelector('.color-side').getBoundingClientRect()
        const controls = [...document.querySelectorAll('.color-side button')].filter(b => b.getClientRects().length).map(b => {
          const r = b.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          return { name: b.getAttribute('aria-label') || b.title || b.textContent.trim(), left: r.left, right: r.right, top: r.top, reachable: Boolean(hit && b.contains(hit)) }
        })
        const panel = document.querySelector('.node-panel').getBoundingClientRect(), bar = document.querySelector('.node-bar').getBoundingClientRect(), graph = document.querySelector('.node-graph').getBoundingClientRect()
        const svg = document.querySelector('.node-graph')
        const nodes = { panel: { top: panel.top, bottom: panel.bottom }, bar: { top: bar.top, bottom: bar.bottom }, graph: { top: graph.top, bottom: graph.bottom, height: graph.height, sized: svg.height.baseVal.value } }
        return { workspace: { clientWidth: workspace.clientWidth, scrollWidth: workspace.scrollWidth }, side: { left: side.left, right: side.right, width: side.width }, controls, nodes }
      })
      assert.ok(m.workspace.scrollWidth <= m.workspace.clientWidth, `The Color workspace scrolls sideways: ${JSON.stringify(m.workspace)}`)
      for (const control of ['Node menu', ...SCOPES]) assert.ok(m.controls.some(c => c.name === control), `${control} is shown`)
      for (const c of m.controls) assert.ok(c.left >= m.side.left - 0.5 && c.right <= m.side.right + 0.5, `${c.name} (${Math.round(c.left)}-${Math.round(c.right)}) is cut off by the nodes and scopes column (${Math.round(m.side.left)}-${Math.round(m.side.right)})`)
      // The graph is sized to the space under the node bar, however tall the bar grows. If flex squeezed it instead,
      // the viewBox would letterbox the nodes while pointer input still maps across the full width, so taps would miss.
      assert.ok(m.nodes.graph.top >= m.nodes.bar.bottom - 0.5 && m.nodes.graph.bottom <= m.nodes.panel.bottom + 0.5, `The node graph runs past the node panel: ${JSON.stringify(m.nodes)}`)
      assert.ok(Math.abs(m.nodes.graph.height - m.nodes.graph.sized) <= 1, `The node graph is drawn ${Math.round(m.nodes.graph.height)}px tall but sized for ${m.nodes.graph.sized}px`)
      for (const c of m.controls) assert.ok(c.reachable, `${c.name} is hidden under another element or clipped by its bar, so a click at its centre misses it`)
      const actionRows = new Set(m.controls.filter(c => ['+ Serial', '+ Parallel', '+ Layer', 'Fit', 'Node menu'].includes(c.name) || /^Add |^Fit the graph$/.test(c.name)).map(c => Math.round(c.top))).size
      assert.equal(actionRows, 1, 'The node actions share one row')
      const scopeRows = new Set(m.controls.filter(c => SCOPES.includes(c.name)).map(c => Math.round(c.top))).size
      assert.equal(scopeRows, 1, 'The four scope buttons share one row')
      results.push({ name, pass: true, evidence: { ...m, scopeRows, actionRows } })
    } catch (error) { results.push({ name, pass: false, error: error.message }) }
    await page.screenshot({ path: path.join(out, `color-side-${label}.png`) })
    await context.close()
  }
} finally { await browser.close() }
await fs.writeFile(path.join(out, 'result.json'), JSON.stringify({ sourceRoot: root, checks: results, pageErrors: failures, missingResources: missing }, null, 2) + '\n')
console.log(JSON.stringify(results.map(({ name, pass, error }) => ({ name, pass, error })), null, 2))
assert.deepEqual(failures, [])
assert.deepEqual(missing, [])
assert.ok(results.every(r => r.pass), 'Color workspace fit regression failed')
