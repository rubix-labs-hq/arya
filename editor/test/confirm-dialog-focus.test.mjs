// The import confirmations take keyboard focus, keep Tab inside and close on Escape, like the other caption dialogs.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { h } from 'preact'
import htm from 'htm'
import { dialogControls, dialogKey } from '../web/ui/dialog-focus.js'

const html = htm.bind(h)
const source = fs.readFileSync(new URL('../web/ui/plugins/captions.js', import.meta.url), 'utf8')
const slice = (from, to) => { const begin = source.indexOf(from); return source.slice(begin, source.indexOf(to, begin + 1)) }
const walk = node => Array.isArray(node) ? node.flatMap(walk) : node && typeof node === 'object' ? [node, ...walk(node.props?.children)] : []

// A small document: the dialog holds Cancel and a second button, and the page behind has its own button.
function page() {
  const listeners = new Map(), focused = []
  const doc = { activeElement: null, addEventListener: (type, fn) => listeners.set(type, fn), removeEventListener: type => listeners.delete(type) }
  const control = name => ({ name, isConnected: true, matches: () => false, getClientRects: () => [1], focus() { doc.activeElement = this; focused.push(name) } })
  const cancel = control('Cancel'), action = control('Replace project'), behind = control('Deliver')
  const dialog = { ...control('dialog'), querySelectorAll: () => [cancel, action], contains: node => node === cancel || node === action }
  const press = (key, shiftKey = false) => { const event = { key, shiftKey, prevented: false, preventDefault() { this.prevented = true }, stopPropagation() {} }; listeners.get('keydown')?.(event); return event }
  return { doc, listeners, focused, cancel, action, behind, dialog, press }
}

function mountHook(doc, dialog, close, enabled) {
  const hook = slice('function useDialogFocus(', '\n/**')
  let cleanup
  const useDialogFocus = new Function('useRef', 'useEffect', 'dialogControls', 'dialogKey', 'globalThis', `${hook}; return useDialogFocus`)(
    value => ({ current: value }), fn => { cleanup = fn() }, dialogControls, (event, element, onClose) => dialogKey(event, element, onClose, doc), { document: doc })
  useDialogFocus({ current: dialog }, close, enabled)
  return () => cleanup?.()
}

test('an opened confirmation moves focus to its first control and returns it on close', () => {
  const p = page()
  p.behind.focus()
  const unmount = mountHook(p.doc, p.dialog, () => {})
  assert.equal(p.doc.activeElement, p.cancel, 'Cancel, the safe choice, takes focus first')
  unmount()
  assert.equal(p.doc.activeElement, p.behind)
  assert.equal(p.listeners.has('keydown'), false)
})

test('Escape closes a confirmation even when focus was left on the page behind it', () => {
  const p = page()
  let closed = 0
  mountHook(p.doc, p.dialog, () => { closed++ })
  p.behind.focus()
  assert.equal(p.press('Escape').prevented, true)
  assert.equal(closed, 1)
})

test('Tab and Shift+Tab stay inside the confirmation', () => {
  const p = page()
  mountHook(p.doc, p.dialog, () => {})
  p.action.focus()
  assert.equal(p.press('Tab').prevented, true); assert.equal(p.doc.activeElement, p.cancel)
  assert.equal(p.press('Tab', true).prevented, true); assert.equal(p.doc.activeElement, p.action)
  p.behind.focus()
  p.press('Tab'); assert.equal(p.doc.activeElement, p.cancel, 'focus outside is pulled back in')
})

test('a confirmation drawn inside another dialog leaves focus and keys to that dialog', () => {
  const p = page()
  p.behind.focus()
  mountHook(p.doc, p.dialog, () => {}, false)
  assert.equal(p.doc.activeElement, p.behind)
  assert.equal(p.listeners.has('keydown'), false)
})

test('the timeline import and caption import confirmations use the focus hook on their dialog', () => {
  const calls = []
  const useDialogFocus = (ref, close, enabled = true) => calls.push({ ref, close, enabled })
  const useRef = value => ({ current: value })
  const preview = { version: 1, sourceHash: 'a', project: { name: 'R', width: 1, height: 1, fps: 30, tracks: [], markers: [], assets: {} }, missing: [], warnings: [] }
  const onClose = () => {}
  const Import = new Function('html', 'useState', 'useRef', 'useDialogFocus', 'api', 'set', 'toast', 'tc', `${slice('function ImportConfirm(', '\nfunction ')}; return ImportConfirm`)(html, v => [v, () => {}], useRef, useDialogFocus, async () => ({}), () => {}, () => {}, () => '')
  const tree = Import({ rel: 'a.otio', preview, onClose })
  const dialog = walk(tree).find(node => node.props?.role === 'dialog')
  assert.equal(calls[0].ref, dialog.ref); assert.equal(calls[0].close, onClose); assert.equal(calls[0].enabled, true)

  const project = { fps: 30, tracks: [] }
  const Confirm = new Function('html', 'useStore', 'viewProject', 'store', 'useState', 'useRef', 'useDialogFocus', 'tc', 'edit', 'toast', 'set', `${slice('function CaptionsConfirm(', '// ----')}; return CaptionsConfirm`)(html, () => ({ version: 1 }), () => project, { project }, v => [v, () => {}], useRef, useDialogFocus, String, async () => ({}), () => {}, () => {})
  const props = { title: 'Import captions', items: [{ t: 0, end: 1, text: 'Hi' }], tracks: [], onClose }
  const standalone = walk(Confirm(props)).find(node => node.props?.role === 'dialog')
  assert.equal(calls[1].ref, standalone.ref); assert.equal(calls[1].enabled, true)
  Confirm({ ...props, bare: true })
  assert.equal(calls[2].enabled, false, 'the transcript dialog already owns focus for its preview step')
})
