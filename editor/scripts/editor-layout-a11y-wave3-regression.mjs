// Real-browser regression for Wave 3 editor layout, split-pane/tablet fit, and keyboard/ARIA fixes:
// 1. Edit timeline toolbar wraps cleanly beside the Assistant instead of clipping Zoom/Snap/Link controls.
// 2. Motion workspace responds to workspace width (container queries), keeps ease controls and left panel tabs unclipped, and exposes tablist keyboard navigation.
// 3. Shared Assistant/Inspector SideTabs preserve focus across switches and support arrow/Home/End navigation.
// 4. Core modal dialogs (Settings, Keyboard shortcuts, Assistant sharing review) keep Escape and Tab trapped even after clicking non-interactive content.
// 5. Media search input has an accessible name.
// Usage: node scripts/editor-layout-a11y-wave3-regression.mjs <editor root> <output folder>
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(process.argv[2]), out = path.resolve(process.argv[3])
await fs.mkdir(out, { recursive: true })
const { chromium } = await import(process.env.ARYA_PLAYWRIGHT_MODULE || 'playwright')
const { newProject } = await import(pathToFileURL(path.join(root, 'core/project.js')))

const project = newProject('Wave 3 UI & A11y')
project.tracks[2].clips.push(
  { id: 'v1', kind: 'title', start: 0, dur: 8, title: { text: 'Opening Title', size: 96 } },
  { id: 't2', kind: 'title', start: 8, dur: 4, title: { text: 'Lower Third', size: 64 } },
)

const plugins = (await fs.readdir(path.join(root, 'web/ui/plugins'))).filter(f => f.endsWith('.js')).sort()
const fixture = `await import('/main.js');const {set,store}=await import('/ui/store.js');window.fixture={set,store};window.ready=true;`
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png' }
const failures = [], missing = [], results = []

