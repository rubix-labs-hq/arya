import test from 'node:test'
import assert from 'node:assert/strict'
import { newProject, applyOps } from '../core/project.js'

// In a J or L cut the sound starts before or ends after its picture. Speed and Reverse change how
// the shot reads its recording, so they must keep the picture and its sound on the same moment,
// leave the neighbouring shots alone, and move every later shot by one amount on every track.

const media = { duration: 30, width: 1920, height: 1080, hasVideo: true, hasAudio: true }

// Three shots, each with linked sound. c2 is a J cut: its sound c2a starts 1 s before its picture,
// under the end of c1, whose sound c1a stops at 4 s to make room.
function sequence({ c2In = 10 } = {}) {
  const p = newProject('speed sync')
  p.assets = { 'a.mp4': { ...media }, 'b.mp4': { ...media }, 'c.mp4': { ...media } }
  return applyOps(p, [
    { op: 'add_clip', src: 'a.mp4', track: 'V1', start: 0, in: 0, dur: 5 },
    { op: 'add_clip', src: 'b.mp4', track: 'V1', start: 5, in: c2In, dur: 5 },
    { op: 'add_clip', src: 'c.mp4', track: 'V1', start: 10, in: 10, dur: 5 },
    { op: 'trim', id: 'c1a', edge: 'right', to: 4, unlinked: true },
    { op: 'trim', id: 'c2a', edge: 'left', to: 4, unlinked: true },
  ]).project
}

// The same three shots where c2 is an L cut: its sound runs 1 s past its picture, and c3's sound
// starts 1 s later to make room.
function lSequence() {
  const p = newProject('speed sync')
  p.assets = { 'a.mp4': { ...media }, 'b.mp4': { ...media }, 'c.mp4': { ...media } }
  return applyOps(p, [
    { op: 'add_clip', src: 'a.mp4', track: 'V1', start: 0, in: 0, dur: 5 },
    { op: 'add_clip', src: 'b.mp4', track: 'V1', start: 5, in: 10, dur: 5 },
    { op: 'add_clip', src: 'c.mp4', track: 'V1', start: 10, in: 10, dur: 5 },
    { op: 'trim', id: 'c3a', edge: 'left', to: 11, unlinked: true },
    { op: 'trim', id: 'c2a', edge: 'right', to: 11, unlinked: true },
  ]).project
}

const find = (p, id) => p.tracks.flatMap(t => t.clips).find(c => c.id === id)
const end = c => c.start + c.dur
// The source second a clip reads at time t. Sync is about this exact mapping, which the sound plays;
// a reversed picture then shows the frame that covers it.
const reads = (c, t) => (c.in ?? 0) + (c.reverse ? end(c) - t : t - c.start) * (c.speed ?? 1)
const close = (a, b, message) => assert.ok(Math.abs(a - b) < 2e-3, `${message}: ${a} vs ${b}`)

/** The picture and its sound read the same second of the recording wherever both play. */
function inSync(p, picture, sound) {
  const v = find(p, picture), a = find(p, sound)
  const from = Math.max(v.start, a.start), to = Math.min(end(v), end(a))
  assert.ok(to - from > 0.1, `${picture} and ${sound} still overlap`)
  for (let i = 0; i <= 20; i++) {
    const t = from + ((to - from) * i) / 20 - (i === 20 ? 1e-3 : 0)
    close(reads(v, t), reads(a, t), `${picture}/${sound} at ${t.toFixed(3)} s`)
  }
}

/** No two clips on one track cover the same time. */
function noOverlaps(p) {
  for (const track of p.tracks) {
    const clips = [...track.clips].sort((x, y) => x.start - y.start)
    for (let i = 1; i < clips.length; i++) assert.ok(end(clips[i - 1]) <= clips[i].start + 1e-4, `${clips[i - 1].id} overlaps ${clips[i].id} on ${track.id}`)
  }
}

/** Every source read stays inside its recording. */
function insideMedia(p) {
  for (const c of p.tracks.flatMap(t => t.clips)) {
    assert.ok((c.in ?? 0) >= -1e-4, `${c.id} reads before its media: in ${c.in}`)
    assert.ok((c.in ?? 0) + c.dur * (c.speed ?? 1) <= 30 + 1e-3, `${c.id} reads past its media`)
  }
}

const layout = p => p.tracks.flatMap(t => t.clips.map(c => [c.id, c.start, c.dur, c.in ?? 0, c.speed ?? 1, Boolean(c.reverse)]))
function sameLayout(a, b) {
  const x = layout(a), y = layout(b)
  assert.equal(x.length, y.length)
  x.forEach((row, i) => {
    assert.equal(row[0], y[i][0])
    for (let k = 1; k < 5; k++) close(row[k], y[i][k], `${row[0]} field ${k}`)
    assert.equal(row[5], y[i][5], `${row[0]} reverse`)
  })
}

