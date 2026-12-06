// node --test editor/test
// Edit ops with a missing, null or out-of-range field. Each one used to save a broken project
// (a time of NaN, a clip with no length, a second track with a taken id) or throw a raw TypeError.
// Now the op does what leaving the field out does, or is refused with a message that names it.
import assert from 'node:assert/strict'
import test from 'node:test'

import { applyOps, clipEnd, newProject } from '../core/project.js'

const assets = {
  'talk.mp4': { duration: 60, width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true },
  'still.mp4': { duration: 60, width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: false },
  'b.mp4': { duration: 60, width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: false },
  'song.wav': { duration: 60, hasAudio: true },
  'card.png': { width: 1920, height: 1080, hasVideo: true, still: true },
}
const blank = () => Object.assign(newProject('refusals'), { assets: structuredClone(assets) })
// V1: c1 0+10, c2 10+10 (sound c1a, c2a on A1). V2: c3 0+4.
const base = () => applyOps(blank(), [{ op: 'append', src: 'talk.mp4', track: 'V1', dur: 10 }, { op: 'append', src: 'talk.mp4', track: 'V1', dur: 10 }, { op: 'append', src: 'still.mp4', track: 'V2', dur: 4 }]).project
const track = (p, id) => p.tracks.find(t => t.id === id)
const row = (p, id) => track(p, id).clips.map(c => `${c.id} ${c.start}+${c.dur}`)
const clip = (p, id) => p.tracks.flatMap(t => t.clips).find(c => c.id === id)
const refused = (p, ops, message) => {
  const before = structuredClone(p)
  assert.throws(() => applyOps(p, [ops].flat()), message, JSON.stringify(ops))
  assert.deepEqual(p, before, 'a refused edit leaves the project as it was')
}
/** Every saved time is a real number, no clip is shorter than a frame and no two share a track span. */
const sound = p => {
  for (const t of p.tracks) {
    for (const [i, c] of t.clips.entries()) {
      assert.ok(Number.isFinite(c.start) && c.start >= 0, `${t.id} ${c.id} start ${c.start}`)
      assert.ok(Number.isFinite(c.dur) && c.dur >= 1 / p.fps - 1e-4, `${t.id} ${c.id} dur ${c.dur}`)
      if (i > 0) assert.ok(c.start >= clipEnd(t.clips[i - 1]) - 1e-4, `${t.id}: ${c.id} starts inside ${t.clips[i - 1].id}`)
    }
  }
  for (const m of p.markers) assert.ok(Number.isFinite(m.t) && m.t >= 0, `marker ${m.id} t ${m.t}`)
  return p
}

test('null frame size or rate in a project op is not given, so later clips keep real times', () => {
  let p = applyOps(base(), [{ op: 'project', set: { name: 'Renamed', width: null, height: null, fps: null } }]).project
  assert.deepEqual([p.name, p.width, p.height, p.fps], ['Renamed', 1920, 1080, 30])
  p = applyOps(p, [{ op: 'append', src: 'still.mp4', track: 'V2' }]).project
  sound(p)
})

test('a null out point on a new clip means the rest of the source', () => {
  const given = applyOps(base(), [{ op: 'append', src: 'still.mp4', track: 'V2', in: null, out: null, dur: null }]).project
  const left = applyOps(base(), [{ op: 'append', src: 'still.mp4', track: 'V2' }]).project
  assert.deepEqual(row(given, 'V2'), row(left, 'V2'))
  assert.deepEqual(row(given, 'V2'), ['c3 0+4', 'c4 4+60'])
})

test('roll, slip, slide, blade and split need their number', () => {
  refused(base(), { op: 'roll', a: 'c1', b: 'c2' }, /roll needs a finite time in to/)
  refused(base(), { op: 'slip', id: 'c1' }, /slip needs a finite delta/)
  refused(base(), { op: 'slide', id: 'c2', delta: 'x' }, /slide needs a finite delta/)
  refused(base(), { op: 'blade', id: 'c1' }, /blade needs a finite time in at/)
  refused(base(), { op: 'split', id: 'c1', at: null }, /split needs a finite time in at/)
  // The same ops with their number still work.
  sound(applyOps(base(), [{ op: 'roll', a: 'c1', b: 'c2', to: 8 }, { op: 'slip', id: 'c1', delta: 1 }, { op: 'blade', id: 'c2', at: 15 }]).project)
})

