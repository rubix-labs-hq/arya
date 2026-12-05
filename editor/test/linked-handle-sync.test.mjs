import test from 'node:test'
import assert from 'node:assert/strict'
import { newProject, applyOps, sourceTime } from '../core/project.js'
import { magneticOps } from '../web/ui/magnetic.js'

// A J or L cut runs a clip's sound before or after its picture. Its sound then uses more of the
// recording than the picture does, so near either end of the media one partner runs out of handle
// before the other. Edits that move both partners must stop together, or the picture and the
// sound play different moments of the recording from then on.

function base() {
  const p = newProject('handles')
  p.assets = {
    'a.mp4': { duration: 30, width: 1920, height: 1080, hasVideo: true, hasAudio: true },
    'b.mp4': { duration: 30, width: 1920, height: 1080, hasVideo: true, hasAudio: false },
  }
  return p
}
const find = (p, id) => p.tracks.flatMap(t => t.clips).find(c => c.id === id)
const at = (p, id, t) => Math.round(sourceTime(p, find(p, id), t) * 1e4) / 1e4

// Picture c1 from 5 s with its sound c1a starting 1 s earlier (a J cut).
function jCut(sourceIn) {
  return applyOps(base(), [
    { op: 'add_clip', src: 'a.mp4', track: 'V1', start: 5, in: sourceIn, dur: 5 },
    { op: 'trim', id: 'c1a', edge: 'left', to: 4, unlinked: true },
  ]).project
}

// Picture c1 at 5-10 s with its sound c1a running 1 s past it (an L cut).
function lCut(sourceIn) {
  return applyOps(base(), [
    { op: 'add_clip', src: 'a.mp4', track: 'V1', start: 5, in: sourceIn, dur: 5 },
    { op: 'trim', id: 'c1a', edge: 'right', to: 11, unlinked: true },
  ]).project
}

test('slipping a J cut toward the start of its media stops the picture and sound together', () => {
  const p = jCut(1)
  assert.equal(at(p, 'c1', 7), at(p, 'c1a', 7))
  const slipped = applyOps(p, [{ op: 'slip', id: 'c1', delta: -1 }]).project
  // The sound starts 1 s before the picture at source 0, so the whole slip stops there.
  assert.equal(find(slipped, 'c1a').in, 0)
  assert.equal(find(slipped, 'c1').in, 1)
  assert.equal(at(slipped, 'c1', 7), at(slipped, 'c1a', 7))
})

test('slipping an L cut toward the end of its media stops the picture and sound together', () => {
  const p = lCut(24)
  assert.equal(at(p, 'c1', 7), at(p, 'c1a', 7))
  const slipped = applyOps(p, [{ op: 'slip', id: 'c1', delta: 1 }]).project
  // The sound reads 24-30 s, the whole recording after the in point, so there is no room to slip.
  assert.equal(find(slipped, 'c1a').in, 24)
  assert.equal(find(slipped, 'c1').in, 24)
  assert.equal(at(slipped, 'c1', 7), at(slipped, 'c1a', 7))
})

test('a partial slip of a J cut moves both partners by the same amount', () => {
  const p = jCut(1.5)
  const { project: slipped, log } = applyOps(p, [{ op: 'slip', id: 'c1', delta: -1 }])
  // The edit history names the slip that was made, not the one asked for.
  assert.deepEqual(log, ['slipped c1 by -0.5s'])
  assert.equal(find(slipped, 'c1a').in, 0)
  assert.equal(find(slipped, 'c1').in, 1)
  assert.equal(at(slipped, 'c1', 7), at(slipped, 'c1a', 7))
})

test('an unlinked slip still moves only the named clip', () => {
  const slipped = applyOps(jCut(1), [{ op: 'slip', id: 'c1', delta: -1, unlinked: true }]).project
  assert.equal(find(slipped, 'c1').in, 0)
  assert.equal(find(slipped, 'c1a').in, 0)
})

// b.mp4 (no sound) at 0-2 s, then picture c2 with a J cut sound c2a that has only 0.5 s of handle
// left before the start of the recording, then a later shot c3 with its sound c3a.
function rippleFixture() {
  return applyOps(base(), [
    { op: 'append', src: 'b.mp4', track: 'V1', dur: 2 },
    { op: 'append', src: 'a.mp4', track: 'V1', in: 1, dur: 4 },
    { op: 'trim', id: 'c2a', edge: 'left', to: 1.5, unlinked: true },
    { op: 'append', src: 'a.mp4', track: 'V1', in: 20, dur: 3 },
  ]).project
}

test('a left ripple trim of a J cut stops where the sound runs out of media', () => {
  const p = rippleFixture()
  assert.equal(at(p, 'c2', 3), at(p, 'c2a', 3))
  const { project: q } = applyOps(p, [{ op: 'trim', id: 'c2', edge: 'left', to: 1, ripple: true }])
  assert.equal(find(q, 'c2a').in, 0)
  assert.equal(find(q, 'c2').in, 0.5)
  assert.equal(at(q, 'c2', 3), at(q, 'c2a', 3))
  // Later shots move by the same amount on both tracks.
  assert.equal(find(q, 'c3').start, find(q, 'c3a').start)
  assert.equal(find(q, 'c3').start, 6.5)
})

test('a magnetic left ripple trim of a J cut keeps the shot and every later shot in sync', () => {
  const p = rippleFixture()
  const ops = magneticOps(p, [{ op: 'trim', id: 'c2', edge: 'left', to: 1, ripple: true }], { linked: true, applyOps, project: p })
  const { project: q } = applyOps(p, ops)
  assert.equal(at(q, 'c2', 3), at(q, 'c2a', 3))
  assert.equal(find(q, 'c3').start, find(q, 'c3a').start)
})

test('a right ripple trim of an L cut stops where the sound runs out of media', () => {
  const p = applyOps(base(), [
    { op: 'append', src: 'a.mp4', track: 'V1', in: 20, dur: 4 },
    { op: 'trim', id: 'c1a', edge: 'right', to: 9.5, unlinked: true },
    { op: 'append', src: 'a.mp4', track: 'V1', in: 0, dur: 3 },
  ]).project
  // The sound reads 20-29.5 s, so it has 0.5 s of media left after its out point.
  assert.equal(at(p, 'c1', 3), at(p, 'c1a', 3))
  const { project: q } = applyOps(p, [{ op: 'trim', id: 'c1', edge: 'right', to: 5, ripple: true }])
  assert.equal(find(q, 'c1').dur, 4.5)
  assert.equal(find(q, 'c1a').dur, 10)
  assert.equal(find(q, 'c2').start, find(q, 'c2a').start)
})