test('speeding up a J cut keeps its picture and sound in sync', () => {
  const p = sequence()
  inSync(p, 'c2', 'c2a')
  const fast = applyOps(p, [{ op: 'speed', id: 'c2', speed: 2 }]).project
  inSync(fast, 'c2', 'c2a')
  noOverlaps(fast)
  insideMedia(fast)
  // The shot keeps its place, and its neighbours stay where they were.
  assert.equal(find(fast, 'c2').start, 5)
  assert.equal(find(fast, 'c3').start, 10)
  assert.equal(find(fast, 'c3a').start, 10)
})

test('slowing down a J cut keeps it in sync and moves later shots the same amount on every track', () => {
  const p = sequence()
  const slow = applyOps(p, [{ op: 'speed', id: 'c2', speed: 0.5 }]).project
  inSync(slow, 'c2', 'c2a')
  noOverlaps(slow)
  insideMedia(slow)
  // c3's picture and sound started together, and still do.
  assert.equal(find(slow, 'c3').start, find(slow, 'c3a').start)
  inSync(slow, 'c3', 'c3a')
  // The J cut's picture still follows c1 without a gap.
  assert.equal(find(slow, 'c2').start, 5)
})

test('reversing a J cut keeps its picture and sound in sync without moving any clip', () => {
  const p = sequence()
  const reversed = applyOps(p, [{ op: 'speed', id: 'c2', speed: 1, reverse: true }]).project
  inSync(reversed, 'c2', 'c2a')
  noOverlaps(reversed)
  insideMedia(reversed)
  for (const id of ['c1', 'c1a', 'c2', 'c2a', 'c3', 'c3a']) {
    assert.equal(find(reversed, id).start, find(p, id).start, `${id} start`)
    assert.equal(find(reversed, id).dur, find(p, id).dur, `${id} dur`)
  }
})

test('reversing an L cut keeps its picture and sound in sync', () => {
  const p = lSequence()
  inSync(p, 'c2', 'c2a')
  const reversed = applyOps(p, [{ op: 'speed', id: 'c2', speed: 1, reverse: true }]).project
  inSync(reversed, 'c2', 'c2a')
  noOverlaps(reversed)
  insideMedia(reversed)
})

test('speeding up an L cut keeps its picture and sound in sync', () => {
  const p = lSequence()
  const fast = applyOps(p, [{ op: 'speed', id: 'c2', speed: 2 }]).project
  inSync(fast, 'c2', 'c2a')
  noOverlaps(fast)
  insideMedia(fast)
})

test('Reverse twice, or 2x with ripple then 1x, puts a J cut back as it was', () => {
  const p = sequence()
  sameLayout(applyOps(p, [{ op: 'speed', id: 'c2', speed: 1, reverse: true }, { op: 'speed', id: 'c2', speed: 1, reverse: false }]).project, p)
  sameLayout(applyOps(p, [{ op: 'speed', id: 'c2', speed: 2, ripple: true }, { op: 'speed', id: 'c2', speed: 1 }]).project, p)
})

test('changing the speed from the sound gives the same result as from the picture', () => {
  const p = sequence()
  for (const op of [{ speed: 2 }, { speed: 0.5 }, { speed: 1, reverse: true }, { speed: 1.5, reverse: true }]) {
    sameLayout(applyOps(p, [{ op: 'speed', id: 'c2a', ...op }]).project, applyOps(p, [{ op: 'speed', id: 'c2', ...op }]).project)
  }
})

test('a reversed J cut slowed down with ripple off stops at the next shot and stays in sync', () => {
  const p = applyOps(sequence(), [{ op: 'speed', id: 'c2', speed: 1, reverse: true }]).project
  const slow = applyOps(p, [{ op: 'speed', id: 'c2', speed: 0.5, ripple: false }]).project
  inSync(slow, 'c2', 'c2a')
  noOverlaps(slow)
  insideMedia(slow)
  assert.equal(find(slow, 'c3').start, 10)
})

test('a J cut whose sound would read before the start of its media shortens the lead and stays in sync', () => {
  // c2 starts 1 s into b.mp4, so its 1 s sound lead starts at 0. At 2x the lead would need 2 s.
  const p = sequence({ c2In: 1 })
  assert.equal(find(p, 'c2a').in, 0)
  const fast = applyOps(p, [{ op: 'speed', id: 'c2', speed: 2 }]).project
  inSync(fast, 'c2', 'c2a')
  noOverlaps(fast)
  insideMedia(fast)
})

test('a linked pair with matching edges changes speed as before', () => {
  const p = sequence()
  const fast = applyOps(p, [{ op: 'speed', id: 'c3', speed: 2 }]).project
  for (const id of ['c3', 'c3a']) {
    assert.equal(find(fast, id).start, 10)
    assert.equal(find(fast, id).dur, 2.5)
    assert.equal(find(fast, id).in, 10)
  }
  const reversed = applyOps(p, [{ op: 'speed', id: 'c3', speed: 1, reverse: true }]).project
  for (const id of ['c3', 'c3a']) assert.deepEqual([find(reversed, id).start, find(reversed, id).dur, find(reversed, id).in, find(reversed, id).reverse], [10, 5, 10, true])
})
