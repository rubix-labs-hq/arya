// Behavioral and contract regression tests for Wave 4 editor UI, responsive layout, keyboard navigation, and accessibility fixes.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import fs from 'node:fs/promises'
import vm from 'node:vm'
import test from 'node:test'
import { h } from 'preact'
import htm from 'htm'
import { Icon } from '../web/ui/icons.js'
import { assistantState } from '../web/ui/assistant-state.js'
import { assistantActivity } from '../web/ui/assistant-activity.js'

const read = rel => readFileSync(new URL(`../web/${rel}`, import.meta.url), 'utf8')
const stylesCSS = read('styles.css')
const assistantCSS = read('ui/assistant.css')
const phoneCSS = read('ui/phone.css')
const motionCSS = read('ui/motion/motion.css')
const deliverJS = read('ui/deliver.js')
const colorJS = read('ui/color.js')
const menuJS = read('ui/menu.js')
const appJS = read('ui/app.js')

const moduleURL = text => 'data:text/javascript;base64,' + Buffer.from(text).toString('base64')
const walk = (node, out = []) => {
  if (Array.isArray(node)) node.forEach(child => walk(child, out))
  else if (node && typeof node === 'object') { out.push(node); walk(node.props?.children, out) }
  return out
}
const mediaBlock = (css, header) => {
  const start = css.indexOf(`${header} {`)
  assert.notEqual(start, -1, `missing ${header}`)
  for (let i = css.indexOf('{', start), depth = 0; i < css.length; i++) {
    if (css[i] === '{') depth++
    else if (css[i] === '}' && --depth === 0) return css.slice(start, i + 1)
  }
  assert.fail(`unterminated ${header}`)
}

test('Deliver page unsticks .deliver-actions on narrow viewports (<=660px) and wires form labels and Range state', () => {
  const narrow = mediaBlock(stylesCSS, '@media (max-width: 660px)')
  assert.match(narrow, /\.deliver-settings \{[^}]*overflow: visible;/)
  assert.match(narrow, /\.deliver-actions \{[^}]*position: static;[^}]*bottom: auto;/)
  assert.match(stylesCSS, /\.field > label, \.field > \.field-label \{/)

  assert.match(deliverJS, /<label for="deliver-file-name">File name<\/label><input id="deliver-file-name"/)
  assert.match(deliverJS, /<label for="deliver-resolution">Resolution<\/label><select id="deliver-resolution"/)
  assert.match(deliverJS, /<label for="deliver-fps">Frame rate<\/label><select id="deliver-fps"/)
  assert.match(deliverJS, /id="deliver-range-label">Range<\/span><div class="seg" role="group" aria-labelledby="deliver-range-label">/)
  assert.match(deliverJS, /aria-pressed=\$\{rangeMode === 'all'\}/)
  assert.match(deliverJS, /aria-pressed=\$\{rangeMode === 'range'\}/)
})

test('Color palette tabs expose WAI-ARIA tablist navigation and Curves/Look buttons expose pressed states', () => {
  assert.match(colorJS, /class="palette-tabs" role="tablist" aria-label="Color palettes"/)
  assert.match(colorJS, /role="tab" data-palette=\$\{k\} aria-selected=\$\{tab === k\} tabIndex=\$\{tab === k \? 0 : -1\}/)
  assert.match(colorJS, /PALETTES\.filter\(\(\[k\]\) => usable\[k\]\)/)
  assert.match(colorJS, /\['ArrowLeft', 'ArrowRight', 'Home', 'End'\]\.includes\(event\.key\)/)
  assert.match(colorJS, /class="look-grid" role="group" aria-label="Look"/)
  assert.match(colorJS, /aria-pressed=\$\{\(g\.look \?\? 'none'\) === l\}/)
  assert.match(colorJS, /class="seg" role="group" aria-label="Curve channel"/)
  assert.match(colorJS, /aria-pressed=\$\{channel === k\} aria-label=\$\{channelNames\[k\]\}/)
})