async function serve(route) {
  const pathname = new URL(route.request().url()).pathname
  const json = data => route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) })
  if (pathname.startsWith('/api/')) {
    if (pathname === '/api/project') return json({ project, version: 1, root: '/disposable/wave3', history: { undo: 2, redo: 1 }, jobs: [] })
    if (pathname === '/api/events') return route.fulfill({ contentType: 'text/event-stream', body: 'event: hello\ndata: {}\n\n' })
    if (pathname === '/api/files') return json({ dir: '', entries: [] })
    if (pathname === '/api/luts') return json({ luts: [] })
    if (pathname === '/api/assistant/status') return json({ ready: true, loading: false, checkedAt: Date.now(), provider: 'claude-code', model: 'sonnet', configured: true, providers: [{ id: 'claude-code', name: 'Claude Code', installed: true, authenticated: true, available: true }] })
    if (pathname === '/api/caps') return json({ host: 'http', encoders: ['h264'], assistant: { ready: true } })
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

async function openContext(browser, viewport, hasTouch = false) {
  const context = await browser.newContext({ viewport, hasTouch })
  context.on('page', p => p.on('pageerror', e => failures.push(e.message)))
  await context.route('**/*', serve)
  const page = await context.newPage()
  await page.goto('http://localhost:4898/')
  await page.waitForFunction(() => window.ready, null, { timeout: 10000 })
  return { context, page }
}

async function check(name, fn) {
  try {
    const evidence = await fn()
    results.push({ name, pass: true, evidence })
  } catch (error) {
    results.push({ name, pass: false, error: error.message })
  }
}

const browser = await chromium.launch({
  executablePath: process.env.REEL_CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  headless: true,
})

try {
  // 1. Edit timeline toolbar beside Assistant across desktop & touch widths
  for (const [label, viewport, hasTouch, expectSingleRow] of [
    ['split-1000', { width: 1000, height: 768 }, false, false],
    ['split-1024', { width: 1024, height: 768 }, false, false],
    ['split-1024-touch', { width: 1024, height: 768 }, true, false],
    ['split-1150', { width: 1150, height: 768 }, false, false],
    ['split-1200', { width: 1200, height: 768 }, false, false],
    ['desktop-1280', { width: 1280, height: 720 }, false, true],
    ['desktop-1280-touch', { width: 1280, height: 720 }, true, false],
    ['desktop-1366', { width: 1366, height: 768 }, false, true],
    ['desktop-1366-touch', { width: 1366, height: 768 }, true, false],
    ['desktop-1440', { width: 1440, height: 900 }, false, false],
  ]) {
    const { context, page } = await openContext(browser, viewport, hasTouch)
    await page.evaluate(() => window.fixture.set({ page: 'edit', selection: ['v1'], chatOpen: true, sideTab: 'assistant' }))
    await page.locator('.tl-toolbar').waitFor()
    await page.waitForTimeout(180)
    await check(`Edit timeline toolbar fits beside Assistant at ${label} (${viewport.width}px)`, async () => {
      const m = await page.evaluate(() => {
        const lower = document.querySelector('.lower').getBoundingClientRect()
        const tb = document.querySelector('.tl-toolbar')
        const btns = [...tb.querySelectorAll('button')].filter(b => b.getClientRects().length).map(b => {
          const r = b.getBoundingClientRect()
          const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          return { name: b.getAttribute('aria-label') || b.title || b.textContent.trim(), left: r.left, right: r.right, top: r.top, reachable: Boolean(hit && b.contains(hit)) }
        })
        const sideTabHeights = [...document.querySelectorAll('.side-tabs [role="tab"]')].filter(b => b.getClientRects().length).map(b => Math.round(b.getBoundingClientRect().height))
        const searchLabel = document.querySelector('input.search')?.getAttribute('aria-label') || ''
        return { lowerRight: Math.round(lower.right), tbClientW: tb.clientWidth, tbScrollW: tb.scrollWidth, rows: new Set(btns.map(b => Math.round(b.top))).size, btns, sideTabHeights, searchLabel }
      })
      assert.ok(m.tbScrollW <= m.tbClientW + 1, `Toolbar overflows horizontally: ${m.tbScrollW} > ${m.tbClientW}`)
      for (const control of ['Zoom out', 'Zoom in', 'Fit timeline', 'Snapping', 'Linked selection']) {
        const btn = m.btns.find(b => b.name === control)
        assert.ok(btn, `${control} is rendered`)
        assert.ok(btn.right <= m.lowerRight + 0.5, `${control} clipped past .lower (${Math.round(btn.right)} > ${m.lowerRight})`)
        assert.ok(btn.reachable, `${control} failed elementFromPoint hit test`)
      }
      if (expectSingleRow) assert.equal(m.rows, 1, '1280px+ mouse toolbar stays on one row')
      if (hasTouch && m.sideTabHeights.length) {
        for (const h of m.sideTabHeights) assert.ok(h >= 44, `Side tab touch target too small: ${h}px`)
      }
      assert.equal(m.searchLabel, 'Search media', 'Media search input carries an accessible name')
      return { lowerRight: m.lowerRight, rows: m.rows, sideTabHeights: m.sideTabHeights }
    })
    if (['split-1024', 'split-1024-touch', 'desktop-1280'].includes(label)) {
      await page.screenshot({ path: path.join(out, `edit-assistant-${label}.png`) })
    }
    await context.close()
  }

  // 2. Motion workspace responsive fit and accessible left panel tabs
  for (const [label, viewport, chatOpen, hasTouch] of [
    ['split-1024-chat', { width: 1024, height: 768 }, true, false],
    ['narrow-900', { width: 900, height: 700 }, false, false],
    ['tablet-820', { width: 820, height: 1180 }, false, false],
    ['tablet-768', { width: 768, height: 1024 }, false, false],
    ['tablet-768-touch', { width: 768, height: 1024 }, false, true],
    ['desktop-1440', { width: 1440, height: 900 }, false, false],
  ]) {
    const { context, page } = await openContext(browser, viewport, hasTouch)
    await page.evaluate(chatOpen => window.fixture.set({ page: 'motion', selection: ['v1'], chatOpen }), chatOpen)
    await page.locator('.mt-bar').waitFor()
    await page.waitForTimeout(180)
    await check(`Motion ease bar and left tabs fit and are reachable at ${label} (${viewport.width}px)`, async () => {
      const m = await page.evaluate(() => {
        const bar = document.querySelector('.mt-bar').getBoundingClientRect()
        const ease = document.querySelector('.seg.mt-ease').getBoundingClientRect()
        const easeBtns = [...document.querySelectorAll('.seg.mt-ease button')].filter(b => b.getClientRects().length).map(b => {
          const r = b.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          return { name: b.title || b.textContent.trim(), left: r.left, right: r.right, reachable: Boolean(hit && b.contains(hit)) }
        })
        const left = document.querySelector('.mo-left').getBoundingClientRect()
        const tablist = document.querySelector('.mo-left [role="tablist"]')
        const leftTabs = [...document.querySelectorAll('.mo-left [role="tab"]')].map(b => {
          const r = b.getBoundingClientRect(), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
          return { name: b.textContent.trim(), selected: b.getAttribute('aria-selected'), left: r.left, right: r.right, reachable: Boolean(hit && b.contains(hit)) }
        })
        const pre = document.querySelector('.mo-pre button')
        const preRect = pre ? pre.getBoundingClientRect() : null
        // Verify fixed overlays inside .mo-lower remain viewport-anchored (not shifted by .topbar).
        const probe = document.createElement('div')
        probe.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;pointer-events:none'
        document.querySelector('.mo-lower').appendChild(probe)
        const fixedTop = probe.getBoundingClientRect().top
        probe.remove()
        return { barRight: bar.right, easeRight: ease.right, easeBtns, leftRight: left.right, hasTablist: Boolean(tablist), leftTabs, preRight: preRect?.right ?? null, fixedTop }
      })
      assert.equal(m.fixedTop, 0, `Fixed overlays inside .mo-lower were shifted to top=${m.fixedTop}px`)
      assert.ok(m.hasTablist, 'Motion left panel exposes role="tablist"')
      assert.equal(m.leftTabs.length, 2, 'Motion left panel has 2 tabs')
      for (const tab of m.leftTabs) {
        assert.ok(tab.right <= m.leftRight + 0.5, `Motion tab ${tab.name} clipped (${Math.round(tab.right)} > ${Math.round(m.leftRight)})`)
        assert.ok(tab.reachable, `Motion tab ${tab.name} failed hit test`)
      }
      if (m.preRight != null) assert.ok(m.preRight <= m.leftRight + 0.5, `Precompose button clipped (${Math.round(m.preRight)} > ${Math.round(m.leftRight)})`)
      for (const btn of m.easeBtns) {
        assert.ok(btn.right <= m.easeRight + 0.5 && btn.right <= m.barRight + 0.5, `Ease button ${btn.name} clipped`)
        assert.ok(btn.reachable, `Ease button ${btn.name} failed hit test`)
      }
      // Verify keyboard ArrowRight switches to Presets tab
      await page.locator('.mo-left [role="tab"]', { hasText: 'Compositions' }).focus()
      await page.keyboard.press('ArrowRight')
      await page.waitForTimeout(80)
      const afterArrow = await page.evaluate(() => ({
        active: document.activeElement?.textContent?.trim(),
        selected: document.activeElement?.getAttribute('aria-selected'),
      }))
      assert.equal(afterArrow.active, 'Presets')
      assert.equal(afterArrow.selected, 'true')
      return { leftTabs: m.leftTabs.map(t => t.name), easeCount: m.easeBtns.length }
    })
    if (['split-1024-chat', 'tablet-768'].includes(label)) {
      await page.screenshot({ path: path.join(out, `motion-${label}.png`) })
    }
    await context.close()
  }

  // 3. SideTabs keyboard navigation & focus preservation + Modal dialog Escape/Tab focus traps
  {
    const { context, page } = await openContext(browser, { width: 1280, height: 720 }, false)
    await page.evaluate(() => window.fixture.set({ page: 'edit', selection: ['v1'], chatOpen: true, sideTab: 'assistant' }))
    await page.locator('.side-tabs').first().waitFor()
    await page.waitForTimeout(150)

    await check('SideTabs support arrow navigation and preserve focus across Assistant/Inspector switches', async () => {
      const first = page.locator('.chat .side-tabs [role="tab"][data-side-tab="assistant"]')
      await first.focus()
      const initial = await page.evaluate(() => {
        const tabs = [...document.querySelectorAll('.chat .side-tabs [role="tab"]')]
        return tabs.map(t => ({ text: t.textContent, tabIndex: t.tabIndex, controls: t.getAttribute('aria-controls'), selected: t.getAttribute('aria-selected') }))
      })
      assert.deepEqual(initial, [
        { text: 'Assistant', tabIndex: 0, controls: 'editor-assistant', selected: 'true' },
        { text: 'Inspector', tabIndex: -1, controls: 'edit-panel-inspector', selected: 'false' },
      ])
      await page.keyboard.press('ArrowRight')
      await page.waitForTimeout(100)
      const onInspector = await page.evaluate(() => ({
        sideTab: window.fixture.store.sideTab,
        activeText: document.activeElement?.textContent?.trim(),
        activeRole: document.activeElement?.getAttribute('role'),
        inInspector: Boolean(document.activeElement?.closest('.edit-inspector-pane')),
      }))
      assert.equal(onInspector.sideTab, 'inspector')
      assert.equal(onInspector.activeText, 'Inspector')
      assert.equal(onInspector.activeRole, 'tab')
      assert.equal(onInspector.inInspector, true)

      await page.keyboard.press('ArrowLeft')
      await page.waitForTimeout(100)
      const backToAssistant = await page.evaluate(() => ({
        sideTab: window.fixture.store.sideTab,
        activeText: document.activeElement?.textContent?.trim(),
        inChat: Boolean(document.activeElement?.closest('.chat')),
      }))
      assert.equal(backToAssistant.sideTab, 'assistant')
      assert.equal(backToAssistant.activeText, 'Assistant')
      assert.equal(backToAssistant.inChat, true)

      // Clicking the Inspector tab must also preserve focus on the newly visible Inspector tab, not drop to body
      await page.locator('.chat .side-tabs [role="tab"][data-side-tab="inspector"]').click()
      await page.waitForTimeout(100)
      const afterClick = await page.evaluate(() => ({
        activeTag: document.activeElement?.tagName,
        activeText: document.activeElement?.textContent?.trim(),
        inInspector: Boolean(document.activeElement?.closest('.edit-inspector-pane')),
      }))
      assert.equal(afterClick.activeTag, 'BUTTON')
      assert.equal(afterClick.activeText, 'Inspector')
      assert.equal(afterClick.inInspector, true)
      // Same-frame modal open after clicking a SideTab must not have focus stolen back by the rAF.
      await page.evaluate(() => {
        document.querySelector('.edit-inspector-pane .side-tabs [role="tab"][data-side-tab="assistant"]').click()
        window.fixture.set({ settingsOpen: true })
      })
      await page.locator('.settings-dialog').waitFor()
      await page.waitForTimeout(100)
      const modalKeptFocus = await page.evaluate(() => Boolean(document.activeElement?.closest('.settings-dialog')))
      assert.equal(modalKeptFocus, true, 'Pending SideTabs rAF must not steal focus from a newly opened modal')
      await page.evaluate(() => window.fixture.set({ settingsOpen: false }))
      await page.waitForTimeout(60)
      return { onInspector, backToAssistant, afterClick, modalKeptFocus }
    })

    await check('Settings dialog keeps Tab trapped and closes on Escape after clicking heading text', async () => {
      const btn = page.locator('button.settings-entry')
      await btn.focus()
      await btn.click()
      await page.locator('.settings-dialog').waitFor()
      await page.waitForTimeout(120)
      await page.locator('#settings-title').click()
      await page.keyboard.press('Shift+Tab')
      const shiftTabInDialog = await page.evaluate(() => Boolean(document.activeElement?.closest('.settings-dialog')))
      assert.equal(shiftTabInDialog, true, 'Shift+Tab after heading click stays inside Settings')
      await page.locator('#settings-title').click()
      await page.keyboard.press('Escape')
      await page.waitForTimeout(100)
      const afterEsc = await page.evaluate(() => ({
        open: Boolean(document.querySelector('.settings-dialog')),
        returned: document.activeElement?.classList?.contains('settings-entry') || false,
      }))
      assert.equal(afterEsc.open, false, 'Escape closes Settings after clicking heading text')
      assert.equal(afterEsc.returned, true, 'Focus returns to Settings button on close')
      return afterEsc
    })

    await check('Keyboard shortcuts dialog keeps Tab trapped and closes on Escape after clicking heading text', async () => {
      const btn = page.locator('button[aria-label="Keyboard shortcuts"]')
      await btn.focus()
      await btn.click()
      await page.locator('.modal.keys').waitFor()
      await page.waitForTimeout(100)
      await page.locator('#keyboard-title').click()
      await page.keyboard.press('Tab')
      const tabInDialog = await page.evaluate(() => Boolean(document.activeElement?.closest('.modal.keys')))
      assert.equal(tabInDialog, true, 'Tab after heading click stays inside Keyboard shortcuts')
      await page.locator('#keyboard-title').click()
      await page.keyboard.press('Escape')
      await page.waitForTimeout(100)
      const afterEsc = await page.evaluate(() => ({
        open: Boolean(document.querySelector('.modal.keys')),
        returned: document.activeElement?.getAttribute('aria-label') === 'Keyboard shortcuts',
      }))
      assert.equal(afterEsc.open, false)
      assert.equal(afterEsc.returned, true)
      return afterEsc
    })

    await check('Assistant sharing review keeps Tab trapped and handles Escape after clicking heading text', async () => {
      await page.evaluate(() => {
        window.__declined = 0
        window.fixture.set({
          assistantSharingReviewOpen: true,
          assistantSharingReview: {
            scope: {
              providers: ['anthropic'],
              models: [{ provider: 'anthropic', model: 'claude-sonnet' }],
              companion: 'http://127.0.0.1:4870/',
              classes: ['prompt', 'project_context'],
            },
          },
          assistantSharingActions: {
            allow: () => {},
            decline: () => { window.__declined++; window.fixture.set({ assistantSharingReview: null, assistantSharingReviewOpen: false }) },
            stop: () => {},
          },
        })
      })
      await page.locator('.assistant-sharing-dialog').waitFor()
      await page.waitForTimeout(100)
      await page.locator('#assistant-sharing-title').click()
      await page.keyboard.press('Tab')
      const tabInDialog = await page.evaluate(() => Boolean(document.activeElement?.closest('.assistant-sharing-dialog')))
      assert.equal(tabInDialog, true, 'Tab after heading click stays inside Assistant sharing review')
      await page.locator('#assistant-sharing-title').click()
      await page.keyboard.press('Escape')
      await page.waitForTimeout(100)
      const afterEsc = await page.evaluate(() => ({
        declined: window.__declined,
        open: Boolean(document.querySelector('.assistant-sharing-dialog')),
      }))
      assert.equal(afterEsc.declined, 1)
      assert.equal(afterEsc.open, false)
      return afterEsc
    })

    await context.close()
  }
} finally {
  await browser.close()
}

await fs.writeFile(path.join(out, 'result.json'), JSON.stringify({ sourceRoot: root, checks: results, pageErrors: failures, missingResources: missing }, null, 2) + '\n')
console.log(JSON.stringify(results.map(({ name, pass, error }) => ({ name, pass, error })), null, 2))
assert.deepEqual(failures, [])
assert.deepEqual(missing, [])
assert.ok(results.every(r => r.pass), 'Wave 3 editor layout & a11y regression failed')
