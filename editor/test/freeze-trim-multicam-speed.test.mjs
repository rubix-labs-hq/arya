import test from 'node:test'
import assert from 'node:assert/strict'
import { applyOps, newProject } from '../core/project.js'
import { framePlan } from '../core/render-plan.js'
import { toEDL } from '../core/edl.js'

// A freeze frame holds one source frame, so trimming or retiming it must not be capped by how much
// media follows the held frame. A hold near the end of a clip used to collapse to the media left
// after the held frame, or to a single frame on the last one.
function frozen(at) {
  const p = newProject('freeze-trim')
  p.assets['a.mp4'] = { duration: 10, hasVideo: true, fps: 30 }
  const q = applyOps(p, [{ op: 'append', src: 'a.mp4' }, { op: 'freeze', id: 'c1', at, dur: 2 }]).project
  return { project: q, hold: q.tracks[0].clips.find(c => c.freeze !== undefined) }
}
const clip = (p, id) => p.tracks.flatMap(t => t.clips).find(c => c.id === id)

test('trimming a freeze frame near the end of its media keeps the requested length', () => {
  const { project, hold } = frozen(9)
  const end = hold.start + hold.dur
  const shorter = applyOps(project, [{ op: 'trim', id: hold.id, edge: 'right', to: end - 0.5 }]).project
  assert.equal(clip(shorter, hold.id).dur, 1.5)
  const longer = applyOps(project, [{ op: 'trim', id: hold.id, edge: 'right', to: end + 1, ripple: true }]).project
  assert.equal(clip(longer, hold.id).dur, 3)
  assert.equal(clip(longer, hold.id).freeze, 9)
})

test('a hold on the last frame can be trimmed and slowed without collapsing to one frame', () => {
  const { project, hold } = frozen(9.9)
  const trimmed = applyOps(project, [{ op: 'trim', id: hold.id, edge: 'right', to: hold.start + 1 }]).project
  assert.equal(clip(trimmed, hold.id).dur, 1)
  const slowed = applyOps(project, [{ op: 'speed', id: hold.id, speed: 0.5 }]).project
  assert.equal(clip(slowed, hold.id).dur, 4)
  const picture = framePlan(slowed, hold.start + 3).layers.find(l => l.clip?.id === hold.id || l.id === hold.id)
  assert.ok(picture, 'the slowed hold is still on screen')
})

test('a freeze at the very start of a clip can be extended to the left', () => {
  const { project, hold } = frozen(0)
  const start = hold.start
  const moved = applyOps(project, [{ op: 'move', id: hold.id, start: start + 2 }]).project
  const h = clip(moved, hold.id)
  const grown = applyOps(moved, [{ op: 'trim', id: hold.id, edge: 'left', to: h.start - 1 }]).project
  assert.equal(clip(grown, hold.id).dur, 3)
  assert.equal(clip(grown, hold.id).freeze, 0)
  assert.equal(clip(grown, hold.id).in, 0)
})

test('a reversed freeze frame can be trimmed longer on the right', () => {
  const { project, hold } = frozen(0.1)
  const reversed = applyOps(project, [{ op: 'speed', id: hold.id, speed: 1, reverse: true }]).project
  const h = clip(reversed, hold.id)
  const longer = applyOps(reversed, [{ op: 'trim', id: hold.id, edge: 'right', to: h.start + 4, ripple: true }]).project
  assert.equal(clip(longer, hold.id).dur, 4)
})

test('splitting a freeze frame keeps both halves on the held frame, in the EDL too', () => {
  const { project, hold } = frozen(9)
  const split = applyOps(project, [{ op: 'split', id: hold.id, at: hold.start + 1 }]).project
  const halves = split.tracks[0].clips.filter(c => c.freeze !== undefined)
  assert.equal(halves.length, 2)
  for (const c of halves) { assert.equal(c.freeze, 9); assert.equal(c.in, 9) }
  const events = toEDL(split, '/project').split('\n').filter(line => /^\d{3} /.test(line))
  // Source 9 s at 30 fps is 00:00:09:00 for the original, the hold and the split hold.
  assert.equal(events.length, 4)
  for (const line of events.slice(1, 3)) assert.match(line, /C {8}00:00:09:00 00:00:09:01 /)
})

test('the EDL reads a freeze frame from its held time even when `in` has drifted', () => {
  const { project, hold } = frozen(9)
  const drifted = structuredClone(project)
  clip(drifted, hold.id).in = 12
  const events = toEDL(drifted, '/project').split('\n').filter(line => /^\d{3} /.test(line))
  assert.match(events[1], /C {8}00:00:09:00 00:00:09:01 /)
})

// Multicam cuts are stored on the angles' clock, which runs at the clip's speed. A browser or
// assistant cut at a timeline time on a sped-up clip used to be stored as if the clip played at
// 1x, so the angle switched before the playhead.
test('a multicam cut on a speed-changed clip switches angles at the playhead', () => {
  const p = newProject('multicam-speed')
  for (const src of ['a.mp4', 'b.mp4']) p.assets[src] = { duration: 20, hasVideo: true, fps: 30 }
  const q = applyOps(p, [
    { op: 'make_multicam', srcs: ['a.mp4', 'b.mp4'], dur: 8 },
    { op: 'speed', id: 'c1', speed: 2 },
    { op: 'multicam_cut', id: 'c1', at: 3, angle: 1 },
  ]).project
  assert.deepEqual(clip(q, 'c1').cuts.at(-1), { t: 6, angle: 1 })
  const src = t => JSON.stringify(framePlan(q, t))
  assert.match(src(2.9), /a\.mp4/)
  assert.doesNotMatch(src(2.9), /b\.mp4/)
  assert.match(src(3.1), /b\.mp4/)
})

test('a native local multicam cut is not scaled by speed a second time', () => {
  const p = newProject('multicam-local')
  for (const src of ['a.mp4', 'b.mp4']) p.assets[src] = { duration: 20, hasVideo: true, fps: 30 }
  const q = applyOps(p, [
    { op: 'make_multicam', srcs: ['a.mp4', 'b.mp4'], dur: 8 },
    { op: 'speed', id: 'c1', speed: 2 },
    { op: 'multicam_cut', id: 'c1', at: 6, local: true, angle: 1 },
  ]).project
  assert.deepEqual(clip(q, 'c1').cuts.at(-1), { t: 6, angle: 1 })
})
