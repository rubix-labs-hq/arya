import assert from 'node:assert/strict'
import test from 'node:test'

import { applyOps, findClip, newProject } from '../core/project.js'
import { worldMatrix } from '../core/render-plan.js'

// c1 is a shape on V1 parented to c2, a moved null on V2. The null has the highest clip id, so
// the next clip made after it is deleted takes the id c2.
function parented() {
  let p = applyOps(newProject('parents'), [
    { op: 'add_track', kind: 'video' },
    { op: 'add_shape', track: 'V1', start: 0, dur: 5, set: { x: 600, y: 300 } },
    { op: 'add_null', track: 'V2', start: 0, dur: 5, name: 'Control', set: { x: 200, y: 200 } },
  ]).project
  p = applyOps(p, [{ op: 'parent', id: 'c1', parent: 'c2', at: 0 }]).project
  assert.equal(findClip(p, 'c1').clip.parent, 'c2')
  return p
}

const removals = [
  ['delete', [{ op: 'delete', id: 'c2' }]],
  ['lift', [{ op: 'lift', id: 'c2' }]],
  ['ripple_delete', [{ op: 'ripple_delete', id: 'c2' }]],
  ['delete_track', [{ op: 'delete_track', id: 'V2' }]],
  ['delete_range', [{ op: 'delete_range', from: 0, to: 5, tracks: ['V2'] }]],
  // A clip moved over the parent with overwrite covers it. That clip goes too, so c2 is free again.
  ['an overwrite move', [{ op: 'add_color', track: 'V2', start: 6, dur: 5 }, { op: 'move', id: 'c3', start: 0, overwrite: true }, { op: 'delete', id: 'c3' }]],
]

for (const [name, ops] of removals) {
  test(`a layer whose parent is removed by ${name} does not follow the next clip that takes the parent's id`, () => {
    let p = applyOps(parented(), ops).project
    assert.equal(findClip(p, 'c2'), null, 'the parent is gone')
    const child = () => findClip(p, 'c1').clip
    assert.equal(child().parent, undefined)
    assert.equal(child().parentRef, undefined)

    p = applyOps(p, [{ op: 'add_title', text: 'Unrelated', track: 'V1', start: 6, dur: 2, set: { x: 1500, y: 900, rotation: 30 } }]).project
    assert.equal(findClip(p, 'c2')?.clip.kind, 'title', 'the new title reuses the id')
    assert.deepEqual(worldMatrix(p, child(), 1).map(v => Math.round(v * 1000) / 1000 + 0), [1, 0, 0, 1, 600, 300])
  })
}

test('deleting other clips keeps a layer parented', () => {
  const p = applyOps(parented(), [{ op: 'add_color', track: 'V1', start: 6, dur: 1 }, { op: 'delete', id: 'c3' }]).project
  assert.equal(findClip(p, 'c1').clip.parent, 'c2')
  assert.ok(findClip(p, 'c1').clip.parentRef)
})

// The parent op accepts a clip in any composition, so a layer can be parented across scopes.
for (const [name, remove] of [['inside its composition', { op: 'delete', id: 'c2' }], ['with its whole composition', { op: 'delete_comp', target: 'k1' }]]) {
  test(`a layer whose parent in a composition is deleted ${name} is unparented`, () => {
    let p = applyOps(newProject('scopes'), [
      { op: 'add_shape', track: 'V1', start: 0, dur: 5, set: { x: 600, y: 300 } },
      { op: 'add_comp', name: 'Rig' },
    ]).project
    p = applyOps(p, [{ op: 'add_null', comp: 'k1', track: 'V1', start: 0, dur: 5, set: { x: 200, y: 200 } }]).project
    p = applyOps(p, [{ op: 'parent', id: 'c1', parent: 'c2', at: 0 }, remove]).project
    assert.equal(findClip(p, 'c2'), null)
    assert.equal(findClip(p, 'c1').clip.parent, undefined)
    assert.equal(findClip(p, 'c1').clip.parentRef, undefined)
  })
}
