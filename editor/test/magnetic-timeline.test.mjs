import assert from 'node:assert/strict'
import test from 'node:test'
import { applyOps, compView, newProject } from '../core/project.js'
import fs from 'node:fs'
import { magneticOps, mediaDropAudioTrack, mediaDropPosition, primaryTrack } from '../web/ui/magnetic.js'

function fixture(nested) {
  const root = newProject('Cuts', { fps: 30 })
  const video = [0, 2, 4].map((start, i) => ({ id: 'shot' + i, kind: 'color', start, dur: 2, link: 'pair' + i }))
  const tracks = [
    { id: 'V1', kind: 'video', clips: video }, { id: 'V2', kind: 'video', clips: [] },
    { id: 'A1', kind: 'audio', clips: video.map(c => ({ ...c, kind: 'audio', id: c.id + 'a', start: c.start + 0.5 })) },
    { id: 'A2', kind: 'audio', locked: true, clips: [{ id: 'locked', kind: 'audio', start: 1, dur: 1, link: 'pair1' }] },
  ]
  if (nested) root.comps = { sequence: { tracks, fps: 30, width: 1280, height: 720 } }
  else root.tracks = tracks
  root.assets['still.png'] = { hasVideo: true, still: true }
  return root
}

for (const scope of [null, 'sequence']) {
  test(`Magnetic edits pack the primary track and preserve sync in ${scope ?? 'main'}`, () => {
    const p = fixture(scope)
    const view = compView(p, scope)
    const check = (op, at, expected) => {
      const plan = magneticOps(view, [op], { at, applyOps, project: p })
      const result = applyOps(p, plan).project
      if (scope) assert.deepEqual(result.tracks, p.tracks)
      const [video, , audio, locked] = compView(result, scope).tracks
      assert.deepEqual(video.clips.map(c => c.id), expected)
      let cursor = 0
      for (const c of video.clips) {
        assert.equal(c.start, cursor)
        if (c.link) assert.equal(audio.clips.find(a => a.link === c.link).start, cursor + 0.5)
        cursor += c.dur
      }
      assert.deepEqual(locked.clips, view.tracks[3].clips)
    }
    check({ op: 'move', id: 'shot0', start: 3 }, 3.5, ['shot1', 'shot0', 'shot2'])
    check({ op: 'move', id: 'shot2', start: 0 }, 0, ['shot2', 'shot0', 'shot1'])
    check({ op: 'move', id: 'shot1', track: 'V2', start: 3 }, 3, ['shot0', 'shot2'])
    check({ op: 'lift', ids: ['shot1'] }, null, ['shot0', 'shot2'])
    check({ op: 'trim', id: 'shot1', edge: 'right', to: 3, ripple: true }, null, ['shot0', 'shot1', 'shot2'])
    check({ op: 'add_clip', src: 'still.png', track: 'V1', start: 2 }, 2, ['shot0', 'c1', 'shot1', 'shot2'])
  })
}

test('drop marker and commit share the insertion position, including the last cut and locked tracks', () => {
  const p = fixture(null)
  const [primary, upper, audio, locked] = p.tracks
  for (const [cursor, expected] of [[0.1, 0], [1.8, 2], [3.4, 4], [12, 6]]) {
    assert.deepEqual(mediaDropPosition(p, 'video', primary, cursor, true), { track: primary, at: expected })
  }
  assert.deepEqual(mediaDropPosition(p, 'video', primary, 1.8, false), { track: primary, at: 1.8 })
  assert.deepEqual(mediaDropPosition(p, 'video', upper, 1.8, true), { track: upper, at: 1.8 })
  assert.deepEqual(mediaDropPosition(p, 'audio', primary, 1.8, true), { track: audio, at: 1.8 })
  assert.equal(mediaDropPosition(p, 'audio', locked, 1, true), null)
})

