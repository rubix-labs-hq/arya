import test from 'node:test'
import assert from 'node:assert/strict'
import { applyOps, clipEnd, newProject, snapToFrame } from '../core/project.js'
import { framePlan, resolveTracks } from '../core/render-plan.js'

const clipsOf = (p, id) => [...p.tracks.find(t => t.id === id).clips].sort((a, b) => a.start - b.start)
const decimals = n => (String(n).split('.')[1] ?? '').length

function assertTrackOnGrid(p, trackId, { continuous = true } = {}) {
  const row = clipsOf(p, trackId)
  for (const c of row) {
    assert.ok(decimals(c.start) <= 5, `${trackId} ${c.id} start has >5 decimals: ${c.start}`)
    assert.ok(decimals(c.dur) <= 5, `${trackId} ${c.id} dur has >5 decimals: ${c.dur}`)
    assert.equal(c.start, snapToFrame(c.start, p.fps), `${trackId} ${c.id} start ${c.start} is off the ${p.fps} fps grid (expected ${snapToFrame(c.start, p.fps)})`)
    const end = Math.round(clipEnd(c) * 1e5) / 1e5
    assert.equal(end, snapToFrame(end, p.fps), `${trackId} ${c.id} end ${clipEnd(c)} is off the ${p.fps} fps grid (expected ${snapToFrame(end, p.fps)})`)
  }
  for (let i = 1; i < row.length; i++) {
    const gap = row[i].start - clipEnd(row[i - 1])
    assert.ok(gap >= -1e-6, `${trackId}: ${row[i - 1].id} overlaps ${row[i].id} by ${-gap} s`)
    if (continuous) assert.ok(gap <= 1e-6, `${trackId}: unexpected gap of ${gap} s between ${row[i - 1].id} and ${row[i].id}`)
  }
}

for (const fps of [24, 30, 60, 30000 / 1001]) {
  for (const framesPerClip of [1, 2]) {
    test(`appending 20 ${framesPerClip}-frame clips at ${fps.toFixed(2)} fps stays on grid and resolves every frame accurately`, () => {
      let p = newProject('appends', { fps })
      p.assets['a.mp4'] = { duration: 10, hasVideo: true, hasAudio: false }
      for (let i = 0; i < 20; i++) p = applyOps(p, [{ op: 'append', src: 'a.mp4', dur: framesPerClip / fps }]).project
      assertTrackOnGrid(p, 'V1')
      const totalFrames = 20 * framesPerClip
      const last = clipsOf(p, 'V1').at(-1)
      assert.equal(Math.round(clipEnd(last) * 1e5) / 1e5, snapToFrame(totalFrames / fps, fps))
      for (let f = 0; f < totalFrames; f++) {
        const expectedId = `c${Math.floor(f / framesPerClip) + 1}`
        const nativeHit = resolveTracks(p, f / fps)[0]?.c?.id ?? null
        const browserHit = resolveTracks(p, (f + 0.0001) / fps)[0]?.c?.id ?? null
        assert.equal(nativeHit, expectedId, `fps=${fps} frame=${f} (exact f/fps): got ${nativeHit}, expected ${expectedId}`)
        assert.equal(browserHit, expectedId, `fps=${fps} frame=${f} ((f+0.0001)/fps): got ${browserHit}, expected ${expectedId}`)
      }
    })
  }
}

test('repeated inserts at 0 followed by append never drift into a 1-frame gap', () => {
  let p = newProject('inserts', { fps: 30 })
  p.assets['a.mp4'] = { duration: 10, hasVideo: true, hasAudio: true }
  for (let i = 0; i < 20; i++) p = applyOps(p, [{ op: 'insert', src: 'a.mp4', start: 0, dur: 2 / 30 }]).project
  p = applyOps(p, [{ op: 'append', src: 'a.mp4', dur: 2 / 30 }]).project
  assertTrackOnGrid(p, 'V1')
  assertTrackOnGrid(p, 'A1')
  const vClips = clipsOf(p, 'V1')
  assert.equal(vClips.at(-1).start, snapToFrame(40 / 30, 30))
  assert.equal(Math.round(clipEnd(vClips.at(-1)) * 1e5) / 1e5, snapToFrame(42 / 30, 30))
})

