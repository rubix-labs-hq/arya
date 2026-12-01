// node --test editor/test
// The Inspector's number field (Num) and the property row that feeds it (Prop), built from the
// real inspector.js with a small hook stub. Covers stepping with the arrow keys and label scrubs
// that end where they began.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { createRequire } from 'node:module'

const require = createRequire(new URL('../package.json', import.meta.url))
const { h } = require('preact'), htm = require('htm')
const source = fs.readFileSync(new URL('../web/ui/inspector.js', import.meta.url), 'utf8').replace(/^import .*$/gm, '').replace(/^export /gm, '')

/** Renders Prop, then the Num it returns, with hook state kept between renders like Preact keeps it. */
function field({ clip = { id: 'c1', start: 0, dur: 4, scale: 0.5 }, prop = 'scale', scale = 100, min, max } = {}) {
  const slots = [], edits = [], listeners = new Map()
  let cursor = 0
  const useState = initial => { const i = cursor++; if (!(i in slots)) slots[i] = initial; return [slots[i], next => { slots[i] = next }] }
  const edit = op => {
    edits.push(structuredClone(op))
    if (op.op === 'update') Object.assign(clip, op.set)
  }
  const deps = {
    h, htm, useState, edit, useTime: () => 1, viewProject: () => ({ fps: 30 }), valueAt: (_p, c, name) => c[name], clipEnd: c => c.start + c.dur,
    store: { selection: [clip.id] }, findClip: () => ({ clip }),
    addRef() {}, addEventListener: (name, fn) => listeners.set(name, fn), removeEventListener: name => listeners.delete(name),
  }
  const { Prop, Num } = new Function(...Object.keys(deps), `${source}\nreturn { Prop, Num }`)(...Object.values(deps))
  const nodes = tree => Array.isArray(tree) ? tree.flatMap(nodes) : tree && typeof tree === 'object' ? [tree, ...nodes(tree.props?.children)] : []
  const render = () => {
    cursor = 0
    const row = Prop({ clip, prop, label: 'Scale', step: 1, min, max, scale })
    const all = nodes(Num(row.props))
    return { input: all.find(n => n.type === 'input'), label: all.find(n => n.type === 'label'), value: row.props.value }
  }
  return { render, edits, listeners, clip }
}
const key = name => ({ key: name, shiftKey: false, stopPropagation() {}, preventDefault() {}, target: { blur() {} } })

test('stepping a focused number field with the arrow keys survives leaving the field', () => {
  const f = field()
  f.render().input.props.onFocus({ target: { select() {} } })
  f.render().input.props.onKeyDown(key('ArrowUp'))
  f.render().input.props.onKeyDown(key('ArrowUp'))
  assert.equal(f.render().input.props.value, '52', 'the field shows the stepped value')
  // Leaving used to commit the text from before the steps, putting the clip back to 50.
  f.render().input.props.onBlur()
  assert.deepEqual(f.edits.map(e => Math.round(e.set.scale * 100)), [51, 52])
  assert.equal(f.clip.scale, 0.52)
})

test('typing after a step still commits what was typed', () => {
  const f = field()
  f.render().input.props.onFocus({ target: { select() {} } })
  f.render().input.props.onKeyDown(key('ArrowDown'))
  f.render().input.props.onInput({ target: { value: '80' } })
  assert.equal(f.render().input.props.value, '80')
  f.render().input.props.onBlur()
  assert.deepEqual(f.edits.map(e => Math.round(e.set.scale * 100)), [49, 80])
})

test('a scrub that ends where it began saves nothing and lets the field follow the clip again', () => {
  const f = field({ max: 100 })
  f.render().label.props.onPointerDown({ clientX: 100, preventDefault() {} })
  f.listeners.get('pointermove')({ clientX: 140 })
  assert.equal(f.render().value, 70, 'the row shows the scrubbed value while dragging')
  f.listeners.get('pointermove')({ clientX: 100 })
  f.listeners.get('pointerup')()
  assert.deepEqual(f.edits, [])
  assert.equal(f.listeners.size, 0)
  // The row used to keep showing 50 from the drag, whatever the clip (or the next selected clip) held.
  f.clip.scale = 0.8
  assert.equal(f.render().value, 80)
})

test('a scrub that changes the value commits it once', () => {
  const f = field()
  f.render().label.props.onPointerDown({ clientX: 100, preventDefault() {} })
  f.listeners.get('pointermove')({ clientX: 120 })
  f.listeners.get('pointerup')()
  assert.deepEqual(f.edits.map(e => Math.round(e.set.scale * 100)), [60])
  assert.equal(f.render().value, 60)
})
