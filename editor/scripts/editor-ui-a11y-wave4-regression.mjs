// Real-browser regression for Wave 4 editor UI, responsive layout, keyboard navigation, and accessibility fixes:
// 1. Deliver mobile layout unsticks .deliver-actions at <=660px so form controls are never covered, and wires form labels & Range pressed states.
// 2. Color palette tabs expose role="tablist"/role="tab", skip disabled palettes on arrow/Home/End navigation, and Curves/Look expose aria-pressed; PhonePanelControls supports Home/End.
// 3. Context menu submenus keep Home/End inside the submenu, and ScrollTabs MoreMenu closes on Escape even after clicking non-interactive menu padding.
// 4. Compact TopBar More menu stays open when clicking internal padding/disabled buttons and closes on outside click or Escape (deferring to nested Layout menu).
// 5. Forced-colors (Windows High Contrast) mode preserves active tabs, pressed toggles, delivery presets, assistant Preview switch, and focus rings.
// Usage: node scripts/editor-ui-a11y-wave4-regression.mjs <editor root> <output folder>
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const root = path.resolve(process.argv[2]), out = path.resolve(process.argv[3])
await fs.mkdir(out, { recursive: true })
const { chromium } = await import(process.env.ARYA_PLAYWRIGHT_MODULE || 'playwright')
const { newProject } = await import(pathToFileURL(path.join(root, 'core/project.js')))

const project = newProject('Wave 4 UI & A11y')
project.assets['clip1.mp4'] = { id: 'clip1.mp4', name: 'Interview_A.mp4', kind: 'video', dur: 12, w: 1920, h: 1080, fps: 30, hasAudio: true, hasVideo: true }
project.assets['audio1.wav'] = { id: 'audio1.wav', name: 'Voiceover_Main.wav', kind: 'audio', dur: 10, hasAudio: true, hasVideo: false }
project.tracks[1].clips.push({ id: 'v2', kind: 'video', src: 'clip1.mp4', start: 0, dur: 8, in: 0 })
project.tracks[2].clips.push({ id: 'v1', kind: 'title', start: 0, dur: 6, title: { text: 'Opening Title', size: 96 } })
project.tracks[3].clips.push({ id: 'a1', kind: 'audio', src: 'audio1.wav', start: 0, dur: 8, in: 0 })

const plugins = (await fs.readdir(path.join(root, 'web/ui/plugins'))).filter(f => f.endsWith('.js')).sort()
const fixture = `await import('/main.js');const {set,store}=await import('/ui/store.js');window.fixture={set,store};window.ready=true;`
const types = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.svg': 'image/svg+xml', '.json': 'application/json', '.woff2': 'font/woff2', '.png': 'image/png' }
const failures = [], missing = [], results = []

async function serve(route) {
  const pathname = new URL(route.request().url()).pathname
  const json = data => route.fulfill({ contentType: 'application/json', body: JSON.stringify(data) })
  if (pathname.startsWith('/api/')) {
    if (pathname === '/api/project') return json({ project, version: 1, root: '/disposable/wave4', history: { undo: 0, redo: 0 }, jobs: [] })
    if (pathname === '/api/events') return route.fulfill({ contentType: 'text/event-stream', body: 'event: hello\ndata: {}\n\n' })
    if (pathname === '/api/files') return json({ dir: '', entries: [] })
    if (pathname === '/api/luts') return json({ luts: [] })
    if (pathname === '/api/assistant/status') return json({ ready: true, loading: false, checkedAt: Date.now(), provider: 'claude-code', model: 'sonnet', configured: true, providers: [{ id: 'claude-code', name: 'Claude Code', installed: true, authenticated: true, available: true }] })
    if (pathname === '/api/caps') return json({ host: 'http', encoders: ['h264'], assistant: { ready: true } })
    if (pathname === '/api/renders') return json({ renders: [] })
    if (pathname === '/api/strip') return json({ error: 'none' })
    return json({})
  }
  if (pathname === '/media') return route.fulfill({ status: 204, body: '' })
  if (pathname === '/fixture.js') return route.fulfill({ contentType: 'text/javascript', body: fixture })
  if (pathname === '/ui/plugins-index.js') return route.fulfill({ contentType: 'text/javascript', body: plugins.map(f => `import './plugins/${f}'`).join('\n') })
  const relative = pathname.startsWith('/vendor/') ? 'node_modules/' + pathname.slice(8) : pathname.startsWith('/core/') ? pathname.slice(1) : 'web' + (pathname === '/' ? '/index.html' : pathname)
  try {
    let body = await fs.readFile(path.join(root, relative))
    if (pathname === '/') body = Buffer.from(body.toString().replace('src="/main.js"', 'src="/fixture.js"'))
    return route.fulfill({ contentType: types[path.extname(relative)] ?? 'application/octet-stream', body })
  } catch { missing.push(pathname); return route.fulfill({ status: 404, body: '' }) }
}

