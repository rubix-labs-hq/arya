// Contract and unit tests for Wave 3 editor layout, responsive fit, and keyboard/ARIA fixes.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = rel => readFileSync(new URL(`../web/${rel}`, import.meta.url), 'utf8')
const assistantCSS = read('ui/assistant.css')
const motionCSS = read('ui/motion/motion.css')
const motionPage = read('ui/motion/page.js')
const appJS = read('ui/app.js')
const chatJS = read('ui/chat.js')
const settingsJS = read('ui/settings.js')
const sharingJS = read('ui/assistant-sharing.js')
const deliveryPreviewJS = read('ui/delivery-preview.js')
const browserJS = read('ui/browser.js')

test('Edit timeline toolbar wraps cleanly beside the Assistant and SideTabs meet 44px touch targets', () => {
  const midStart = assistantCSS.indexOf('@media (min-width: 901px) and (max-width: 1439px) {')
  assert.notEqual(midStart, -1)
  const mid = assistantCSS.slice(midStart, assistantCSS.indexOf('\n}\n', midStart) + 3)
  assert.doesNotMatch(mid, /\.tl-toolbar \{[^}]*flex-wrap:\s*nowrap/, 'must not force nowrap where split-pane or touch widths clip zoom buttons')
  assert.match(mid, /\.tl-toolbar \{ flex-wrap: wrap; \}/)

  const coarseStart = assistantCSS.indexOf('@media (pointer: coarse), (max-width: 720px) {')
  assert.notEqual(coarseStart, -1)
  const coarse = assistantCSS.slice(coarseStart, assistantCSS.indexOf('\n}\n', coarseStart) + 3)
  assert.match(coarse, /\.side-tabs button \{ min-height: 44px; \}/)
})

test('Motion workspace responds to workspace width without container-type so fixed overlays stay viewport-anchored', () => {
  assert.doesNotMatch(motionCSS, /container-type\s*:/, 'container-type on .page.motion would shift position: fixed overlays (.mt-marquee, .mt-whip, .mt-expr-ref) by topbar height')
  assert.match(motionCSS, /\.mt-bar \{[^}]*flex-wrap: wrap;/)
  assert.match(motionCSS, /\.mt-ease \{[^}]*max-width: 100%;\s*flex-wrap: wrap;/)
  assert.match(motionCSS, /\.mo-pre button \{[^}]*max-width: 100%;\s*white-space: normal;/)
  assert.match(motionCSS, /\.page\.motion\.mo-medium \.mo-upper/)
  assert.match(motionCSS, /\.page\.motion\.mo-narrow \.mo-upper/)
  assert.match(motionCSS, /\.page\.motion\.mo-narrow \.mo-left \.tabs button/)
  assert.match(motionPage, /import \{ useWorkspaceWidth \} from '\.\.\/layout\.js'/)
  assert.match(motionPage, /import \{ ScrollTabs \} from '\.\.\/scroll-tabs\.js'/)
  assert.match(motionPage, /<\$\{ScrollTabs\} tabs=\$\{\[\['comps', 'Compositions'\], \['presets', 'Presets'\]\]\} value=\$\{tab\}/)
})

test('Shared Assistant/Inspector SideTabs expose WAI-ARIA tab semantics, arrow navigation, and guarded focus preservation', () => {
  assert.match(appJS, /aria-controls=\$\{panel\} tabIndex=\$\{tab === id \? 0 : -1\}/)
  assert.match(appJS, /onKeyDown=\$\{e => sideTabKey\(e, id\)\}/)
  assert.match(appJS, /function focusSideTab\(id\)/)
  assert.match(appJS, /\[aria-selected="true"\]/)
  assert.match(appJS, /\[aria-modal="true"\]/)
  assert.match(chatJS, /data-side-tab="assistant" aria-selected="true" aria-controls="editor-assistant" tabIndex="0"/)
  assert.match(chatJS, /data-side-tab="inspector" aria-selected="false" aria-controls="edit-panel-inspector" tabIndex="-1"/)
  assert.match(chatJS, /onKeyDown=\$\{e => sideTabKey\(e, 'assistant'\)\}/)
  assert.match(chatJS, /\[aria-selected="true"\]/)
  assert.match(chatJS, /\[aria-modal="true"\]/)
})

test('Settings, Assistant sharing review, KeysSheet, and DeliveryPreview keep Escape and Tab trapped without stealing from stacked modals', () => {
  for (const [name, src] of [
    ['settings.js', settingsJS],
    ['assistant-sharing.js', sharingJS],
    ['app.js (KeysSheet)', appJS],
    ['delivery-preview.js', deliveryPreviewJS],
  ]) {
    assert.match(src, /tabIndex="-1"/, `${name} dialog container is focusable with tabIndex=-1`)
    assert.match(src, /addEventListener(?:\?\.)?\('keydown', onDocKey\)/, `${name} listens on document so Escape/Tab still work if focus leaves controls`)
    assert.match(src, /removeEventListener(?:\?\.)?\('keydown', onDocKey\)/, `${name} cleans up its document keydown listener`)
    assert.match(src, /modals\.at\(-1\) !== el/, `${name} only handles document keys when it is the topmost visible modal`)
  }
  for (const [name, src] of [
    ['settings.js', settingsJS],
    ['assistant-sharing.js', sharingJS],
    ['delivery-preview.js', deliveryPreviewJS],
  ]) {
    assert.match(src, /const outside = el\.contains \? \(!el\.contains\(document\.activeElement\) \|\| document\.activeElement === el\) : false/, `${name} pulls Tab back inside when focus is on the dialog container or outside`)
  }
})

test('Media search input has an accessible name', () => {
  assert.match(browserJS, /<input class="search" aria-label="Search media" placeholder="Search media"/)
})