test('a new clip refuses a start or length that is not a number, and leaves every track alone', () => {
  for (const op of [
    { op: 'insert', src: 'still.mp4', track: 'V2', start: 'x' },
    { op: 'overwrite', src: 'still.mp4', track: 'V2', start: 0, dur: 'x' },
    { op: 'add_clip', src: 'still.mp4', track: 'V2', start: 6, out: 'x' },
    { op: 'append', src: 'still.mp4', track: 'V2', in: 'x' },
    { op: 'add_title', text: 't', start: 'abc' },
    { op: 'add_title', text: 't', dur: 'abc' },
    { op: 'add_shape', shape: 'rect', start: 'x' },
    { op: 'add_shape', shape: 'rect', dur: 'x' },
    { op: 'add_null', start: 'x' },
    { op: 'add_null', dur: 'x' },
  ]) refused(base(), op, /must be a finite/)
})

test('a placed composition needs real times and lasts at least a frame', () => {
  const p = applyOps(base(), [{ op: 'add_comp', name: 'Lower third' }]).project
  const comp = Object.keys(p.comps)[0]
  refused(p, { op: 'comp_clip', target: comp, start: 'x' }, /must be a finite/)
  refused(p, { op: 'comp_clip', target: comp, dur: 'x' }, /must be a finite/)
  for (const dur of [0, -2]) sound(applyOps(p, [{ op: 'comp_clip', target: comp, dur }]).project)
})

test('an effect op names an effect the clip has, and a null remove or index is not given', () => {
  const p = applyOps(base(), [{ op: 'effect', id: 'c2', type: 'blur' }, { op: 'effect', id: 'c2', type: 'glow' }]).project
  const types = q => clip(q, 'c2').effects.map(e => e.type)
  assert.deepEqual(types(applyOps(p, [{ op: 'effect', id: 'c2', type: 'vignette', remove: null, index: null }]).project), ['blur', 'glow', 'vignette'])
  assert.deepEqual(types(applyOps(p, [{ op: 'effect', id: 'c2', remove: 0 }]).project), ['glow'])
  assert.equal(clip(applyOps(p, [{ op: 'effect', id: 'c2', index: 0, params: { radius: 3 } }]).project, 'c2').effects[0].params.radius, 3)
  refused(p, { op: 'effect', id: 'c2', index: 9, params: { radius: 3 } }, /c2 has no effect 9/)
  refused(p, { op: 'effect', id: 'c2', index: null, params: { radius: 3 } }, /effect needs a type to add/)
  refused(p, { op: 'effect', id: 'c2', remove: -1 }, /c2 has no effect -1/)
  refused(p, { op: 'effect', id: 'c2', remove: 0.5 }, /c2 has no effect 0\.5/)
  refused(p, { op: 'effect', id: 'c2', type: 'gaussianBlur', params: { radius: 20 } }, /unknown effect gaussianBlur.*blur/)
})

test('a transition op takes a known type and a real length', () => {
  refused(base(), { op: 'transition', id: 'c2', type: 'fade' }, /unknown transition fade.*crossDissolve/)
  refused(base(), { op: 'transition', id: 'c2', dur: '1s' }, /transition dur must be a finite length/)
  const p = applyOps(base(), [{ op: 'transition', id: 'c2', type: 'wipeLeft', dur: null }]).project
  assert.deepEqual(clip(p, 'c2').transitionIn, { type: 'wipeLeft', dur: 1 })
  assert.equal(clip(applyOps(p, [{ op: 'transition', id: 'c2', type: 'none' }]).project, 'c2').transitionIn, undefined)
})