test('PhonePanelControls tablist executes Home, End, ArrowLeft and ArrowRight navigation', async () => {
  const storeURL = moduleURL('export const set=()=>{};export const useStore=()=>({selection:[]});export const viewProject=()=>({tracks:[]});')
  const hooksURL = moduleURL('export const useEffect=()=>{};export const useRef=v=>({current:v});export const useState=v=>[v,()=>{}];')
  let src = await fs.readFile(new URL('../web/ui/phone.js', import.meta.url), 'utf8')
  for (const [from, to] of [['preact/hooks', hooksURL], ['preact', import.meta.resolve('preact')], ['htm', import.meta.resolve('htm')], ['./store.js', storeURL]]) {
    src = src.replaceAll(`'${from}'`, JSON.stringify(to))
  }
  const { PhonePanelControls } = await import(moduleURL(src))
  let current = 'timeline'
  const focused = []
  const tablist = () => walk(PhonePanelControls({ panel: current, setPanel: next => { current = next } })).find(n => n.props?.role === 'tablist')
  const press = key => {
    let prevented = false
    const currentTarget = { querySelector: sel => ({ focus: () => focused.push(sel) }) }
    tablist().props.onKeyDown({ key, preventDefault: () => { prevented = true }, currentTarget })
    return prevented
  }
  assert.equal(press('End'), true)
  assert.equal(current, 'inspector')
  assert.equal(focused.at(-1), '[data-panel="inspector"]')
  assert.equal(press('Home'), true)
  assert.equal(current, 'timeline')
  assert.equal(focused.at(-1), '[data-panel="timeline"]')
  assert.equal(press('ArrowLeft'), true)
  assert.equal(current, 'inspector')
})

test('Context menu submenus handle Home, End and ArrowRight without escaping to the parent menu', () => {
  const subBlock = menuJS.slice(menuJS.indexOf('const renderSub ='), menuJS.indexOf('return html`\n    <div ref=${menuRef}'))
  assert.match(subBlock, /e\.key === 'Home'[\s\S]*stopPropagation\(\)[\s\S]*focusItem\(list, 0\)/)
  assert.match(subBlock, /e\.key === 'End'[\s\S]*stopPropagation\(\)[\s\S]*focusItem\(list, list\.length - 1\)/)
  assert.match(subBlock, /e\.key === 'ArrowRight'[\s\S]*stopPropagation\(\)/)
})

test('ScrollTabs MoreMenu handles ArrowUp from the menu container and document-level Escape', async () => {
  const hooksURL = moduleURL(['useState', 'useRef', 'useEffect', 'useLayoutEffect'].map(name => `export const ${name}=(...a)=>globalThis.__w4TabHooks.${name}(...a);`).join(''))
  let src = await fs.readFile(new URL('../web/ui/scroll-tabs.js', import.meta.url), 'utf8')
  for (const [from, to] of [['preact/hooks', hooksURL], ['preact', import.meta.resolve('preact')], ['htm', import.meta.resolve('htm')], ['./icons.js', new URL('../web/ui/icons.js', import.meta.url).href]]) {
    src = src.replaceAll(`'${from}'`, JSON.stringify(to))
  }
  const { ScrollTabs } = await import(moduleURL(src))
  class Scope {
    slots = []; index = 0; queue = []
    useState = initial => { const s = this.slot(() => ({ value: initial })); return [s.value, next => { s.value = typeof next === 'function' ? next(s.value) : next }] }
    useRef = initial => this.slot(() => ({ current: initial }))
    useEffect = (run, deps) => { const s = this.slot(() => ({})); if (!deps || !s.deps || deps.some((d, k) => d !== s.deps[k])) { s.deps = deps; this.queue.push(() => { s.cleanup?.(); s.cleanup = run() }) } }
    useLayoutEffect = (run, deps) => this.useEffect(run, deps)
    slot(make) { const i = this.index++; return (this.slots[i] ??= make()) }
    unmount() { for (const s of this.slots) s?.cleanup?.() }
  }
  const listeners = new Map()
  const doc = {
    activeElement: null,
    addEventListener: (t, fn) => listeners.set(t, fn),
    removeEventListener: (t, fn) => { if (listeners.get(t) === fn) listeners.delete(t) },
    querySelectorAll: () => [],
  }
  const focusable = id => ({ id, focus() { doc.activeElement = this } })
  const moreEl = { ...focusable('more'), getBoundingClientRect: () => ({ right: 300, bottom: 40 }), contains: () => false }
  const stripScope = new Scope(), menuScope = new Scope()
  const prevDoc = globalThis.document, prevRO = globalThis.ResizeObserver
  Object.assign(globalThis, { document: doc, ResizeObserver: class { observe() {} disconnect() {} }, innerWidth: 1280, innerHeight: 720 })
  try {
    const tabs = [['a', 'A'], ['b', 'B'], ['c', 'C'], ['d', 'D']]
    const renderStrip = () => {
      globalThis.__w4TabHooks = stripScope; stripScope.index = 0
      const tree = ScrollTabs({ tabs, value: 'a', onChange() {}, label: 'Test', overflow: 'menu' })
      for (const n of walk(tree)) {
        if (!n.ref) continue
        if (String(n.props?.class ?? '').includes('tab-more')) n.ref.current = moreEl
        else n.ref.current = { clientWidth: 0, querySelector: () => null, querySelectorAll: () => [], children: [] }
      }
      stripScope.queue.splice(0).forEach(fn => fn())
      return tree
    }
    renderStrip()
    stripScope.slots.find(s => typeof s?.value === 'string').value = 'b|c|d'
    let tree = renderStrip()
    walk(tree).find(n => n.type === 'button' && n.props['aria-haspopup'] === 'menu').props.onClick()
    tree = renderStrip()
    const menuNode = walk(tree).find(n => typeof n.type === 'function' && n.type.name === 'MoreMenu')
    const items = menuNode.props.items.map(([id]) => focusable(id))
    const listEl = { querySelector: () => items[0], querySelectorAll: () => items, contains: target => items.includes(target) }
    globalThis.__w4TabHooks = menuScope; menuScope.index = 0
    const out = menuNode.type(menuNode.props)
    assert.equal(out.props.tabIndex, '-1')
    out.ref.current = listEl
    menuScope.queue.splice(0).forEach(fn => fn())
    // Simulate clicking menu padding (activeElement is listEl, not one of items) -> ArrowUp focuses last item
    doc.activeElement = listEl
    out.props.onKeyDown({ key: 'ArrowUp', preventDefault() {}, stopPropagation() {} })
    assert.equal(doc.activeElement, items[2], 'ArrowUp from menu container focuses last item')
    // Simulate focus dropped to body -> document capture Escape closes menu and restores focus to More
    doc.activeElement = { tagName: 'BODY' }
    let prevented = false, stopped = false
    listeners.get('keydown')({ key: 'Escape', preventDefault: () => { prevented = true }, stopPropagation: () => { stopped = true } })
    assert.equal(prevented, true)
    assert.equal(stopped, true)
    assert.equal(doc.activeElement, moreEl, 'document Escape restores focus to More button')
    menuScope.unmount()
    assert.equal(listeners.has('keydown'), false, 'unmounted menu cleans up keydown listener')
  } finally {
    globalThis.document = prevDoc
    globalThis.ResizeObserver = prevRO
    delete globalThis.__w4TabHooks
  }
})

