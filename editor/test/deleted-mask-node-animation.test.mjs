import assert from 'node:assert/strict'
import test from 'node:test'

import { applyOps, findClip, newProject, valueAt } from '../core/project.js'

const shape = () => applyOps(newProject('masks'), [{ op: 'add_shape', track: 'V1', start: 0, dur: 5 }]).project

test('a new mask does not take over the keyframes and expressions of a deleted mask with the same id', () => {
  let p = applyOps(shape(), [
    { op: 'add_mask', id: 'c1', mask: { type: 'ellipse' } },
    { op: 'keyframe', id: 'c1', prop: 'mask.mk1.opacity', at: 0, value: 0, local: true },
    { op: 'keyframe', id: 'c1', prop: 'mask.mk1.opacity', at: 1, value: 0, local: true },
    { op: 'expression', id: 'c1', prop: 'mask.mk1.feather', expr: 'value + 200' },
    { op: 'keyframe', id: 'c1', prop: 'x', at: 0, value: 100, local: true },
    { op: 'delete_mask', id: 'c1', mask: 'mk1' },
  ]).project
  let c = findClip(p, 'c1').clip
  assert.deepEqual(Object.keys(c.anim), ['x'], 'the clip keeps its own keyframes')
  assert.equal(c.expr, undefined)

  p = applyOps(p, [{ op: 'add_mask', id: 'c1', mask: { type: 'rect' } }]).project
  c = findClip(p, 'c1').clip
  assert.equal(c.masks[0].id, 'mk1')
  assert.equal(valueAt(p, c, 'mask.mk1.opacity', 0.5), 1)
  assert.equal(valueAt(p, c, 'mask.mk1.feather', 0.5), 0)
})

test('deleting one mask keeps the animation of the others', () => {
  const p = applyOps(shape(), [
    { op: 'add_mask', id: 'c1' },
    { op: 'add_mask', id: 'c1' },
    { op: 'keyframe', id: 'c1', prop: 'mask.mk1.opacity', at: 0, value: 0.25, local: true },
    { op: 'keyframe', id: 'c1', prop: 'mask.mk2.opacity', at: 0, value: 0.5, local: true },
    { op: 'expression', id: 'c1', prop: 'mask.mk2.feather', expr: 'value + 3' },
    { op: 'delete_mask', id: 'c1', mask: 'mk1' },
  ]).project
  const c = findClip(p, 'c1').clip
  assert.deepEqual(Object.keys(c.anim), ['mask.mk2.opacity'])
  assert.deepEqual(Object.keys(c.expr), ['mask.mk2.feather'])
})

test('a new color node does not take over the keyframes of a deleted or reset node with the same id', () => {
  const graded = () => applyOps(shape(), [
    { op: 'node_add', id: 'c1', node: { type: 'corrector' } },
    { op: 'keyframe', id: 'c1', prop: 'node.n4.grade.exposure', at: 0, value: -3, local: true },
    { op: 'expression', id: 'c1', prop: 'node.n4.window.x', expr: 'value + 0.3' },
  ]).project
  for (const remove of [{ op: 'node_delete', id: 'c1', node: 'n4' }, { op: 'nodes_reset', id: 'c1' }]) {
    let p = applyOps(graded(), [remove]).project
    let c = findClip(p, 'c1').clip
    assert.equal(c.anim, undefined, remove.op)
    assert.equal(c.expr, undefined, remove.op)

    p = applyOps(p, [{ op: 'node_add', id: 'c1', node: { type: 'corrector' } }]).project
    c = findClip(p, 'c1').clip
    assert.ok(c.nodes.list.some(n => n.id === 'n4'), remove.op)
    assert.equal(valueAt(p, c, 'node.n4.grade.exposure', 0.5), 0, remove.op)
  }
})