test('a multicam cut needs a time and a whole angle number', () => {
  const p = applyOps(blank(), [{ op: 'make_multicam', srcs: ['still.mp4', 'b.mp4'], track: 'V1', start: 0, dur: 12 }, { op: 'multicam_cut', id: 'c1', at: 5, angle: 1 }, { op: 'multicam_cut', id: 'c1', at: 10, angle: 0 }]).project
  assert.deepEqual(clip(p, 'c1').cuts, [{ t: 0, angle: 0 }, { t: 5, angle: 1 }, { t: 10, angle: 0 }])
  refused(p, { op: 'multicam_cut', id: 'c1', angle: 1 }, /multicam_cut needs a finite time in at/)
  refused(p, { op: 'multicam_cut', id: 'c1', at: 7 }, /angle must be a whole number from 0 to 1/)
  refused(p, { op: 'multicam_cut', id: 'c1', at: 7, angle: 1.5 }, /angle must be a whole number from 0 to 1/)
  refused(p, { op: 'multicam_cut', id: 'c1', at: 7, angle: 2 }, /angle must be a whole number from 0 to 1/)
})

test('markers keep a real time at or after the start', () => {
  refused(base(), { op: 'markers', markers: [{ label: 'a' }] }, /markers\[0\] needs a finite time in t/)
  refused(base(), { op: 'markers', markers: [null] }, /markers\[0\] needs a finite time in t/)
  refused(base(), { op: 'markers', markers: 'intro' }, /markers must be a list/)
  let p = sound(applyOps(base(), [{ op: 'markers', markers: [{ t: -2, label: 'b' }, { t: 3, label: 'c' }] }, { op: 'marker', t: -1 }]).project)
  assert.deepEqual(p.markers.map(m => m.t), [0, 0, 3])
  p = applyOps(base(), [{ op: 'marker', t: 3, label: 'x' }]).project
  refused(p, { op: 'update_marker', id: 'm1', set: { t: 'x' } }, /marker time must be a finite number/)
  const renamed = applyOps(p, [{ op: 'update_marker', id: 'm1', set: { t: null, label: 'y' } }]).project.markers[0]
  assert.deepEqual([renamed.t, renamed.label], [3, 'y'], 'a null time is not given')
  assert.equal(applyOps(p, [{ op: 'update_marker', id: 'm1', set: { t: -0.6 } }]).project.markers[0].t, 0)
})

test('captions keep real times at or after the start', () => {
  assert.deepEqual(row(sound(applyOps(base(), [{ op: 'add_caption', text: 'hi', start: -4, dur: 2 }]).project), 'C1'), ['c4 0+2'])
  assert.deepEqual(row(sound(applyOps(base(), [{ op: 'captions', items: [{ t: -1, end: 1, text: 'a' }, { t: 3, text: 'b' }] }]).project), 'C1'), ['c4 0+1', 'c5 3+2'])
  refused(base(), { op: 'captions', items: [{ text: 'a' }] }, /items\[0\] needs a finite time in t/)
  refused(base(), { op: 'captions', items: [{ t: 1, end: 'x', text: 'a' }] }, /items\[0\]\.end must be a finite time/)
  refused(base(), { op: 'add_caption', text: 'hi', start: 'x' }, /must be a finite/)
  refused(base(), { op: 'add_caption', text: 'hi', dur: 'x' }, /must be a finite/)
})

test('a caption op cannot name a picture or sound track', () => {
  refused(base(), { op: 'add_caption', text: 'hi', start: 1, dur: 2, track: 'V1' }, /V1 is a video track/)
  refused(base(), { op: 'captions', items: [{ t: 1, end: 2, text: 'a' }], track: 'A1' }, /A1 is an audio track/)
  const p = applyOps(base(), [{ op: 'add_caption', text: 'hi', start: 1, dur: 2, track: 'C2' }]).project
  assert.deepEqual(p.tracks.map(t => t.id).filter((id, i, all) => all.indexOf(id) !== i), [], 'track ids stay unique')
  assert.equal(track(p, 'C2').kind, 'caption')
})

test('a copy with a null start lands where a copy with no start does', () => {
  const given = applyOps(base(), [{ op: 'duplicate', id: 'c1', start: null }]).project
  const left = applyOps(base(), [{ op: 'duplicate', id: 'c1' }]).project
  assert.deepEqual(row(given, 'V1'), row(left, 'V1'))
  sound(given)
})

