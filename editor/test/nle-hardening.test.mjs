// Regression tests for NLE hardening improvements inspired by Kdenlive, Shotcut, and Blender VSE.
import assert from 'node:assert/strict'
import test from 'node:test'

import { applyOps, newProject, validateProjectInvariants, TRANSITIONS } from '../core/project.js'
import { editNotes } from '../core/edit-notes.js'
import { buildSnapIndex, closestSnap, expandedExcludeIds, nextSnap, prevSnap } from '../core/snap.js'
import { checkProjectDependencies } from '../core/project-check.js'
import { chapterSections, estimateExportBytes } from '../core/processing-export.js'
import { parseTimecodeToSeconds, toFFMetadataChapters, toYouTubeChapters } from '../core/interchange.js'
import { toEDL } from '../core/edl.js'
import { cullOccludedLayers, isOpaqueFullFrame, resolveTracks } from '../core/render-plan.js'
import { audioPlanSignature } from '../core/audio-plan.js'

function mediaProject() {
  const p = newProject('Hardening', { width: 1920, height: 1080, fps: 30 })
  p.assets['media/a.mp4'] = { duration: 20, width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true }
  p.assets['media/b.mp4'] = { duration: 20, width: 1920, height: 1080, fps: 30, hasVideo: true, hasAudio: true }
  return p
}

// ---------------------------------------------------------------- Pillar 1: Core invariants & ops

test('deleting a matte source clears dangling matte references and prevents ID hijacking', () => {
  let p = mediaProject()
  p = applyOps(p, [
    { op: 'add_color', color: '#112233', start: 0, dur: 5, track: 'V1' }, // c1
    { op: 'add_color', color: '#ffffff', start: 0, dur: 5, track: 'V2' }, // c2
    { op: 'matte', id: 'c1', matte: { mode: 'alpha', source: 'c2' } },
  ]).project
  assert.equal(p.tracks[0].clips[0].matte?.source, 'c2')
  // Self-matte and mutual matte cycles are rejected.
  assert.throws(() => applyOps(p, [{ op: 'matte', id: 'c1', matte: { mode: 'alpha', source: 'c1' } }]), /cannot use itself/)
  assert.throws(() => applyOps(p, [{ op: 'matte', id: 'c2', matte: { mode: 'alpha', source: 'c1' } }]), /loop/)
  // Deleting c2 clears c1's matte so a later new clip reusing id c2 cannot hijack it.
  p = applyOps(p, [{ op: 'delete', id: 'c2' }]).project
  assert.equal(p.tracks[0].clips[0].matte, undefined)
  p = applyOps(p, [{ op: 'add_color', color: '#ff0000', start: 0, dur: 5, track: 'V2' }]).project
  assert.equal(p.tracks[1].clips[0].id, 'c2')
  assert.equal(p.tracks[0].clips[0].matte, undefined)
})

test('update, keyframe, keyframe_ease, link, and replace enforce structural invariants', () => {
  let p = mediaProject()
  p = applyOps(p, [
    { op: 'add_clip', src: 'media/a.mp4', track: 'V1', start: 0, dur: 5 }, // c1 + c1a
    { op: 'add_color', color: '#223344', start: 6, dur: 4, track: 'V1' }, // c2
  ]).project
  assert.throws(() => applyOps(p, [{ op: 'update', id: 'c1', set: { speed: 0 } }]), /speed/)
  assert.throws(() => applyOps(p, [{ op: 'update', id: 'c1', set: { speed: Number.NaN } }]), /speed/)
  assert.throws(() => applyOps(p, [{ op: 'update', id: 'c1', set: { in: -1 } }]), /in/)
  assert.throws(() => applyOps(p, [{ op: 'update', id: 'c1', set: { fadeIn: -0.5 } }]), /fadeIn/)
  assert.throws(() => applyOps(p, [{ op: 'update', id: 'c1', set: { parent: 'c1' } }]), /loop/)
  assert.throws(() => applyOps(p, [{ op: 'update', id: 'c1', set: { matte: { mode: 'alpha', source: 'c1' } } }]), /itself/)
  assert.throws(() => applyOps(p, [{ op: 'update', id: 'c1', set: { expr: { x: '1 + (' } } }]), /expression/)
  assert.throws(() => applyOps(p, [{ op: 'keyframe', id: 'c1', prop: 'x', at: 1, value: Number.NaN }]), /finite/)
  assert.throws(() => applyOps(p, [{ op: 'keyframe', id: 'c1', prop: '__proto__.polluted', at: 1, value: 1 }]), /invalid/)
  assert.throws(() => applyOps(p, [{ op: 'keyframe_ease', id: 'c1', prop: 'constructor', index: 0, value: 1 }]), /invalid/)
  // Replace rejects corrupt projects (zero duration, duplicate IDs in scope, cyclic comps).
  const badDur = structuredClone(p)
  badDur.tracks[0].clips[0].dur = 0
  assert.throws(() => applyOps(p, [{ op: 'replace', project: badDur }]), /dur/)
  const dupId = structuredClone(p)
  dupId.tracks[0].clips[1].id = 'c1'
  assert.throws(() => applyOps(p, [{ op: 'replace', project: dupId }]), /Duplicate clip id/)
  assert.equal(validateProjectInvariants(p), true)
})