test('repeated splits keep exact meeting edges and preserve timeline end', () => {
  for (const fps of [24, 30, 60]) {
    let p = newProject('splits', { fps })
    p.assets['a.mp4'] = { duration: 10, hasVideo: true, hasAudio: true }
    p = applyOps(p, [{ op: 'append', src: 'a.mp4', dur: 2 }]).project
    for (let f = 2; f < fps * 2; f += 2) p = applyOps(p, [{ op: 'split', at: f / fps }]).project
    assertTrackOnGrid(p, 'V1')
    assertTrackOnGrid(p, 'A1')
    assert.equal(Math.round(clipEnd(clipsOf(p, 'V1').at(-1)) * 1e5) / 1e5, 2)
  }
})

test('move, duplicate, trim, roll, slide, ripple_delete, delete_range and close_gaps stay on the 5-decimal frame grid', () => {
  let p = newProject('ops', { fps: 30 })
  p.assets['a.mp4'] = { duration: 30, hasVideo: true, hasAudio: true }
  p = applyOps(p, [
    { op: 'append', src: 'a.mp4', dur: 2 / 30 },
    { op: 'append', src: 'a.mp4', dur: 1 },
    { op: 'append', src: 'a.mp4', dur: 1 },
  ]).project
  // Move c1 to frame 2 (after deleting c2, c3) -> must store 0.06667, not 0.0667
  const moved = applyOps(p, [{ op: 'delete', ids: ['c2', 'c3'] }, { op: 'move', id: 'c1', start: 2 / 30 }]).project
  assert.equal(clipsOf(moved, 'V1')[0].start, 0.06667)
  assertTrackOnGrid(moved, 'V1', { continuous: false })
  assertTrackOnGrid(moved, 'A1', { continuous: false })

  // Duplicate lands cleanly on frame grid
  const duped = applyOps(moved, [{ op: 'duplicate', id: 'c1' }]).project
  assertTrackOnGrid(duped, 'V1')
  assertTrackOnGrid(duped, 'A1')

  // Repeated ripple right trims by +2 frames stay exact
  let trimmed = p
  for (let i = 0; i < 10; i++) {
    const end = clipEnd(clipsOf(trimmed, 'V1')[0])
    trimmed = applyOps(trimmed, [{ op: 'trim', id: 'c1', edge: 'right', to: end + 2 / 30, ripple: true }]).project
  }
  assertTrackOnGrid(trimmed, 'V1')
  assertTrackOnGrid(trimmed, 'A1')
  assert.equal(clipsOf(trimmed, 'V1')[1].start, snapToFrame(22 / 30, 30))

  // Repeated left ripple trims by +2 frames stay exact
  for (let i = 0; i < 5; i++) {
    const c2 = clipsOf(trimmed, 'V1')[1]
    trimmed = applyOps(trimmed, [{ op: 'trim', id: 'c2', edge: 'left', to: c2.start + 2 / 30, ripple: true }]).project
  }
  assertTrackOnGrid(trimmed, 'V1')
  assertTrackOnGrid(trimmed, 'A1')
  assert.equal(clipsOf(trimmed, 'V1')[2].start, snapToFrame(42 / 30, 30))

  // Roll edit to a non-terminating frame stays exact on both clips
  const rolled = applyOps(trimmed, [{ op: 'roll', a: 'c1', b: 'c2', to: 20 / 30 }]).project
  assertTrackOnGrid(rolled, 'V1')
  assertTrackOnGrid(rolled, 'A1')
  assert.equal(clipsOf(rolled, 'V1')[1].start, snapToFrame(20 / 30, 30))

  // Slide middle clip by +2 frames stays exact
  const slid = applyOps(rolled, [{ op: 'slide', id: 'c2', delta: 2 / 30 }]).project
  assertTrackOnGrid(slid, 'V1')
  assertTrackOnGrid(slid, 'A1')
  assert.equal(clipsOf(slid, 'V1')[1].start, snapToFrame(22 / 30, 30))

  // Close gaps across many 2-frame clips stays exact
  let gapped = newProject('gaps', { fps: 30 })
  gapped.assets['a.mp4'] = { duration: 30, hasVideo: true, hasAudio: false }
  gapped = applyOps(gapped, [{ op: 'append', src: 'a.mp4', dur: 4 }]).project
  for (let f = 2; f < 60; f += 2) gapped = applyOps(gapped, [{ op: 'split', at: f / 30 }]).project
  gapped = applyOps(gapped, [{ op: 'lift', id: 'c1' }, { op: 'close_gaps', track: 'V1' }]).project
  assertTrackOnGrid(gapped, 'V1')
  assert.equal(Math.round(clipEnd(clipsOf(gapped, 'V1').at(-1)) * 1e5) / 1e5, snapToFrame(118 / 30, 30))
})