async function openContext(browser, viewport, opts = {}) {
  const context = await browser.newContext({ viewport, hasTouch: opts.hasTouch || false, forcedColors: opts.forcedColors || 'none' })
  context.on('page', p => p.on('pageerror', e => failures.push(e.message)))
  await context.route('**/*', serve)
  const page = await context.newPage()
  await page.goto('http://localhost:4897/')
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
  // 1. Deliver mobile/narrow layout (no sticky overlap) + form labels & Range aria-pressed
  for (const [label, viewport] of [
    ['phone-320', { width: 320, height: 568 }],
    ['phone-375', { width: 375, height: 667 }],
    ['phone-390', { width: 390, height: 844 }],
    ['narrow-640', { width: 640, height: 600 }],
  ]) {
    const { context, page } = await openContext(browser, viewport, { hasTouch: true })
    await page.evaluate(() => window.fixture.set({ page: 'deliver', selection: ['v2'], chatOpen: false }))
    await page.locator('.deliver-settings').waitFor()
    await page.waitForTimeout(160)
    await check(`Deliver controls are uncovered and properly labeled at ${label}`, async () => {
      const m = await page.evaluate(() => {
        const picker = document.querySelector('.deliver-preset-picker select')
        const actions = document.querySelector('.deliver-actions')
        const pr = picker.getBoundingClientRect()
        const ar = actions.getBoundingClientRect()
        const hit = document.elementFromPoint(pr.left + pr.width / 2, pr.top + pr.height / 2)
        const associated = ['deliver-file-name', 'deliver-resolution', 'deliver-fps'].map(id => {
          const el = document.getElementById(id)
          return { id, labels: el?.labels?.length ?? 0 }
        })
        const rangeGroup = document.querySelector('.deliver-settings .seg[role="group"]')
        const rangeButtons = [...(rangeGroup?.querySelectorAll('button') ?? [])].map(b => ({
          text: b.textContent.trim(),
          pressed: b.getAttribute('aria-pressed'),
        }))
        return {
          actionsPosition: getComputedStyle(actions).position,
          pickerBottom: Math.round(pr.bottom),
          actionsTop: Math.round(ar.top),
          pickerReachable: Boolean(hit && picker.contains(hit)),
          associated,
          rangeLabelledBy: rangeGroup?.getAttribute('aria-labelledby'),
          rangeButtons,
        }
      })
      assert.equal(m.actionsPosition, 'static', '.deliver-actions must be static at <=660px')
      assert.ok(m.pickerReachable, 'Preset select must pass elementFromPoint hit test')
      assert.ok(m.actionsTop >= m.pickerBottom, `Render actions (${m.actionsTop}) must sit below preset picker (${m.pickerBottom})`)
      for (const a of m.associated) assert.equal(a.labels, 1, `${a.id} must have 1 associated <label>`)
      assert.equal(m.rangeLabelledBy, 'deliver-range-label')
      assert.deepEqual(m.rangeButtons, [
        { text: 'Entire timeline', pressed: 'true' },
        { text: 'In → Out', pressed: 'false' },
      ])
      return m
    })
    await context.close()
  }

  // 2. Color palette tabs ARIA + keyboard navigation (skipping disabled tabs) & Curves/Look pressed states
  {
    const { context, page } = await openContext(browser, { width: 1440, height: 900 })
    await page.evaluate(() => window.fixture.set({ page: 'color', selection: ['v2'], chatOpen: false }))
    await page.locator('.palette-tabs').waitFor()
    await page.waitForTimeout(160)
    await check('Color palette tabs expose tablist keyboard navigation (skipping disabled tabs) and Curves/Look pressed states', async () => {
      const initial = await page.evaluate(() => {
        const list = document.querySelector('.palette-tabs')
        const tabs = [...list.querySelectorAll('[role="tab"]')].map(t => ({
          id: t.dataset.palette, selected: t.getAttribute('aria-selected'), tabIndex: t.tabIndex, disabled: t.disabled,
        }))
        const lookPressed = [...document.querySelectorAll('.look-grid button[aria-pressed="true"]')].map(b => b.textContent.trim())
        const curveBtns = [...document.querySelectorAll('.curves .seg[role="group"] button[aria-pressed]')].map(b => ({
          label: b.getAttribute('aria-label'), pressed: b.getAttribute('aria-pressed'),
        }))
        return { role: list.getAttribute('role'), label: list.getAttribute('aria-label'), tabs, lookPressed, curveBtns }
      })
      assert.equal(initial.role, 'tablist')
      assert.equal(initial.label, 'Color palettes')
      assert.equal(initial.tabs.length, 7)
      assert.equal(initial.tabs[0].selected, 'true')
      assert.equal(initial.tabs[0].tabIndex, 0)
      assert.ok(initial.tabs.slice(1).every(t => t.tabIndex === -1), 'roving tabIndex on palette tabs')
      assert.equal(initial.lookPressed.length, 1)
      assert.equal(initial.curveBtns.length, 4)
      assert.equal(initial.curveBtns[0].label, 'Master curve')
      assert.equal(initial.curveBtns[0].pressed, 'true')

      // ArrowRight from Primaries skips disabled Qualifier & Window and lands on Node
      await page.locator('.palette-tabs [data-palette="primaries"]').focus()
      await page.keyboard.press('ArrowRight')
      await page.waitForTimeout(60)
      const afterRight = await page.evaluate(() => ({
        focused: document.activeElement?.dataset?.palette,
        selected: document.activeElement?.getAttribute('aria-selected'),
      }))
      assert.deepEqual(afterRight, { focused: 'node', selected: 'true' })

      // End jumps to LUT & reference; Home returns to Primaries
      await page.keyboard.press('End')
      await page.waitForTimeout(60)
      const afterEnd = await page.evaluate(() => document.activeElement?.dataset?.palette)
      assert.equal(afterEnd, 'look-tools')
      await page.keyboard.press('Home')
      await page.waitForTimeout(60)
      const afterHome = await page.evaluate(() => document.activeElement?.dataset?.palette)
      assert.equal(afterHome, 'primaries')
      return { afterRight, afterEnd, afterHome }
    })
    await context.close()
  }

  // 3. PhonePanelControls Home and End key navigation
  {
    const { context, page } = await openContext(browser, { width: 390, height: 844 }, { hasTouch: true })
    await page.evaluate(() => window.fixture.set({ page: 'edit', selection: ['v2'], chatOpen: false }))
    await page.locator('.phone-switch').waitFor()
    await page.waitForTimeout(140)
    await check('PhonePanelControls tablist handles End and Home keys', async () => {
      await page.locator('#phone-tab-timeline').focus()
      await page.keyboard.press('End')
      await page.waitForTimeout(60)
      const afterEnd = await page.evaluate(() => ({ id: document.activeElement?.id, selected: document.activeElement?.getAttribute('aria-selected') }))
      assert.deepEqual(afterEnd, { id: 'phone-tab-inspector', selected: 'true' })
      await page.keyboard.press('Home')
      await page.waitForTimeout(60)
      const afterHome = await page.evaluate(() => ({ id: document.activeElement?.id, selected: document.activeElement?.getAttribute('aria-selected') }))
      assert.deepEqual(afterHome, { id: 'phone-tab-timeline', selected: 'true' })
      return { afterEnd, afterHome }
    })
    await context.close()
  }

  // 4. ContextMenu submenu Home/End & ScrollTabs MoreMenu Escape after clicking non-interactive menu padding
  {
    const { context, page } = await openContext(browser, { width: 1280, height: 720 })
    await page.evaluate(() => window.fixture.set({ page: 'edit', selection: ['v2'], chatOpen: false }))
    await page.waitForTimeout(180)
    await check('Context menu submenu keeps Home and End focus inside the submenu', async () => {
      await page.locator('.media-card').first().click({ button: 'right' })
      await page.locator('.menu[role="menu"]').waitFor()
      const subBtn = page.locator('.menu .menu-item.has-sub').first()
      await subBtn.focus()
      await page.keyboard.press('ArrowRight')
      await page.waitForTimeout(80)
      await page.keyboard.press('End')
      const afterEnd = await page.evaluate(() => ({
        inSub: Boolean(document.activeElement?.closest('.submenu')),
        isLast: document.activeElement === [...document.querySelectorAll('.submenu button.menu-item:not(:disabled)')].at(-1),
      }))
      await page.keyboard.press('Home')
      const afterHome = await page.evaluate(() => ({
        inSub: Boolean(document.activeElement?.closest('.submenu')),
        isFirst: document.activeElement === document.querySelector('.submenu button.menu-item:not(:disabled)'),
      }))
      await page.keyboard.press('Escape')
      assert.deepEqual(afterEnd, { inSub: true, isLast: true })
      assert.deepEqual(afterHome, { inSub: true, isFirst: true })
      return { afterEnd, afterHome }
    })

    await check('ScrollTabs MoreMenu handles ArrowUp from menu padding and closes on Escape restoring focus', async () => {
      const moreBtn = page.locator('.tab-more').first()
      await moreBtn.click()
      await page.locator('.tab-more-menu').waitFor()
      const box = await page.locator('.tab-more-menu').boundingBox()
      await page.mouse.click(box.x + 2, box.y + 2)
      await page.keyboard.press('ArrowUp')
      const focusedLast = await page.evaluate(() => {
        const items = [...document.querySelectorAll('.tab-more-menu [role="menuitem"]')]
        return items.length > 0 && document.activeElement === items.at(-1)
      })
      assert.equal(focusedLast, true, 'ArrowUp from focused menu container lands on last item')
      await page.mouse.click(box.x + 2, box.y + 2)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(80)
      const state = await page.evaluate(() => ({
        openMenus: document.querySelectorAll('.tab-more-menu').length,
        focusOnMore: Boolean(document.activeElement?.classList?.contains('tab-more')),
      }))
      assert.deepEqual(state, { openMenus: 0, focusOnMore: true })
      return { focusedLast, ...state }
    })
    await context.close()
  }

  // 5. Compact TopBar More action menu stays open on internal clicks / disabled buttons, closes on outside focusin/click/Escape, and does not swallow Escape after widening past 900px
  {
    const { context, page } = await openContext(browser, { width: 390, height: 844 }, { hasTouch: true })
    await page.evaluate(() => window.fixture.set({ page: 'edit', selection: ['v2'], chatOpen: false }))
    await page.locator('.compact-actions-toggle').waitFor()
    await page.waitForTimeout(140)
    await check('Compact TopBar More menu handles internal clicks, external focusin, nested Layout Escape, outside click, and resize', async () => {
      await page.locator('.compact-actions-toggle').click()
      await page.locator('#editor-action-list.open').waitFor()
      const box = await page.locator('#editor-action-list').boundingBox()
      await page.mouse.click(box.x + 3, box.y + 3)
      await page.waitForTimeout(60)
      const afterPadding = await page.locator('#editor-action-list.open').count()
      assert.equal(afterPadding, 1, 'clicking internal padding must not slam More menu shut')

      // Moving focus outside after clicking padding closes the popover
      await page.locator('#ask-arya').focus()
      await page.waitForTimeout(60)
      assert.equal(await page.locator('#editor-action-list.open').count(), 0, 'external focusin closes More menu')

      // Open Layout inside More; first Escape closes Layout only, second Escape closes More and restores focus
      await page.locator('.compact-actions-toggle').click()
      await page.locator('#editor-action-list.open').waitFor()
      await page.locator('#editor-action-list button[aria-label="Layout: customize workspace"]').click()
      await page.locator('.workspace-options').waitFor()
      await page.waitForTimeout(60)
      await page.keyboard.press('Escape')
      await page.waitForTimeout(80)
      assert.equal(await page.locator('.workspace-options').count(), 0, 'first Escape closes nested Layout popover')
      assert.equal(await page.locator('#editor-action-list.open').count(), 1, 'More menu stays open after closing nested Layout popover')

      await page.keyboard.press('Escape')
      await page.waitForTimeout(80)
      assert.equal(await page.locator('#editor-action-list.open').count(), 0, 'second Escape closes More menu')
      const focusBack = await page.evaluate(() => document.activeElement?.classList?.contains('compact-actions-toggle'))
      assert.equal(focusBack, true, 'Escape returns focus to More trigger')

      // Reopen and click outside on viewer canvas -> closes cleanly
      await page.locator('.compact-actions-toggle').click()
      await page.locator('#editor-action-list.open').waitFor()
      await page.mouse.click(20, 300)
      await page.waitForTimeout(80)
      assert.equal(await page.locator('#editor-action-list.open').count(), 0, 'clicking outside closes More menu')

      // Reopen at 390px, widen to 1280px so compact toggle hides -> Escape must still work for Keyboard shortcuts dialog
      await page.locator('.compact-actions-toggle').click()
      await page.locator('#editor-action-list.open').waitFor()
      await page.setViewportSize({ width: 1280, height: 720 })
      await page.waitForTimeout(100)
      await page.locator('button[aria-label="Keyboard shortcuts"]').click()
      await page.locator('#keyboard-title').waitFor()
      await page.keyboard.press('Escape')
      await page.waitForTimeout(80)
      assert.equal(await page.locator('#keyboard-title').count(), 0, 'stale actionsOpen after widening past 900px must not swallow Escape')
      return { afterPadding, focusBack }
    })
    await context.close()
  }

  // 6. Forced-Colors (Windows High Contrast) verification across resting, hover, disabled, icons, curves, strip-clip, and switch
  {
    const { context, page } = await openContext(browser, { width: 1280, height: 720 }, { forcedColors: 'active' })
    await page.evaluate(() => window.fixture.set({ page: 'edit', selection: ['v2'], chatOpen: true, sideTab: 'assistant' }))
    await page.waitForTimeout(180)
    await check('Forced-colors mode preserves paired system colors across resting, hover, disabled, icons, curves, and switch', async () => {
      const sys = await page.evaluate(() => {
        const probe = document.createElement('div')
        probe.style.cssText = 'position:fixed;left:-9999px;forced-color-adjust:none;background:Highlight;color:HighlightText;border:1px solid ButtonBorder;'
        const dis = document.createElement('div')
        dis.style.cssText = 'position:fixed;left:-9999px;forced-color-adjust:none;background:ButtonFace;color:GrayText;'
        document.body.append(probe, dis)
        const ps = getComputedStyle(probe), ds = getComputedStyle(dis)
        const out = { highlight: ps.backgroundColor, highlightText: ps.color, buttonFace: ds.backgroundColor, grayText: ds.color }
        probe.remove(); dis.remove()
        return out
      })

      // Hover an active ghost toggle in .tl-toolbar (Snapping) and active Ask Arya button -> Highlight/HighlightText must survive :hover!
      const snapBtn = page.locator('.tl-toolbar button[aria-label="Snapping"]')
      await snapBtn.hover()
      const snapHover = await snapBtn.evaluate(el => {
        const s = getComputedStyle(el), ico = el.querySelector('.ico')
        return { bg: s.backgroundColor, color: s.color, icoColor: ico ? getComputedStyle(ico).color : null }
      })
      assert.equal(snapHover.bg, sys.highlight, 'hovered active ghost toolbar toggle keeps Highlight background')
      assert.equal(snapHover.color, sys.highlightText, 'hovered active ghost toolbar toggle keeps HighlightText color')
      if (snapHover.icoColor) assert.equal(snapHover.icoColor, sys.highlightText, 'hovered active icon keeps HighlightText color')

      const askBtn = page.locator('#ask-arya')
      await askBtn.hover()
      const askHover = await askBtn.evaluate(el => {
        const s = getComputedStyle(el), ico = el.querySelector('.ico')
        return { bg: s.backgroundColor, color: s.color, icoColor: ico ? getComputedStyle(ico).color : null }
      })
      assert.equal(askHover.bg, sys.highlight, 'hovered active Ask Arya keeps Highlight background')
      assert.equal(askHover.color, sys.highlightText, 'hovered active Ask Arya keeps HighlightText color')
      if (askHover.icoColor) assert.equal(askHover.icoColor, sys.highlightText, 'active Ask Arya icon keeps HighlightText color')

      const editMetrics = await page.evaluate(() => {
        const activeTab = document.querySelector('.workflow-pages [role="tab"][aria-selected="true"]')
        const inactiveTab = document.querySelector('.workflow-pages [role="tab"][aria-selected="false"]')
        const sideActive = document.querySelector('.side-tabs [role="tab"][aria-selected="true"]')
        const switchEl = document.querySelector('.assistant-switch')
        return {
          activeBg: getComputedStyle(activeTab).backgroundColor,
          activeColor: getComputedStyle(activeTab).color,
          inactiveBg: getComputedStyle(inactiveTab).backgroundColor,
          sideBg: getComputedStyle(sideActive).backgroundColor,
          switchBorderW: getComputedStyle(switchEl).borderTopWidth,
        }
      })
      assert.equal(editMetrics.activeBg, sys.highlight)
      assert.equal(editMetrics.activeColor, sys.highlightText)
      assert.notEqual(editMetrics.activeBg, editMetrics.inactiveBg)
      assert.equal(editMetrics.sideBg, sys.highlight)
      assert.equal(editMetrics.switchBorderW, '1px')

      // Deliver: active preset uses Highlight; disabled In -> Out button uses ButtonFace / GrayText (not Highlight!)
      await page.evaluate(() => window.fixture.set({ page: 'deliver', selection: ['v2'], chatOpen: false }))
      await page.locator('.deliver-preset.on').waitFor()
      const deliverCheck = await page.evaluate(() => {
        const preset = document.querySelector('.deliver-preset.on')
        const dis = document.querySelector('.deliver-settings .seg button:disabled')
        return {
          presetBg: getComputedStyle(preset).backgroundColor,
          presetColor: getComputedStyle(preset).color,
          disBg: getComputedStyle(dis).backgroundColor,
          disColor: getComputedStyle(dis).color,
        }
      })
      assert.equal(deliverCheck.presetBg, sys.highlight)
      assert.equal(deliverCheck.presetColor, sys.highlightText)
      assert.notEqual(deliverCheck.disBg, sys.highlight, 'disabled button must not have Highlight background')
      assert.equal(deliverCheck.disColor, sys.grayText, 'disabled button keeps GrayText')

      // Color: active palette tab, active .strip-clip.on (including .strip-name), and active Curves button (beating inline style.color!)
      await page.evaluate(() => window.fixture.set({ page: 'color', selection: ['v2'], chatOpen: false }))
      await page.locator('.palette-tabs [aria-selected="true"]').waitFor()
      const colorCheck = await page.evaluate(() => {
        const tab = document.querySelector('.palette-tabs [aria-selected="true"]')
        const strip = document.querySelector('.strip-clip.on')
        const stripName = strip?.querySelector('.strip-name')
        const curveOn = document.querySelector('.curves .seg button.on')
        return {
          tabBg: getComputedStyle(tab).backgroundColor,
          stripBg: strip ? getComputedStyle(strip).backgroundColor : null,
          stripNameColor: stripName ? getComputedStyle(stripName).color : null,
          curveBg: curveOn ? getComputedStyle(curveOn).backgroundColor : null,
          curveColor: curveOn ? getComputedStyle(curveOn).color : null,
        }
      })
      assert.equal(colorCheck.tabBg, sys.highlight)
      assert.equal(colorCheck.stripBg, sys.highlight, '.strip-clip.on uses Highlight background')
      assert.equal(colorCheck.stripNameColor, sys.highlightText, '.strip-clip.on .strip-name uses HighlightText')
      assert.equal(colorCheck.curveBg, sys.highlight, 'active Curves channel button uses Highlight background')
      assert.equal(colorCheck.curveColor, sys.highlightText, 'active Curves channel button overrides inline color with HighlightText')

      return { highlight: sys.highlight, snapHover, askHover, deliverCheck, colorCheck }
    })
    await context.close()
  }
} finally {
  await browser.close()
}

await fs.writeFile(path.join(out, 'report.json'), JSON.stringify({ results, failures, missing }, null, 2))
console.log(JSON.stringify(results.map(({ name, pass, error }) => ({ name, pass, ...(error ? { error } : {}) })), null, 2))
if (failures.length) throw new Error(`Page errors: ${failures.join('; ')}`)
if (missing.length) throw new Error(`Missing assets: ${missing.join(', ')}`)
if (results.some(r => !r.pass)) process.exit(1)