test('link allocates unique non-colliding IDs and cleans up orphaned single-member links', () => {
  let p = mediaProject()
  p = applyOps(p, [
    { op: 'add_clip', src: 'media/a.mp4', track: 'V1', start: 0, dur: 5 }, // c1 + c1a with link Lc1
    { op: 'add_color', color: '#ff0000', start: 6, dur: 2, track: 'V1' }, // c2
  ]).project
  const res = applyOps(p, [{ op: 'link', ids: ['c1', 'c2'] }]).project
  const c1 = res.tracks[0].clips.find(c => c.id === 'c1')
  const c2 = res.tracks[0].clips.find(c => c.id === 'c2')
  const c1a = res.tracks[3].clips.find(c => c.id === 'c1a')
  assert.equal(c1.link, c2.link)
  assert.ok(c1.link)
  assert.equal(c1a.link, undefined, 'orphaned single-member link should be removed')
})

test('shift_from (spacer), close_gap, join, and rippleAll work atomically and keep sync', () => {
  let p = mediaProject()
  p = applyOps(p, [
    { op: 'add_clip', src: 'media/a.mp4', track: 'V1', start: 0, dur: 6 }, // c1 + c1a
    { op: 'marker', t: 4, label: 'Beat' },
  ]).project
  // Split at 3s, then join back into one contiguous 6s clip (with linked audio!).
  p = applyOps(p, [{ op: 'blade', at: 3 }]).project
  assert.equal(p.tracks[0].clips.length, 2)
  assert.equal(p.tracks[3].clips.length, 2)
  const joined = applyOps(p, [{ op: 'join', id: 'c1' }]).project
  assert.equal(joined.tracks[0].clips.length, 1)
  assert.equal(joined.tracks[0].clips[0].dur, 6)
  assert.equal(joined.tracks[3].clips.length, 1)
  assert.equal(joined.tracks[3].clips[0].dur, 6)

  // Spacer (shift_from) shifts clips at or after 3s forward by 2s and shifts marker too.
  let spaced = applyOps(p, [{ op: 'shift_from', at: 3, delta: 2 }]).project
  assert.equal(spaced.tracks[0].clips[1].start, 5)
  assert.equal(spaced.tracks[3].clips[1].start, 5)
  assert.equal(spaced.markers[0].t, 6)
  // Negative shift_from clamps against upstream clip end (3s) so it never overlaps!
  const clamped = applyOps(spaced, [{ op: 'shift_from', at: 5, delta: -10 }]).project
  assert.equal(clamped.tracks[0].clips[1].start, 3)

  // close_gap closes only the targeted gap across all tracks and pulls marker back.
  const closedAll = applyOps(spaced, [{ op: 'close_gap', at: 4, allTracks: true }]).project
  assert.equal(closedAll.tracks[0].clips[1].start, 3)
  assert.equal(closedAll.tracks[3].clips[1].start, 3)
  assert.equal(closedAll.markers[0].t, 4)

  // rippleAll shifts unlinked B-roll on V2 and markers together with ripple_delete on V1.
  let multi = applyOps(spaced, [{ op: 'add_color', color: '#00ff00', start: 6, dur: 2, track: 'V2' }]).project
  multi = applyOps(multi, [{ op: 'ripple_delete', id: 'c1', rippleAll: true }]).project
  assert.equal(multi.tracks[0].clips[0].start, 2) // 5 - 3
  assert.equal(multi.tracks[1].clips[0].start, 3) // 6 - 3
  assert.equal(multi.markers[0].t, 3) // 6 - 3

  // rippleAll clamps negative shifts against upstream video clips on V2 so clips never overlap.
  let blocked = applyOps(spaced, [
    { op: 'add_color', color: '#00ff00', start: 0, dur: 4.5, track: 'V2' },
    { op: 'add_color', color: '#0000ff', start: 5, dur: 2, track: 'V2' },
  ]).project
  blocked = applyOps(blocked, [{ op: 'ripple_delete', id: 'c1', rippleAll: true }]).project
  assert.equal(blocked.tracks[1].clips[1].start, 4.5, 'V2 clip must clamp against upstream V2 clip end')

  // join refuses unrelated non-media clips (titles, colors, mismatched comps).
  let nonMedia = applyOps(mediaProject(), [
    { op: 'add_title', text: 'One', start: 0, dur: 2, track: 'V1' },
    { op: 'add_title', text: 'Two', start: 2, dur: 2, track: 'V1' },
  ]).project
  assert.throws(() => applyOps(nonMedia, [{ op: 'join', id: 'c1' }]), /cannot join title/)
})

