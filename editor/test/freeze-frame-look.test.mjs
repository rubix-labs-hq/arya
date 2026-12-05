import test from 'node:test'
import assert from 'node:assert/strict'
import { newProject, applyOps, hasAudio } from '../core/project.js'
import { framePlan } from '../core/render-plan.js'

// A freeze frame holds the picture the viewer showed at the freeze point. It used to rebuild the
// hold from the source, grade and position alone, so crop, rotation, opacity, effects, masks and
// keyframed or expression values jumped back to their defaults for the length of the hold.
function styled(set = {}) {
  const p = newProject('freeze')
  p.assets['a.mp4'] = { duration: 30, hasVideo: true, hasAudio: true, width: 1920, height: 1080 }
  p.tracks.find(t => t.id === 'V1').clips = [{
    id: 'c1', kind: 'video', src: 'a.mp4', start: 0, dur: 4, in: 0, link: 'L1',
    x: 700, y: 400, scale: 0.8, rotation: 90, opacity: 0.5, crop: { left: 0.25 }, blend: 'screen', fit: 'fill',
    effects: [{ type: 'invert', enabled: true, params: {} }], grade: { exposure: 0.3 },
    masks: [{ id: 'mk1', type: 'rect', x: 0.5, y: 0.5, w: 0.4, h: 0.4 }],
    fadeIn: 0.5, fadeOut: 1, transitionIn: { type: 'crossDissolve', dur: 0.5 },
    ...set,
  }]
  p.tracks.find(t => t.id === 'A1').clips = [{ id: 'c1a', kind: 'audio', src: 'a.mp4', start: 0, dur: 4, in: 0, link: 'L1' }]
  return p
}
const layer = (p, t) => {
  const found = framePlan(p, t).layers.find(l => l.clip?.src === 'a.mp4')
  assert.ok(found, `a picture layer at ${t}s`)
  return found.clip
}
const look = plan => ({ srcTime: plan.srcTime, matrix: plan.matrix.map(v => Math.round(v * 1e6) / 1e6), opacity: Math.round(plan.opacity * 1e6) / 1e6, crop: plan.crop, fx: plan.fx, grade: plan.grade, blend: plan.blend, fit: plan.fit, masks: plan.masks })
const hold = p => p.tracks.find(t => t.id === 'V1').clips.find(c => c.freeze !== undefined)

test('a freeze frame keeps the crop, transform, opacity, blend, effects, grade and masks of its clip', () => {
  const before = styled()
  const { project } = applyOps(before, [{ op: 'freeze', id: 'c1', at: 2, dur: 2 }])
  const held = hold(project)
  assert.equal(held.start, 2); assert.equal(held.dur, 2); assert.equal(held.freeze, 2)
  // The hold shows the frame the clip showed at the freeze point, for its whole length.
  assert.deepEqual(look(layer(project, 2.5)), look(layer(before, 2)))
  assert.deepEqual(look(layer(project, 3.9)), look(layer(before, 2)))
  // The rest of the clip carries on after the hold as before.
  assert.deepEqual(look(layer(project, 5)), look(layer(before, 3)))
})

test('a freeze frame holds keyframed and expression values at the freeze point', () => {
  const before = styled({ anim: { x: [[0, 100], [4, 500]], 'mask.mk1.w': [[0, 0.2], [4, 0.6]] }, expr: { rotation: 'time * 10' } })
  const { project } = applyOps(before, [{ op: 'freeze', id: 'c1', at: 2, dur: 2 }])
  const frozen = look(layer(before, 2))
  for (const t of [2, 2.5, 3.5, 3.95]) assert.deepEqual(look(layer(project, t)), frozen, `hold at ${t}s`)
  assert.equal(layer(project, 3).editTransform.x, 300)
  assert.equal(layer(project, 3).editTransform.rotation, 20)
  // The tail after the hold keeps its keyframes from where the clip was. (An expression's time is
  // clip-local, so any split tail restarts it; that is how split works and not part of the hold.)
  assert.equal(layer(project, 5).editTransform.x, layer(before, 3).editTransform.x)
  assert.deepEqual(layer(project, 5).masks, layer(before, 3).masks)
})

test('a freeze frame is a silent still: no link, fades, transition, speed or source words', () => {
  const { project } = applyOps(styled({ speed: 2, words: [{ t: 0, end: 1, text: 'hi' }], volume: -6 }), [{ op: 'freeze', id: 'c1', at: 1, dur: 2 }])
  const held = hold(project)
  for (const field of ['link', 'fadeIn', 'fadeOut', 'transitionIn', 'speed', 'reverse', 'words', 'volume', 'audioDetached', 'anim', 'expr']) assert.equal(Object.hasOwn(held, field), false, field)
  assert.equal(held.mute, true); assert.equal(held.label, 'Freeze'); assert.equal(held.freeze, 2)
  assert.equal(hasAudio(project, held), false)
  // The linked sound stays with the clip it belongs to, not with the hold.
  const linked = project.tracks.flatMap(t => t.clips).filter(c => c.link === 'L1').map(c => c.id).sort()
  assert.deepEqual(linked, ['c1', 'c1a'])
})

test('a freeze frame of a parented clip stays where its parent holds it', () => {
  const before = styled({ parent: 'n1' })
  before.tracks.find(t => t.id === 'V2').clips = [{ id: 'n1', kind: 'null', start: 0, dur: 8, x: 960, y: 540, rotation: 30 }]
  before.tracks.find(t => t.id === 'V1').clips[0].parentRef = { x: 960, y: 540, rotation: 0 }
  const { project } = applyOps(before, [{ op: 'freeze', id: 'c1', at: 2, dur: 2 }])
  assert.equal(hold(project).parent, 'n1')
  assert.deepEqual(look(layer(project, 3)), look(layer(before, 2)))
})
