// Regression tests for live Playwright + axe-core WCAG 2.1 AA audit findings.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const read = rel => readFileSync(new URL(`../web/${rel}`, import.meta.url), 'utf8')

test('Inspector standalone selects have accessible names and hosted mode omits assistant ⌥-click hint', () => {
  const inspector = read('ui/inspector.js')
  assert.match(inspector, /<select aria-label="Animated property" value=\$\{active\}/)
  assert.match(inspector, /<select aria-label="Add effect" onChange=/)
  assert.match(inspector, /store\.caps\?\.host === 'browser-local' \? 'Select a clip to edit it\.' : 'Select a clip to edit it\. ⌥-click anything to send it to your assistant\.'/)
  assert.match(inspector, /refId && store\.caps\?\.host !== 'browser-local' \? ' ⌥-click: attach a reference to your assistant' : ''/)
})

test('Title presets preserve WCAG 2.5.3 Label in Name and mark decorative preview art aria-hidden', () => {
  const browser = read('ui/browser.js')
  assert.match(browser, /<div class="hint" id="titles-preset-hint">Drag onto the timeline, or click to add at the playhead\.<\/div>/)
  assert.match(browser, /class="preset title-preset" draggable="true" role="button" tabIndex="0" title=\$\{`Add \$\{t\.name\} at the playhead`\} aria-describedby="titles-preset-hint"/)
  assert.match(browser, /<div class="preset-art" aria-hidden="true"/)
})

test('Browser project dialog keeps Saved projects list from shrinking to zero height inside flex modal', () => {
  const workspaceCSS = read('browser-local/workspace.css')
  assert.match(workspaceCSS, /\.browser-project-dialog > \* \{ flex-shrink: 0; \}/)
  assert.match(workspaceCSS, /\.browser-project-list \{ flex: none; display: grid; gap: 4px; max-height: 240px; overflow: auto; \}/)
})

test('Phone and 200% zoom topbar rows clear the 44px action buttons and remove hosted phone border', () => {
  const styles = read('styles.css')
  const phone = read('ui/phone.css')
  const assistant = read('ui/assistant.css')
  assert.match(styles, /@media \(max-width: 720px\) \{\s*\.app \{ --topbar-height: 88px; \}\s*\.topbar \{[^}]*grid-template-rows: 44px 40px;[^}]*row-gap: 2px;/)
  assert.match(phone, /@media \(max-width: 720px\) and \(pointer: coarse\) \{\s*\/\*[^*]*\*\/\s*\.app:not\(:has\(> \.main > \.welcome\)\) \{ --topbar-height: 104px; \}\s*\.app:not\(:has\(> \.main > \.welcome\)\) \.topbar \{ grid-template-rows: 44px 52px; row-gap: 4px; padding-bottom: 4px; \}/)
  const narrowPhone = assistant.slice(assistant.lastIndexOf('@media (max-width: 480px) {'))
  assert.match(narrowPhone, /\.topbar \.assistant-entry\.hosted \{ border-color: transparent; background: transparent; \}/)
})