test('editNotes flags accidental 1-2 frame flash gaps on visible video tracks', () => {
  let before = mediaProject()
  before = applyOps(before, [
    { op: 'add_color', color: '#111111', start: 0, dur: 2, track: 'V1' },
    { op: 'add_color', color: '#222222', start: 2, dur: 2, track: 'V1' },
  ]).project
  const after = applyOps(before, [{ op: 'move', id: 'c2', start: 2 + 1 / 30 }]).project
  const notes = editNotes(before, after, { ops: [{ op: 'move', id: 'c2', start: 2 + 1 / 30 }] })
  assert.ok(notes.some(n => /1-frame gap/.test(n)), `expected flash-gap note, got: ${notes.join(' | ')}`)
})

test('SnapIndex excludes moving clips and their linked partners and navigates O(log N)', () => {
  let p = mediaProject()
  p = applyOps(p, [
    { op: 'add_clip', src: 'media/a.mp4', track: 'V1', start: 2, dur: 4 }, // c1 + c1a (2..6)
    { op: 'add_color', color: '#fff', start: 10, dur: 2, track: 'V1' }, // c2 (10..12)
    { op: 'range', in: 1, out: 8 },
  ]).project
  const idx = buildSnapIndex(p, { playhead: 5 })
  const exclude = expandedExcludeIds(p, ['c1'], true)
  assert.ok(exclude.has('c1') && exclude.has('c1a'))
  // Moving c1 must not snap to its own or c1a's original 2.0s or 6.0s edge.
  assert.equal(closestSnap(idx, 2.01, 0.2, exclude), null)
  assert.equal(closestSnap(idx, 6.01, 0.2, exclude), null)
  // But it still snaps to non-excluded anchors (range in 1.0, playhead 5.0, c2 10.0).
  assert.equal(closestSnap(idx, 1.05, 0.2, exclude), 1)
  assert.equal(closestSnap(idx, 9.92, 0.2, exclude), 10)
  assert.equal(nextSnap(idx, 0), 1)
  assert.equal(prevSnap(idx, 10), 8)
})

// ---------------------------------------------------------------- Pillar 2 & 3: Export, chapters, EDL, project check