test('speed changes and round-trips stay on the frame grid without drift', () => {
  let p = newProject('speed', { fps: 30 })
  p.assets['a.mp4'] = { duration: 30, hasVideo: true, hasAudio: true }
  p = applyOps(p, [{ op: 'append', src: 'a.mp4', dur: 2 / 30 }, { op: 'append', src: 'a.mp4', dur: 1 }]).project
  const slow = applyOps(p, [{ op: 'speed', id: 'c1', speed: 0.5 }]).project
  assertTrackOnGrid(slow, 'V1')
  assertTrackOnGrid(slow, 'A1')
  assert.equal(clipsOf(slow, 'V1')[1].start, snapToFrame(4 / 30, 30))

  const restored = applyOps(slow, [{ op: 'speed', id: 'c1', speed: 1, ripple: true }]).project
  assertTrackOnGrid(restored, 'V1')
  assertTrackOnGrid(restored, 'A1')
  assert.equal(clipsOf(restored, 'V1')[1].start, snapToFrame(2 / 30, 30))

  // Even a non-frame-multiple speed (20x on 100 frames) round-trips back to the exact frame grid
  let fast = newProject('fast', { fps: 30 })
  fast.assets['a.mp4'] = { duration: 30, hasVideo: true, hasAudio: false }
  fast = applyOps(fast, [{ op: 'append', src: 'a.mp4', dur: 100 / 30 }]).project
  fast = applyOps(fast, [{ op: 'speed', id: 'c1', speed: 20 }, { op: 'speed', id: 'c1', speed: 1 }]).project
  assertTrackOnGrid(fast, 'V1')
  assert.equal(clipsOf(fast, 'V1')[0].dur, snapToFrame(100 / 30, 30))
})

test('burned-in captions starting and ending on non-terminating frames appear on the exact right frames in framePlan', () => {
  let p = newProject('captions', { fps: 30 })
  p = applyOps(p, [{
    op: 'captions',
    burnIn: true,
    items: [
      { t: 2 / 30, end: 4 / 30, text: 'First' },
      { t: 4 / 30, end: 6 / 30, text: 'Second' },
    ],
  }]).project
  assertTrackOnGrid(p, 'C1', { continuous: true })
  assert.deepEqual(framePlan(p, 1 / 30).captions.map(c => c.text), [])
  assert.deepEqual(framePlan(p, 2 / 30).captions.map(c => c.text), ['First'])
  assert.deepEqual(framePlan(p, 3 / 30).captions.map(c => c.text), ['First'])
  assert.deepEqual(framePlan(p, 4 / 30).captions.map(c => c.text), ['Second'])
  assert.deepEqual(framePlan(p, 5 / 30).captions.map(c => c.text), ['Second'])
  assert.deepEqual(framePlan(p, 6 / 30).captions.map(c => c.text), [])
})

