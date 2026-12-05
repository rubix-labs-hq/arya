import test from 'node:test'
import assert from 'node:assert/strict'
import { applyOps, newProject, sourceTime } from '../core/project.js'

// A J cut: the sound starts 2 s before its picture. Moving the picture to the start of the timeline
// used to stop each clip at 0 on its own, so the picture moved 4 s and the sound 2 s and they
// played different moments of the same recording.
function jCut() {
  const p = newProject('move-linked-start')
  p.assets['a.mp4'] = { duration: 30, hasVideo: true, hasAudio: true, fps: 30 }
  return applyOps(p, [
    { op: 'add_clip', src: 'a.mp4', start: 4, in: 5, dur: 6, track: 'V1' },
    { op: 'trim', id: 'c1a', edge: 'left', to: 2, unlinked: true },
  ]).project
}
const clip = (p, id) => p.tracks.flatMap(t => t.clips).find(c => c.id === id)
const offset = (p, a, b) => clip(p, a).start - clip(p, b).start

test('moving a J cut past the timeline start stops the group where its sound reaches 0', () => {
  const before = jCut()
  assert.equal(clip(before, 'c1a').start, 2)
  for (const start of [0, 1]) {
    const moved = applyOps(before, [{ op: 'move', id: 'c1', start }]).project
    assert.equal(clip(moved, 'c1a').start, 0)
    assert.equal(clip(moved, 'c1').start, 2)
    assert.equal(offset(moved, 'c1', 'c1a'), offset(before, 'c1', 'c1a'))
    // Picture and sound read the same source second at the same timeline time.
    assert.equal(sourceTime(moved, clip(moved, 'c1'), 3), sourceTime(moved, clip(moved, 'c1a'), 3))
  }
})

test('moving the sound of a J cut to 0 brings its picture along by the same amount', () => {
  const moved = applyOps(jCut(), [{ op: 'move', id: 'c1a', start: 0 }]).project
  assert.equal(clip(moved, 'c1a').start, 0)
  assert.equal(clip(moved, 'c1').start, 2)
})

test('an unlinked move still reaches 0 and leaves the partner where it was', () => {
  const moved = applyOps(jCut(), [{ op: 'move', id: 'c1', start: 0, unlinked: true }]).project
  assert.equal(clip(moved, 'c1').start, 0)
  assert.equal(clip(moved, 'c1a').start, 2)
})

test('a partner on a locked track does not hold the move back', () => {
  const p = jCut()
  p.tracks.find(t => t.clips.some(c => c.id === 'c1a')).locked = true
  const moved = applyOps(p, [{ op: 'move', id: 'c1', start: 0 }]).project
  assert.equal(clip(moved, 'c1').start, 0)
  assert.equal(clip(moved, 'c1a').start, 2)
})