test('chapterSections, toFFMetadataChapters, and toYouTubeChapters format chapters cleanly', () => {
  let p = mediaProject()
  p = applyOps(p, [
    { op: 'add_color', color: '#000', start: 0, dur: 120, track: 'V1' },
    { op: 'marker', t: 0, label: 'Opening', kind: 'chapter' },
    { op: 'marker', t: 45, label: 'Demo = Fast; #1', kind: 'chapter' },
    { op: 'marker', t: 90, label: 'Wrap up', kind: 'chapter' },
    { op: 'marker', t: 20, label: 'Not a chapter', kind: 'marker' },
  ]).project
  const sections = chapterSections(p)
  assert.equal(sections.length, 3)
  assert.deepEqual(sections.map(s => s.name), ['Opening', 'Demo = Fast; #1', 'Wrap up'])
  const ffmeta = toFFMetadataChapters(p)
  assert.match(ffmeta, /^;FFMETADATA1/)
  assert.match(ffmeta, /title=Demo \\= Fast\\; \\#1/)
  const yt = toYouTubeChapters(p)
  assert.equal(yt, '0:00 Opening\n0:45 Demo = Fast; #1\n1:30 Wrap up')
})

test('parseTimecodeToSeconds handles NDF and drop-frame timecodes and toEDL applies asset timecodeStart', () => {
  assert.equal(parseTimecodeToSeconds('01:00:00:00', 30), 3600)
  assert.equal(parseTimecodeToSeconds('00:01:00;02', 29.97), 60.06)
  assert.equal(parseTimecodeToSeconds('not-a-tc', 30), null)
  let p = mediaProject()
  p.assets['media/a.mp4'].timecodeStart = 3600 // 01:00:00:00
  p = applyOps(p, [{ op: 'add_clip', src: 'media/a.mp4', track: 'V1', start: 0, dur: 2, in: 5 }]).project
  const edl = toEDL(p)
  assert.match(edl, /01:00:05:00 01:00:07:00 01:00:00:00 01:00:02:00/)
})

test('estimateExportBytes scales with preset, resolution, and duration', () => {
  const h264 = estimateExportBytes({ preset: 'h264-web', width: 1920, height: 1080, fps: 30, range: { in: 0, out: 60 } })
  const prores = estimateExportBytes({ preset: 'prores-4444', width: 3840, height: 2160, fps: 60, range: { in: 0, out: 60 } })
  assert.ok(h264 > 16 * 1024 * 1024)
  assert.ok(prores > h264 * 10)
})

test('checkProjectDependencies audits missing media with proxy fallback, missing LUTs, VFR, and unknown fonts', () => {
  let p = mediaProject()
  p.assets['media/a.mp4'].proxy = '.reel/proxies/a.mp4'
  p.assets['media/b.mp4'].vfr = true
  p = applyOps(p, [
    { op: 'add_clip', src: 'media/a.mp4', track: 'V1', start: 0, dur: 4 },
    { op: 'update', id: 'c1', set: { grade: { lut: 'luts/missing.cube' } } },
    { op: 'add_title', text: 'Hi', start: 0, dur: 3, title: { font: 'RareCustomFont' } },
  ]).project
  const present = new Set(['.reel/proxies/a.mp4', 'media/b.mp4'])
  const report = checkProjectDependencies(p, { exists: rel => present.has(rel) })
  assert.equal(report.ok, false)
  assert.equal(report.missingMedia.length, 1)
  assert.equal(report.missingMedia[0].status, 'missing-original-has-proxy')
  assert.equal(report.vfrMedia.length, 1)
  assert.equal(report.missingLuts[0].path, 'luts/missing.cube')
  assert.equal(report.unknownFonts[0].font, 'RareCustomFont')
})

// ---------------------------------------------------------------- Pillar 4 & 5: Occlusion culling, gammaCross, audio signature

test('cullOccludedLayers drops lower clips hidden beneath full-frame opaque B-roll while preserving mattes', () => {
  let p = mediaProject()
  p = applyOps(p, [
    { op: 'add_clip', src: 'media/a.mp4', track: 'V1', start: 0, dur: 5 }, // c1 (opaque bottom)
    { op: 'add_clip', src: 'media/b.mp4', track: 'V2', start: 0, dur: 5 }, // c2 (opaque top)
  ]).project
  assert.equal(isOpaqueFullFrame(p, p.tracks[1].clips[0], 1), true)
  const entries = resolveTracks(p, 1)
  assert.equal(entries.length, 2)
  const culled = cullOccludedLayers(p, entries, 1)
  assert.equal(culled.length, 1)
  assert.equal(culled[0].c.id, 'c2')
  // Lower opacity or scaling down disables occlusion so V1 stays visible.
  const semi = applyOps(p, [{ op: 'update', id: 'c2', set: { opacity: 0.8 } }]).project
  assert.equal(cullOccludedLayers(semi, resolveTracks(semi, 1), 1).length, 2)
  const pip = applyOps(p, [{ op: 'update', id: 'c2', set: { scale: 0.5 } }]).project
  assert.equal(cullOccludedLayers(pip, resolveTracks(pip, 1), 1).length, 2)
  // gammaCross is an accepted transition.
  assert.ok(TRANSITIONS.includes('gammaCross'))
  const tr = applyOps(p, [{ op: 'transition', id: 'c2', type: 'gammaCross', dur: 1 }]).project
  assert.equal(tr.tracks[1].clips[0].transitionIn.type, 'gammaCross')
})

test('audioPlanSignature is invariant to visual-only edits and changes on audio edits', () => {
  let p = mediaProject()
  p = applyOps(p, [
    { op: 'add_clip', src: 'media/a.mp4', track: 'V1', start: 0, dur: 5 },
    { op: 'add_title', text: 'Hello', start: 0, dur: 3 },
  ]).project
  const sig0 = audioPlanSignature(p)
  const graded = applyOps(p, [{ op: 'update', id: 'c1', set: { grade: { exposure: 0.5 }, scale: 1.2 } }]).project
  assert.equal(audioPlanSignature(graded), sig0, 'visual grade/scale edit must not change audio signature')
  const titled = applyOps(graded, [{ op: 'update', id: 'c2', set: { title: { text: 'World' } } }]).project
  assert.equal(audioPlanSignature(titled), sig0, 'title edit must not change audio signature')
  const louder = applyOps(titled, [{ op: 'update', id: 'c1a', set: { volume: 3 } }]).project
  assert.notEqual(audioPlanSignature(louder), sig0, 'volume edit must change audio signature')
})

function splitMedia() {
  return applyOps(mediaProject(), [
    { op: 'add_clip', src: 'media/a.mp4', track: 'V1', start: 0, dur: 6 },
    { op: 'blade', at: 3 },
  ]).project
}

test('native selection joins in timeline order, preserving outer fades and animation', () => {
  const p = splitMedia()
  const [a, b] = p.tracks[0].clips
  a.fadeIn = 0.3
  b.fadeOut = 0.5
  a.anim = { x: [[1, 10], [5, 30]] }
  b.anim = { x: [[-2, 10], [2, 30]] }
  const joined = applyOps(p, [{ op: 'join', ids: [b.id, a.id] }]).project
  assert.deepEqual(joined.tracks[0].clips, [{ ...a, dur: 6, fadeOut: 0.5 }])
  assert.equal(joined.tracks[3].clips.length, 1)
  assert.throws(() => applyOps(p, [{ op: 'join', ids: [a.id, a.id] }]))
  assert.throws(() => applyOps(p, [{ op: 'join', ids: [a.id, p.tracks[3].clips[1].id] }]))
})

test('join never swallows a frame, a source slip, or a separate edit', () => {
  for (const patch of [{ start: 3 + 1 / 30 }, { start: 3 - 1 / 30 }, { in: 3 + 1 / 30 },
    { opacity: 0.2 }, { transitionIn: { type: 'gammaCross', dur: 1 } }, { anim: { x: [[1, 50]] } }]) {
    const p = splitMedia()
    Object.assign(p.tracks[0].clips[1], patch)
    assert.throws(() => applyOps(p, [{ op: 'join', id: 'c1' }]), undefined, JSON.stringify(patch))
  }
})

test('linked join checks the entire edit before consuming audio or video', () => {
  for (const change of [t => { t.locked = true }, t => { t.clips[1].volume = 0.1 }, t => { t.clips[1].in++ }]) {
    const p = splitMedia()
    change(p.tracks[3])
    assert.throws(() => applyOps(p, [{ op: 'join', id: 'c1' }]))
    const solo = applyOps(p, [{ op: 'join', id: 'c1', unlinked: true }]).project
    assert.equal(solo.tracks[0].clips.length, 1)
    assert.equal(solo.tracks[3].clips.length, 2)
  }
})

test('a track spacer stops linked audio at the next stationary clip', () => {
  const p = applyOps(mediaProject(), [
    { op: 'add_clip', src: 'media/a.mp4', track: 'V1', start: 1, dur: 3 },
    { op: 'add_clip', src: 'media/b.mp4', track: 'V2', start: 5, dur: 2 },
  ]).project
  const moved = applyOps(p, [{ op: 'shift_from', tracks: ['V1'], at: 1, delta: 10 }]).project
  assert.equal(moved.tracks[0].clips[0].start, 2)
  assert.deepEqual(moved.tracks[3].clips.map(c => c.start), [2, 5])
})

test('new split groups cannot attach themselves to an imported link with the same name', () => {
  const p = splitMedia()
  for (const t of [p.tracks[0], p.tracks[3]]) t.clips[0].link = 'Lc4'
  const cut = applyOps(p, [{ op: 'blade', at: 4 }]).project
  const [first, , tail] = cut.tracks[0].clips
  assert.notEqual(first.link, tail.link)
  assert.equal(tail.link, cut.tracks[3].clips[2].link)
  assert.throws(() => applyOps(p, [{ op: 'link', ids: ['c1', 'c1'] }]))
})

test('insert and overwrite reserve separate groups for incoming media and split tails', () => {
  const p = splitMedia()
  for (const t of [p.tracks[0], p.tracks[3]]) {
    t.clips[0].link = 'Lc4'
    t.clips[1].link = 'Lc5'
  }
  for (const op of ['insert', 'overwrite']) {
    const out = applyOps(p, [{ op, src: 'media/b.mp4', track: 'V1', start: 1, dur: 1 }]).project
    const links = t => out.tracks[t].clips.map(c => c.link)
    assert.equal(new Set(links(0)).size, 4, op)
    assert.deepEqual(links(0), links(3), op)
  }
})
