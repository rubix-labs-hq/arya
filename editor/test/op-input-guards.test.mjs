// node --test editor/test
// Edits that used to leave a broken project behind: a clip with no length, two clips with one id,
// a time saved as null. Each one is now either done correctly or refused with a message.
import assert from 'node:assert/strict'
import test from 'node:test'

import { applyOps, clipEnd, duration, newProject } from '../core/project.js'
import { parseTimedTranscript } from '../core/transcript-edit.js'

const assets = { 'talk.mp4': { duration: 60, width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true }, 'still.mp4': { duration: 60, width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: false } }
const seed = ops => applyOps(Object.assign(newProject('guards'), { assets: structuredClone(assets) }), ops).project
const track = (p, id) => p.tracks.find(t => t.id === id)
const row = (p, id) => track(p, id).clips.map(c => `${c.id} ${c.start}+${c.dur}`)
const every = p => p.tracks.flatMap(t => t.clips)
const round4 = n => Math.round(n * 1e4) / 1e4
const refused = (p, op, message) => {
  const before = structuredClone(p)
  assert.throws(() => applyOps(p, [op]), message)
  assert.deepEqual(p, before, 'a refused edit leaves the project as it was')
}

// A clip moved to frame 31 at 30 fps starts on the 5-decimal frame grid at 1.03333.
const onFrame31 = () => applyOps(seed([{ op: 'append', src: 'still.mp4', track: 'V1', dur: 10 }]), [{ op: 'move', id: 'c1', start: 31 / 30 }]).project

test('a cut on a clip\'s first or last frame cuts nothing', () => {
  const p = onFrame31()
  assert.deepEqual(row(p, 'V1'), ['c1 1.03333+10'])
  for (const op of [{ op: 'blade', id: 'c1', at: 1.03333 }, { op: 'blade', at: 1.03333 }, { op: 'split', id: 'c1', at: 1.03333 }, { op: 'blade', id: 'c1', at: 11.03333 }]) {
    const r = applyOps(p, [op])
    assert.deepEqual(row(r.project, 'V1'), ['c1 1.03333+10'], JSON.stringify(op))
    assert.deepEqual(r.created, [])
    assert.match(r.log.join('\n'), /nothing to cut/)
  }
  // A legacy 4-decimal clip starting at 1.0333 is also protected from a sub-frame cut on frame 31.
  const legacy = structuredClone(p)
  track(legacy, 'V1').clips[0].start = 1.0333
  assert.deepEqual(applyOps(legacy, [{ op: 'blade', id: 'c1', at: 1.03333 }]).created, [])
})

test('a cut one frame inside a clip still makes two clips', () => {
  const r = applyOps(onFrame31(), [{ op: 'blade', id: 'c1', at: 32 / 30 }])
  assert.equal(track(r.project, 'V1').clips.length, 2)
  assert.ok(every(r.project).every(c => c.dur >= 1 / 30 - 1e-4))
})

test('a freeze on a clip\'s first frame holds before the clip instead of on top of it', () => {
  const r = applyOps(onFrame31(), [{ op: 'freeze', id: 'c1', at: 1.03333, dur: 2 }])
  const clips = track(r.project, 'V1').clips
  assert.deepEqual(clips.map(c => c.freeze !== undefined), [true, false])
  assert.ok(clips.every(c => c.dur > 0))
  assert.ok(clips[1].start >= clipEnd(clips[0]) - 1e-3, `${row(r.project, 'V1')}`)
  assert.equal(clips[1].dur, 10)
})

test('a freeze on the last frame of a clip that ends off the frame grid holds after the whole clip', () => {
  // 100 frames at 3x end at 1.11111, a third of a frame past frame 33 (1.1).
  let p = seed([{ op: 'append', src: 'still.mp4', track: 'V1', dur: 100 / 30 }, { op: 'append', src: 'still.mp4', track: 'V1', dur: 2 }])
  p = applyOps(p, [{ op: 'speed', id: 'c1', speed: 3 }]).project
  const [first, second] = track(p, 'V1').clips
  assert.equal(first.dur, 1.11111)
  const r = applyOps(p, [{ op: 'freeze', id: 'c1', at: 1.1, dur: 2 }]).project
  const clips = track(r, 'V1').clips
  assert.deepEqual(clips.map(c => c.freeze !== undefined), [false, true, false])
  assert.equal(clips[0].dur, 1.11111, 'the clip keeps its length')
  for (let i = 1; i < clips.length; i++) assert.ok(clips[i].start >= clipEnd(clips[i - 1]) - 1e-4, `${row(r, 'V1')}`)
  assert.equal(round4(clips[2].start - second.start), 2, 'the next clip moves by the hold')
})