test('a clip added after one that ends between frames starts on the next frame', () => {
  // 100 frames at 3x end at 1.11111, a third of a frame past frame 33 (1.1).
  let p = applyOps(blank(), [{ op: 'append', src: 'still.mp4', track: 'V1', dur: 100 / 30 }]).project
  p = applyOps(p, [{ op: 'speed', id: 'c1', speed: 3 }]).project
  assert.equal(clip(p, 'c1').dur, 1.11111)
  assert.deepEqual(row(sound(applyOps(p, [{ op: 'append', src: 'still.mp4', track: 'V1', dur: 2 }]).project), 'V1'), ['c1 0+1.11111', 'c2 1.13333+2'])
  assert.deepEqual(row(sound(applyOps(p, [{ op: 'duplicate', id: 'c1' }]).project), 'V1'), ['c1 0+1.11111', 'c2 1.13333+1.11111'])
  // A clip that ends on a frame still gets its neighbour on that frame.
  assert.deepEqual(row(applyOps(base(), [{ op: 'append', src: 'still.mp4', track: 'V2', dur: 2 }]).project, 'V2'), ['c3 0+4', 'c4 4+2'])
})

test('a refusal in a batch says which op it was', () => {
  const ops = [{ op: 'marker', t: 1 }, { op: 'marker', t: 2 }, { op: 'trim', id: 'c7', edge: 'right', to: 3 }, { op: 'marker', t: 4 }]
  refused(base(), ops, { message: 'no clip c7 (op 3 of 4: trim)' })
  // Media the server probes is added as an import op in front, which the caller did not send.
  refused(base(), [{ op: 'import', assets: {} }, ...ops], { message: 'no clip c7 (op 3 of 4: trim)' })
  // One op needs no pointer: the message stays as it is.
  refused(base(), { op: 'trim', id: 'c7', edge: 'right', to: 3 }, { message: 'no clip c7' })
  refused(base(), [{ op: 'import', assets: {} }, { op: 'trim', id: 'c7', edge: 'right', to: 3 }], { message: 'no clip c7' })
  refused(base(), [{ op: 'marker', t: 1 }, { op: 'add_color', start: 'x' }], /start must be a finite time \(op 2 of 2: add_color\)/)
})

test('link and replace say what they need', () => {
  refused(base(), { op: 'link' }, /link needs ids/)
  refused(base(), { op: 'link', ids: ['c1'] }, /link needs ids/)
  refused(base(), { op: 'replace' }, /replace needs a project/)
})

test('a freeze on a clip edge logs the freeze and nothing about a cut', () => {
  const r = applyOps(base(), [{ op: 'freeze', id: 'c1', at: 0, dur: 1 }])
  assert.deepEqual(r.log, ['freeze frame c4 at 0s for 1s'])
  assert.equal(applyOps(base(), [{ op: 'freeze', id: 'c1', at: 5, dur: 1 }]).log.at(-1), 'freeze frame c6 at 5s for 1s')
})

test('a clip goes on a track of its own kind: picture on video tracks, sound on audio tracks', () => {
  const kinds = p => p.tracks.flatMap(t => t.clips.map(c => `${t.id}:${c.id}:${c.kind}`))
  // These used to save a picture clip on an audio track, or a sound clip on a video track.
  for (const op of ['add_clip', 'append', 'insert', 'overwrite', 'connect']) {
    refused(base(), { op, src: 'still.mp4', track: 'A2', start: 0, dur: 2 }, { message: 'cannot put a video clip on audio track A2. Use a video track: V1, V2, V3' })
    refused(base(), { op, src: 'card.png', track: 'A2', start: 0, dur: 2 }, { message: 'cannot put an image clip on audio track A2. Use a video track: V1, V2, V3' })
    refused(base(), { op, src: 'song.wav', track: 'V3', start: 0, dur: 2 }, { message: 'cannot put an audio clip on video track V3. Use an audio track: A1, A2, A3' })
    refused(base(), { op, src: 'talk.mp4', kind: 'video', track: 'A2', start: 0, dur: 2 }, /cannot put a video clip on audio track A2/)
  }
  // A video file with sound, sent to an audio track, is its sound: one audio clip there and no partner on A1.
  for (const op of ['add_clip', 'append', 'overwrite']) {
    const r = applyOps(base(), [{ op, src: 'talk.mp4', track: 'A2', start: 0, dur: 2 }])
    assert.deepEqual(r.created, ['c4'], op)
    assert.deepEqual(kinds(r.project).filter(k => k.includes('c4')), ['A2:c4:audio'], op)
    assert.equal(clip(r.project, 'c4').link, undefined)
    assert.equal(track(r.project, 'A1').clips.length, 2)
    sound(r.project)
  }
  // The fitting placements are unchanged.
  const fits = applyOps(base(), [{ op: 'append', src: 'song.wav', track: 'A3' }, { op: 'append', src: 'talk.mp4', track: 'V3', dur: 2 }, { op: 'append', src: 'card.png', track: 'V3' }]).project
  assert.deepEqual(kinds(fits).filter(k => /c[4-9]/.test(k)), ['V3:c5:video', 'V3:c6:image', 'A2:c5a:audio', 'A3:c4:audio'])
  sound(fits)
})