test('Compact TopBar More menu keeps open on null relatedTarget, closes on outside focusin/pointerdown, and skips Escape when compact toggle is hidden', () => {
  const listeners = new Map()
  let compactVisible = true, focusedTrigger = 0, nestedLayoutOpen = false
  const store = { project: { name: 'Ferry', width: 1080, height: 1920, fps: 30 }, version: 1, root: '/x', recovery: { status: 'valid' }, jobs: [], caps: {}, claude: { state: 'idle' }, connected: true, refs: [], page: 'edit', history: { undo: 0, redo: 0 } }
  const states = [], refs = [], effects = []
  let sIdx = 0, rIdx = 0, eIdx = 0
  const doc = {
    addEventListener: (t, fn) => listeners.set(t, fn),
    removeEventListener: (t, fn) => { if (listeners.get(t) === fn) listeners.delete(t) },
    querySelectorAll: () => [],
  }
  const ctx = vm.createContext({
    html: htm.bind(h), h, Icon, assistantState, assistantActivity, store, host: { kind: 'http' },
    queueMicrotask: fn => fn(), globalThis: { document: doc },
    useStore: () => store,
    useState: init => { const i = sIdx++; if (states.length <= i) states.push(init); return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }] },
    useRef: init => { const i = rIdx++; if (refs.length <= i) refs.push({ current: init }); return refs[i] },
    useEffect: (fn, deps) => { const i = eIdx++; if (!effects[i]) effects[i] = { fn, deps, ran: false } },
    showRecovery() {}, api: async () => ({}), set() {}, toast() {}, PAGES: [['edit', 'Edit', '⇧2', 20]], registry: { pages: [] }, ScrollTabs() {}, LayoutMenu() {},
  })
  vm.runInContext(appJS.match(/function TopBar\([^]*?\n}\n/)[0], ctx)
  const insideNode = { id: 'inside' }, outsideNode = { id: 'outside' }
  const render = () => {
    sIdx = rIdx = eIdx = 0
    const tree = ctx.TopBar()
    const tools = walk(tree).find(n => String(n.props?.class ?? '').includes('topbar-action-tools'))
    const trigger = walk(tree).find(n => String(n.props?.class ?? '').includes('compact-actions-toggle'))
    tools.ref.current = { contains: target => target === insideNode, querySelector: sel => (sel === '.workspace-options' && nestedLayoutOpen ? {} : null) }
    trigger.ref.current = { getClientRects: () => (compactVisible ? [{}] : []), focus: () => { focusedTrigger++ } }
    for (const eff of effects) { if (!eff.ran) { eff.ran = true; eff.cleanup = eff.fn() } }
    return { tools, trigger }
  }
  let { tools, trigger } = render()
  trigger.props.onClick()
  ;({ tools, trigger } = render())
  assert.equal(trigger.props['aria-expanded'], true)

  // Null relatedTarget (e.g. clicking padding or disabled Undo) must NOT close the menu
  tools.props.onFocusOut({ currentTarget: { contains: () => false }, relatedTarget: null })
  ;({ tools, trigger } = render())
  assert.equal(trigger.props['aria-expanded'], true, 'internal null relatedTarget keeps More open')

  // Nested Layout popover defers Escape
  nestedLayoutOpen = true
  let escPrevented = false
  listeners.get('keydown')({ key: 'Escape', preventDefault: () => { escPrevented = true }, stopPropagation() {} })
  assert.equal(escPrevented, false, 'Escape defers when nested .workspace-options is open')
  nestedLayoutOpen = false

  // Widening past 899px hides compact toggle -> Escape must NOT be swallowed
  compactVisible = false
  listeners.get('keydown')({ key: 'Escape', preventDefault: () => { escPrevented = true }, stopPropagation() {} })
  assert.equal(escPrevented, false, 'hidden compact toggle does not swallow Escape after resize')
  compactVisible = true

  // Focus moving outside via focusin closes More
  listeners.get('focusin')({ target: outsideNode })
  ;({ tools, trigger } = render())
  assert.equal(trigger.props['aria-expanded'], false, 'external focusin closes More')

  // Reopen and verify Escape closes and restores focus to trigger
  trigger.props.onClick()
  ;({ tools, trigger } = render())
  listeners.get('keydown')({ key: 'Escape', preventDefault: () => { escPrevented = true }, stopPropagation() {} })
  ;({ tools, trigger } = render())
  assert.equal(escPrevented, true)
  assert.equal(trigger.props['aria-expanded'], false)
  assert.equal(focusedTrigger, 1)

  // Reopen and verify outside pointerdown closes More without stealing focus
  trigger.props.onClick()
  ;({ tools, trigger } = render())
  listeners.get('pointerdown')({ target: insideNode })
  ;({ tools, trigger } = render())
  assert.equal(trigger.props['aria-expanded'], true)
  listeners.get('pointerdown')({ target: outsideNode })
  ;({ tools, trigger } = render())
  assert.equal(trigger.props['aria-expanded'], false)
  assert.equal(focusedTrigger, 1)
  effects.forEach(e => e.cleanup?.())
})