test('a freeze outside its clip is refused', () => {
  refused(onFrame31(), { op: 'freeze', id: 'c1', at: 50 }, /outside clip c1/)
})

test('a new clip never takes the id of a detached sound clip', () => {
  let p = seed([{ op: 'append', src: 'talk.mp4', track: 'V1', dur: 10 }])
  assert.deepEqual(every(p).map(c => c.id).sort(), ['c1', 'c1a'])
  p = applyOps(p, [{ op: 'detach_audio', id: 'c1' }, { op: 'delete', id: 'c1' }]).project
  p = applyOps(p, [{ op: 'append', src: 'talk.mp4', track: 'V1', dur: 10 }]).project
  const ids = every(p).map(c => c.id)
  assert.equal(new Set(ids).size, ids.length, `ids repeat: ${ids}`)
  assert.equal(ids.length, 3)
})

test('the last caption track can be deleted, the last video or audio track cannot', () => {
  const p = seed([{ op: 'append', src: 'talk.mp4', track: 'V1', dur: 4 }])
  p.tracks.push({ id: 'C1', kind: 'caption', name: 'Captions', clips: [] })
  const without = applyOps(p, [{ op: 'delete_track', id: 'C1' }]).project
  assert.equal(without.tracks.some(t => t.kind === 'caption'), false)
  const one = structuredClone(p)
  one.tracks = one.tracks.filter((t, index, all) => t.kind === 'caption' || all.findIndex(o => o.kind === t.kind) === index)
  const video = one.tracks.find(t => t.kind === 'video').id, audio = one.tracks.find(t => t.kind === 'audio').id
  refused(one, { op: 'delete_track', id: video }, /keep at least one video track/)
  refused(one, { op: 'delete_track', id: audio }, /keep at least one audio track/)
})

test('add_track refuses a missing or unknown kind', () => {
  const p = seed([])
  refused(p, { op: 'add_track' }, /kind "video" or "audio"/)
  refused(p, { op: 'add_track', kind: 'subtitle' }, /kind "video" or "audio"/)
  assert.equal(applyOps(p, [{ op: 'add_track', kind: 'audio' }]).created.length, 1)
  // Duplicate composition copies caption tracks this way.
  const made = applyOps(p, [{ op: 'add_track', kind: 'caption' }])
  assert.equal(made.project.tracks.find(t => t.id === made.created[0]).kind, 'caption')
})

test('a keyframe without a time is refused and the animation stays', () => {
  const p = applyOps(seed([{ op: 'append', src: 'still.mp4', track: 'V1', dur: 10 }]), [0, 1, 2].map(at => ({ op: 'keyframe', id: 'c1', prop: 'x', at, value: at + 1 }))).project
  assert.deepEqual(every(p)[0].anim.x, [[0, 1], [1, 2], [2, 3]])
  refused(p, { op: 'keyframe', id: 'c1', prop: 'x', value: 9 }, /finite time in at/)
})

test('a keyframe is removed by its own clip-local time', () => {
  const p = applyOps(seed([{ op: 'append', src: 'still.mp4', track: 'V1', dur: 10 }]), [{ op: 'move', id: 'c1', start: 2 }, { op: 'keyframe', id: 'c1', prop: 'x', at: 2.0833, value: 5 }, { op: 'keyframe', id: 'c1', prop: 'x', at: 2.1667, value: 9 }]).project
  const key = every(p)[0].anim.x[0]
  assert.equal(key[0], 0.0833)
  // The playhead 3 ms before the key is too far for a remove by timeline time.
  assert.equal(applyOps(p, [{ op: 'keyframe', id: 'c1', prop: 'x', at: 2.08, remove: true }]).project.tracks.flatMap(t => t.clips)[0].anim.x.length, 2)
  // The inspector now sends the key's own time.
  assert.deepEqual(applyOps(p, [{ op: 'keyframe', id: 'c1', prop: 'x', at: key[0], local: true, remove: true }]).project.tracks.flatMap(t => t.clips)[0].anim.x, [[0.1667, 9]])
})