test('a copy lands on a track of its own kind, and the refusal reads as a sentence', () => {
  refused(base(), { op: 'duplicate', id: 'c1', track: 'A2' }, { message: 'cannot duplicate a video clip onto audio track A2' })
  refused(base(), { op: 'duplicate', id: 'c1a', track: 'V3', unlinked: true }, { message: 'cannot duplicate an audio clip onto video track V3' })
  refused(base(), { op: 'move', id: 'c1a', start: 0, track: 'V3', unlinked: true }, { message: 'cannot move an audio clip onto video track V3' })
  sound(applyOps(base(), [{ op: 'duplicate', id: 'c3', track: 'V3' }]).project)
})

test('the sound of a new clip goes on an audio track with room, not on top of what is there', () => {
  // Music under the whole edit, then a clip appended from the bin (the E key sends this op).
  const music = applyOps(blank(), [{ op: 'append', src: 'song.wav', dur: 30 }]).project
  assert.deepEqual(row(music, 'A1'), ['c1 0+30'])
  const appended = applyOps(music, [{ op: 'append', src: 'talk.mp4', dur: 4 }]).project
  assert.deepEqual(row(appended, 'A1'), ['c1 0+30'], 'the music keeps its track')
  assert.deepEqual(row(appended, 'A2'), ['c2a 0+4'])
  sound(appended)
  // A clip stacked on a second video track, and a connected clip, do the same.
  for (const op of [{ op: 'append', src: 'talk.mp4', track: 'V2', dur: 2 }, { op: 'connect', src: 'talk.mp4', track: 'V3', start: 1, dur: 2 }, { op: 'add_clip', src: 'talk.mp4', track: 'V3', start: 12, dur: 2 }]) {
    const p = applyOps(base(), [op]).project
    assert.deepEqual(row(p, 'A1'), ['c1a 0+10', 'c2a 10+10'], op.op)
    assert.equal(track(p, 'A2').clips.length, 1, op.op)
    sound(p)
  }
  // With room on the first track the sound still goes there, and a named audio track is kept.
  assert.deepEqual(row(applyOps(base(), [{ op: 'append', src: 'talk.mp4', dur: 2 }]).project, 'A1'), ['c1a 0+10', 'c2a 10+10', 'c4a 20+2'])
  assert.deepEqual(row(applyOps(base(), [{ op: 'append', src: 'talk.mp4', track: 'V3', dur: 2, audioTrack: 'A3' }]).project, 'A3'), ['c4a 0+2'])
  // Insert and overwrite make room on the first track, as before.
  assert.deepEqual(row(sound(applyOps(base(), [{ op: 'overwrite', src: 'talk.mp4', track: 'V1', start: 2, dur: 2 }]).project), 'A1').length, 4)
  assert.deepEqual(row(sound(applyOps(base(), [{ op: 'insert', src: 'talk.mp4', track: 'V1', start: 10, dur: 2 }]).project), 'A1'), ['c1a 0+10', 'c4a 10+2', 'c2a 12+10'])
})