// The real media branch of the timeline's drop handler, run against the real core.
const dropBranch = fs.readFileSync(new URL('../web/ui/timeline.js', import.meta.url), 'utf8').match(/    if \(item\.type === 'media'\) \{\n([\s\S]*?)\n    \} else if \(item\.type === 'title'/)[1]
const dropMedia = new Function('p', 'item', 'x', 'y', 'e', 'store', 'toast', 'dropPosition', 'primaryTrack', 'mediaDropAudioTrack', 'magneticOps', 'applyOps', 'edit', dropBranch)
function drop(p, { at, magnetic, altKey = false, marks = {} }) {
  const calls = [], notices = []
  const dropPosition = (x, y, kind) => mediaDropPosition(p, kind, p.tracks.find(t => t.id === 'V1'), at, magnetic)
  dropMedia(p, { type: 'media', src: 'talk.mov', ...marks }, 0, 0, { altKey }, { magnetic, project: p, version: 3 }, (text, kind) => notices.push({ text, kind }), dropPosition, primaryTrack, mediaDropAudioTrack, magneticOps, applyOps, ops => calls.push(ops))
  return { calls, notices }
}
function bedProject() {
  const p = newProject('Bed', { fps: 30 })
  p.assets['talk.mov'] = { hasVideo: true, hasAudio: true, duration: 3, width: 1920, height: 1080 }
  p.assets['bed.wav'] = { hasVideo: false, hasAudio: true, duration: 30 }
  return applyOps(p, [{ op: 'add_color', track: 'V1', start: 0, dur: 4 }, { op: 'add_clip', src: 'bed.wav', track: 'A1', start: 0, dur: 30 }]).project
}

test('a magnetic drop puts the sound on an audio track with room, not on top of a music bed', () => {
  for (const at of [4.2, 0.3]) {
    const p = bedProject(), bed = structuredClone(p.tracks.find(t => t.id === 'A1'))
    const { calls } = drop(p, { at, magnetic: true })
    const result = applyOps(p, calls[0]).project
    assert.deepEqual(result.tracks.find(t => t.id === 'A1'), bed, `the bed is untouched by a drop at ${at}`)
    const video = result.tracks.find(t => t.id === 'V1').clips.find(c => c.src === 'talk.mov'), audio = result.tracks.find(t => t.id === 'A2').clips[0]
    assert.equal(video.link, audio.link)
    assert.deepEqual([audio.start, audio.dur], [video.start, video.dur])
  }
})

test('a magnetic drop between shots keeps their sound together on one track', () => {
  const overlaps = t => [...t.clips].sort((a, b) => a.start - b.start).some((c, i, all) => i > 0 && c.start < all[i - 1].start + all[i - 1].dur - 1e-6)
  const talk = () => {
    const p = newProject('Talk', { fps: 30 })
    p.assets['talk.mov'] = { hasVideo: true, hasAudio: true, duration: 30, width: 1920, height: 1080 }
    p.assets['bed.wav'] = { hasVideo: false, hasAudio: true, duration: 30 }
    return applyOps(p, [{ op: 'append', src: 'talk.mov', in: 0, out: 4 }, { op: 'append', src: 'talk.mov', in: 10, out: 14 }]).project
  }
  // At the start, at the cut and at the end: the storyline opens, so the first audio track has room.
  for (const [at, starts] of [[0.2, [0, 3, 7]], [4.1, [0, 4, 7]], [9, [0, 4, 8]]]) {
    const p = talk(), { calls } = drop(p, { at, magnetic: true, marks: { in: 20, out: 23 } })
    const result = applyOps(p, calls[0]).project, sound = result.tracks.find(t => t.id === 'A1')
    assert.deepEqual(sound.clips.map(c => c.start).sort((a, b) => a - b), starts, `drop at ${at}`)
    assert.equal(overlaps(sound), false)
    assert.equal(result.tracks.find(t => t.id === 'A2').clips.length, 0)
    for (const c of result.tracks.find(t => t.id === 'V1').clips) assert.equal(sound.clips.find(a => a.link === c.link).start, c.start)
  }
  // Music under the cut stays where it is, and the dialogue still shares the first track.
  const p = applyOps(talk(), [{ op: 'add_clip', src: 'bed.wav', track: 'A2', start: 0, dur: 20 }]).project
  const bed = structuredClone(p.tracks.find(t => t.id === 'A2')), { calls } = drop(p, { at: 4.1, magnetic: true, marks: { in: 20, out: 23 } })
  const result = applyOps(p, calls[0]).project
  assert.deepEqual(result.tracks.find(t => t.id === 'A2'), bed)
  assert.equal(result.tracks.find(t => t.id === 'A1').clips.length, 3)
  // An L cut that runs past the cut is still in the way, so the new sound goes below it.
  const lcut = talk()
  lcut.tracks.find(t => t.id === 'A1').clips[0].dur = 5
  lcut.tracks.find(t => t.id === 'A1').clips[1].start = 5; lcut.tracks.find(t => t.id === 'A1').clips[1].dur = 3; lcut.tracks.find(t => t.id === 'A1').clips[1].in = 11
  const run = drop(lcut, { at: 4.1, magnetic: true, marks: { in: 20, out: 23 } })
  assert.equal(run.calls[0][0].audioTrack, 'A2')
  assert.equal(overlaps(applyOps(lcut, run.calls[0]).project.tracks.find(t => t.id === 'A1')), false)
})

test('insert and overwrite drops keep naming the first unlocked audio track, and no audio track is refused', () => {
  for (const altKey of [true, false]) {
    const p = bedProject()
    p.tracks.find(t => t.id === 'A1').locked = true
    const { calls } = drop(p, { at: 1, magnetic: false, altKey })
    assert.deepEqual([calls[0][0].op, calls[0][0].audioTrack], [altKey ? 'insert' : 'overwrite', 'A2'])
  }
  for (const magnetic of [true, false]) {
    const p = bedProject()
    for (const t of p.tracks.filter(t => t.kind === 'audio')) t.locked = true
    const { calls, notices } = drop(p, { at: 4.2, magnetic })
    assert.equal(calls.length, 0)
    assert.match(notices[0].text, /unlocked audio track/)
  }
})