test('freeze and precompose keep stored edges on the frame grid', () => {
  let p = newProject('freeze-precomp', { fps: 30 })
  p.assets['a.mp4'] = { duration: 10, hasVideo: true, hasAudio: false }
  p = applyOps(p, [{ op: 'append', src: 'a.mp4', dur: 1 }]).project
  const frozen = applyOps(p, [{ op: 'freeze', id: 'c1', at: 2 / 30, dur: 2 / 30 }]).project
  assertTrackOnGrid(frozen, 'V1')
  assert.equal(Math.round(clipEnd(clipsOf(frozen, 'V1').at(-1)) * 1e5) / 1e5, snapToFrame(32 / 30, 30))

  const pre = applyOps(frozen, [{ op: 'precompose', ids: [clipsOf(frozen, 'V1')[1].id], name: 'Hold' }]).project
  assertTrackOnGrid(pre, 'V1')
  assert.equal(pre.comps.k1.duration, snapToFrame(2 / 30, 30))
})

test('high-speed retime never shrinks a clip below one frame or desyncs linked audio', () => {
  let p = newProject('high-speed', { fps: 30 })
  p.assets['a.mp4'] = { duration: 10, hasVideo: true, hasAudio: true }
  p = applyOps(p, [{ op: 'append', src: 'a.mp4', dur: 2 / 30 }]).project
  const fast = applyOps(p, [{ op: 'speed', id: 'c1', speed: 20 }]).project
  const v = clipsOf(fast, 'V1')[0], a = clipsOf(fast, 'A1')[0]
  assert.equal(v.dur, snapToFrame(1 / 30, 30))
  assert.equal(a.dur, v.dur)
  assert.equal(a.start, v.start)
  assertTrackOnGrid(fast, 'V1')
  assertTrackOnGrid(fast, 'A1')
})

test('adjacent millisecond transcript captions snap ends cleanly without 1-frame overlaps', () => {
  const p = applyOps(newProject('transcript-captions', { fps: 30 }), [{
    op: 'captions',
    burnIn: true,
    items: [
      { t: 0.017, end: 1.016, text: 'A' },
      { t: 1.016, end: 2.0, text: 'B' },
    ],
  }]).project
  assertTrackOnGrid(p, 'C1', { continuous: true })
  assert.deepEqual(framePlan(p, 1.0).captions.map(c => c.text), ['B'])
})

test('non-frame-multiple media duration is never exceeded by makeClips, and compDuration keeps 5 decimals', () => {
  let p = newProject('asset-bound', { fps: 30 })
  p.assets['short.mp4'] = { duration: 1.52, hasVideo: true, hasAudio: false }
  p = applyOps(p, [{ op: 'append', src: 'short.mp4' }]).project
  assert.ok(clipsOf(p, 'V1')[0].dur <= 1.52, `dur ${clipsOf(p, 'V1')[0].dur} exceeded asset duration 1.52`)
  assertTrackOnGrid(p, 'V1')

  // Unset comp.duration computes 5-decimal end so reversing a comp_clip does not clamp off-grid
  let c = applyOps(newProject('comp-prec', { fps: 30 }), [
    { op: 'add_comp', name: 'Short' },
    { op: 'add_color', comp: 'k1', start: 0, dur: 4 / 30 },
    { op: 'comp_clip', target: 'k1', track: 'V1', start: 0 },
  ]).project
  c = applyOps(c, [{ op: 'speed', id: 'c2', speed: 1, reverse: true }]).project
  assert.equal(clipsOf(c, 'V1')[0].dur, snapToFrame(4 / 30, 30))
  assertTrackOnGrid(c, 'V1')
})

test('library_apply preserves frame-grid alignment when placing a saved clip at a different frame phase', () => {
  let p = applyOps(newProject('lib', { fps: 30 }), [
    { op: 'add_title', track: 'V1', start: 0, dur: 2 / 30, text: 'Hi' },
    { op: 'library_save', category: 'title', name: 'Short title', source: { clip: 'c1' } },
  ]).project
  const item = p.library.items[0].id
  p = applyOps(p, [{ op: 'library_apply', item, track: 'V2', start: 2 / 30 }]).project
  assertTrackOnGrid(p, 'V2', { continuous: false })
  const placed = clipsOf(p, 'V2')[0]
  assert.equal(placed.start, snapToFrame(2 / 30, 30))
  assert.equal(Math.round(clipEnd(placed) * 1e5) / 1e5, snapToFrame(4 / 30, 30))
})