test('Editor stylesheets preserve active tabs, toggles, switches, disabled contrast, and focus rings in forced-colors mode', () => {
  const mainFC = mediaBlock(stylesCSS, '@media (forced-colors: active)')
  assert.match(mainFC, /:not\(:disabled\)/)
  assert.match(mainFC, /background: Highlight !important;/)
  assert.match(mainFC, /color: HighlightText !important;/)
  assert.match(mainFC, /button:disabled[\s\S]*background: ButtonFace !important;[\s\S]*color: GrayText !important;/)
  assert.match(mainFC, /\.bar \{ border: 1px solid ButtonBorder; \}/)
  assert.match(mainFC, /\.job\.done \.bar div \{ forced-color-adjust: none; background: Highlight !important; \}/)
  assert.match(mainFC, /outline: 2px solid Highlight;/)

  const assistFC = mediaBlock(assistantCSS, '@media (forced-colors: active)')
  assert.match(assistFC, /\.side-tabs button\[aria-selected="true"\]:not\(:disabled\)/)
  assert.match(assistFC, /\.topbar \.assistant-entry\[data-state="working"\]:not\(\.on\)::before \{[^}]*border: 2px solid Highlight;/)
  assert.match(assistFC, /\.assistant-switch \{[^}]*border: 1px solid ButtonBorder;/)
  assert.match(assistFC, /input:checked \+ \.assistant-switch \{[^}]*background: Highlight;/)

  const phoneFC = mediaBlock(phoneCSS, '@media (forced-colors: active)')
  assert.match(phoneFC, /\.phone-switch button\[aria-selected="true"\]:not\(:disabled\)/)

  const motionFC = mediaBlock(motionCSS, '@media (forced-colors: active)')
  assert.match(motionFC, /\.mt-lbar\.sel/)
})