test('times that are missing or not numbers are refused, not saved as null', () => {
  const p = seed([{ op: 'append', src: 'still.mp4', track: 'V1', dur: 10 }])
  refused(p, { op: 'move', id: 'c1' }, /finite start/)
  refused(p, { op: 'trim', id: 'c1', edge: 'right' }, /finite time in to/)
  refused(p, { op: 'trim', id: 'c1', edge: 'start', to: 2 }, /edge "left" or "right"/)
  refused(p, { op: 'speed', id: 'c1', speed: 'fast' }, /finite number/)
  refused(p, { op: 'marker', label: 'x' }, /finite time in t/)
  refused(p, { op: 'update', id: 'c1', set: { dur: Number.NaN } }, /update\.set\.dur/)
  refused(p, { op: 'update', id: 'c1', set: { start: -4 } }, /before 0/)
  refused(p, { op: 'add_color', start: Number.NaN }, /finite time/)
  assert.ok(Number.isFinite(duration(p)))
})

test('a reverse toggle needs no speed', () => {
  const p = applyOps(seed([{ op: 'append', src: 'still.mp4', track: 'V1', dur: 10 }]), [{ op: 'speed', id: 'c1', reverse: true }]).project
  assert.equal(every(p)[0].reverse, true)
  assert.equal(every(p)[0].dur, 10)
})

test('null on an optional field counts as not given', () => {
  const p = applyOps(seed([{ op: 'append', src: 'still.mp4', track: 'V1', dur: 10 }]), [{ op: 'add_color', start: null, dur: null }, { op: 'adjustment', start: null, dur: null }, { op: 'speed', id: 'c1', speed: null, reverse: true }]).project
  const made = every(p).filter(c => c.kind !== 'video')
  assert.deepEqual(made.map(c => [c.kind, c.start, c.dur]).sort(), [['adjustment', 0, 5], ['color', 0, 3]])
  const clip = every(p).find(c => c.id === 'c1')
  assert.equal(clip.reverse, true); assert.equal(clip.dur, 10)
})

test('generated clips start at or after 0 and last a frame or more', () => {
  const p = applyOps(seed([]), [{ op: 'add_color', start: -3, dur: 0 }, { op: 'adjustment', start: -1, dur: -2 }]).project
  for (const c of every(p)) { assert.equal(c.start, 0); assert.ok(c.dur >= 1 / 30 - 1e-4, `${c.kind} ${c.dur}`) }
})

test('a ripple delete that starts before 0 removes only what exists', () => {
  const p = seed([{ op: 'append', src: 'still.mp4', track: 'V1', dur: 2 }, { op: 'append', src: 'still.mp4', track: 'V1', dur: 2 }])
  const r = applyOps(p, [{ op: 'delete_range', from: -1, to: 1 }]).project
  assert.deepEqual(row(r, 'V1'), ['c1 0+1', 'c2 1+2'])
})

test('a color clip can be pasted', () => {
  const p = applyOps(seed([]), [{ op: 'add_color', start: 0, dur: 2, color: '#ff0000' }]).project
  const clip = every(p)[0]
  const r = applyOps(p, [{ op: 'paste', at: 5, clips: [{ track: 'V1', clip: structuredClone(clip), offset: 0 }] }])
  const made = every(r.project).find(c => r.created.includes(c.id))
  assert.equal(made.kind, 'color'); assert.equal(made.color, '#ff0000'); assert.equal(made.start, 5)
})

test('a transcript file that is not JSON gets a plain message', () => {
  assert.throws(() => parseTimedTranscript('hello world', 'words.json', 30), { message: 'This file is not valid JSON. Choose a timed transcript saved as JSON, SRT or VTT.' })
})
