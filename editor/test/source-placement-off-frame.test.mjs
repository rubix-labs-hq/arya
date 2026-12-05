import test from 'node:test'
import assert from 'node:assert/strict'
import { applyOps, clipEnd, newProject } from '../core/project.js'
import { sourcePlacementPlan } from '../web/ui/source-media.js'

// A paused playhead sits wherever the audio clock stopped, so Insert (W) and Overwrite (D) at
// the playhead often get a time between frames. 1.01 s rounds down to frame 30 at 30 fps and
// 1.03 s rounds up to frame 31.
function fixture() {
  let p = newProject('Off-frame placement')
  p.assets['media/a.mp4'] = { duration: 20, hasVideo: true, hasAudio: true }
  p.assets['media/b.mp4'] = { duration: 20, hasVideo: true, hasAudio: true }
  p = applyOps(p, [{ op: 'append', src: 'media/a.mp4', dur: 4 }, { op: 'append', src: 'media/a.mp4', in: 5, dur: 4 }]).project
  return p
}

const clipsOf = (p, id) => [...p.tracks.find(t => t.id === id).clips].sort((a, b) => a.start - b.start)
const onFrame = (t, fps) => Math.abs(t * fps - Math.round(t * fps)) < 1e-3
const decimals = t => (String(t).split('.')[1] ?? '').length

for (const mode of ['insert', 'overwrite']) {
  for (const playhead of [1.01, 1.03]) {
    test(`${mode} at a playhead between frames (${playhead} s) leaves no overlap, gap or sync offset`, () => {
      const p = fixture()
      const op = sourcePlacementPlan(p, { src: 'media/b.mp4', in: 0, out: 1 }, mode, playhead)
      const out = applyOps(p, [op]).project
      const picture = clipsOf(out, 'V1').find(c => c.src === 'media/b.mp4')
      const sound = clipsOf(out, 'A1').find(c => c.src === 'media/b.mp4')
      assert.equal(sound.link, picture.link)

      // The new clip lands on a frame, whole, with its sound beside it.
      assert.ok(onFrame(picture.start, out.fps), `new clip starts between frames at ${picture.start}`)
      assert.ok(Math.abs(picture.dur - 1) < 1e-4, `new clip lost length: ${picture.dur}`)
      assert.equal(picture.in, 0)
      assert.deepEqual([sound.start, sound.dur, sound.in], [picture.start, picture.dur, picture.in], 'picture and sound drifted apart')

      for (const id of ['V1', 'A1']) {
        const row = clipsOf(out, id)
        // Times keep 5 decimals at most, never float noise such as 2.0300000000000002.
        for (const c of row) assert.ok(decimals(c.start) <= 5, `${id} ${c.id} start stored as ${c.start}`)
        for (let i = 1; i < row.length; i++) {
          const gap = row[i].start - clipEnd(row[i - 1])
          assert.ok(gap > -1e-4, `${id}: ${row[i - 1].id} overlaps ${row[i].id} by ${-gap}`)
          // Both edits keep the track continuous: the source fills the cut, or covers what it replaces.
          assert.ok(gap < 1e-4, `${id}: gap of ${gap} between ${row[i - 1].id} and ${row[i].id}`)
        }
        const placed = row.find(c => c.src === 'media/b.mp4')
        const before = row[row.indexOf(placed) - 1], after = row[row.indexOf(placed) + 1]
        assert.ok(Math.abs(clipEnd(before) - placed.start) < 1e-4, `${id}: head ends at ${clipEnd(before)}, new clip starts at ${placed.start}`)
        assert.ok(Math.abs(after.start - clipEnd(placed)) < 1e-4, `${id}: next clip starts at ${after.start}, new clip ends at ${clipEnd(placed)}`)
      }
      // Insert pushes the rest by the new clip's length; overwrite keeps the length of the timeline.
      const end = Math.max(...out.tracks.flatMap(t => t.clips).map(clipEnd))
      assert.ok(Math.abs(end - (mode === 'insert' ? 9 : 8)) < 1e-4, `timeline ends at ${end}`)

      // A plain trim of the new clip still stops at the clip after it instead of covering it.
      const trimmed = applyOps(out, [{ op: 'trim', id: picture.id, edge: 'right', to: clipEnd(picture) + 0.5 }]).project
      const row = clipsOf(trimmed, 'V1'), at = row.findIndex(c => c.id === picture.id)
      assert.ok(row[at + 1].start - clipEnd(row[at]) > -1e-4, `trim ran ${clipEnd(row[at]) - row[at + 1].start} s over ${row[at + 1].id}`)
    })
  }
}
