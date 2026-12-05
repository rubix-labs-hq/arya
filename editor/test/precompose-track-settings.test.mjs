// A precomposition must look and sound as the clips did before. The composition's tracks keep
// the settings of the tracks the clips came from: mute, hide, volume, pan, effects and caption
// burn-in. The track that receives the composition clip still applies its own settings to it, so
// its copy inside starts neutral and nothing is applied twice.
import assert from 'node:assert/strict'
import test from 'node:test'

import { audioPlan } from '../core/audio-plan.js'
import { framePlan } from '../core/render-plan.js'
import { applyOps, newProject } from '../core/project.js'

const edit = (p, ops) => applyOps(p, ops).project

function base() {
  const p = newProject('t')
  p.assets = {
    'a.mp4': { duration: 10, width: 1920, height: 1080, hasVideo: true, hasAudio: true },
    'music.wav': { duration: 10, hasVideo: false, hasAudio: true },
  }
  return p
}

// Every sounding clip with what reaches it on the way to the master: the product of bus gains,
// the bus pans and the bus effects, outermost first. Equal results mean the same mix.
function heard(plan) {
  const out = []
  const walk = (buses, gain, pans, fx) => {
    for (const bus of buses) {
      for (const item of bus.items) {
        const g = gain * bus.gain, pan = bus.pan ? [...pans, bus.pan] : pans, chain = [...fx, ...bus.chain.map(e => e.type)]
        if (item.kind === 'comp') walk(item.buses, g, pan, chain)
        else out.push({ id: item.id, gain: Math.round(g * 1e6) / 1e6, pans: pan, fx: chain })
      }
    }
  }
  walk(plan.buses, 1, [], [])
  return out.sort((a, b) => a.id.localeCompare(b.id))
}

test('precomposing a clip whose sound is on a muted track keeps that sound silent', () => {
  const p = edit(base(), [
    { op: 'add_clip', src: 'a.mp4', track: 'V1', audioTrack: 'A1', start: 0, dur: 4 },
    { op: 'update_track', id: 'A1', set: { muted: true } },
  ])
  assert.deepEqual(heard(audioPlan(p)), [])
  const q = edit(p, [{ op: 'precompose', ids: ['c1', 'c1a'] }])
  assert.deepEqual(heard(audioPlan(q)), [])
})

test('precomposing keeps the volume, pan and effects of the sound track', () => {
  const p = edit(base(), [
    { op: 'add_clip', src: 'a.mp4', track: 'V1', audioTrack: 'A1', start: 0, dur: 4 },
    { op: 'update_track', id: 'A1', set: { volume: -6, pan: -0.5, fx: [{ type: 'gain', enabled: true, params: { gain: -3 } }] } },
  ])
  const before = heard(audioPlan(p))
  assert.equal(before.length, 1)
  const q = edit(p, [{ op: 'precompose', ids: ['c1', 'c1a'] }])
  assert.deepEqual(heard(audioPlan(q)), before)
})

test('an audio-only precomposition applies its track settings once, not twice', () => {
  // With no video clip picked, the composition clip goes on the audio track it came from, and that
  // track's volume, pan and effects still apply to it there.
  const p = edit(base(), [
    { op: 'add_clip', src: 'music.wav', track: 'A3', start: 0, dur: 4 },
    { op: 'update_track', id: 'A3', set: { volume: -6, pan: 0.25, fx: [{ type: 'gain', enabled: true, params: { gain: -3 } }] } },
  ])
  const before = heard(audioPlan(p))
  const q = edit(p, [{ op: 'precompose', ids: ['c1'] }])
  assert.equal(q.tracks.find(t => t.id === 'A3').clips[0].kind, 'comp')
  assert.deepEqual(heard(audioPlan(q)), before)
})

test('precomposing a clip on a hidden video track keeps it hidden and the other clips shown', () => {
  // V2 is above V1, so before this fix the composition clip went on hidden V2 and hid both.
  const p = edit(base(), [
    { op: 'add_clip', src: 'a.mp4', track: 'V1', audio: false, start: 0, dur: 4 },
    { op: 'add_title', track: 'V2', start: 0, dur: 4, text: 'Draft' },
    { op: 'update_track', id: 'V2', set: { hidden: true } },
  ])
  const shown = plan => plan.layers.filter(l => l.clip).flatMap(l => [l.clip.kind, ...(l.clip.composition ? shown(l.clip.composition) : [])])
  assert.deepEqual(shown(framePlan(p, 1)), ['video'])
  const q = edit(p, [{ op: 'precompose', ids: ['c1', 'c2'] }])
  assert.deepEqual(shown(framePlan(q, 1)), ['comp', 'video'])
})

test('precomposed burned-in captions still burn in with their track style, as an independent copy', () => {
  const p = edit(base(), [
    { op: 'add_clip', src: 'a.mp4', track: 'V1', audio: false, start: 0, dur: 4 },
    { op: 'captions', items: [{ t: 0, end: 2, text: 'Hello there' }], burnIn: true, style: { size: 64, color: '#ffcc00' } },
  ])
  const caption = p.tracks.find(t => t.kind === 'caption').clips[0].id
  const captions = plan => [...plan.captions.map(c => [c.text, c.style.size, c.style.color]), ...plan.layers.flatMap(l => l.clip?.composition ? captions(l.clip.composition) : [])]
  assert.deepEqual(captions(framePlan(p, 1)), [['Hello there', 64, '#ffcc00']])
  const q = edit(p, [{ op: 'precompose', ids: ['c1', caption] }])
  assert.deepEqual(captions(framePlan(q, 1)), [['Hello there', 64, '#ffcc00']])
  // Restyling the outer caption track later must not restyle the composition's copy.
  const r = applyOps(q, [{ op: 'update_track', id: 'C1', set: { style: { size: 20 } } }]).project
  assert.deepEqual(captions(framePlan(r, 1)), [['Hello there', 64, '#ffcc00']])
})

test('an audio-only precomposition of two soloed tracks keeps both heard', () => {
  const p = edit(base(), [
    { op: 'add_clip', src: 'music.wav', track: 'A1', start: 0, dur: 4 },
    { op: 'add_clip', src: 'music.wav', track: 'A2', start: 0, dur: 4 },
    { op: 'update_track', id: 'A1', set: { solo: true } },
    { op: 'update_track', id: 'A2', set: { solo: true } },
  ])
  const before = heard(audioPlan(p))
  assert.deepEqual(before.map(x => x.id), ['c1', 'c2'])
  const q = edit(p, [{ op: 'precompose', ids: ['c1', 'c2'] }])
  assert.deepEqual(heard(audioPlan(q)), before)
})

test('a host track volume counts once for the clips of the other tracks', () => {
  const p = edit(base(), [
    { op: 'add_clip', src: 'a.mp4', track: 'V1', audioTrack: 'A1', start: 0, dur: 4 },
    { op: 'update_track', id: 'V1', set: { volume: -6 } },
    { op: 'update_track', id: 'A1', set: { volume: -6 } },
  ])
  const before = heard(audioPlan(p))
  const q = edit(p, [{ op: 'precompose', ids: ['c1', 'c1a'] }])
  assert.deepEqual(heard(audioPlan(q)), before)
})

test('an audio-only precomposition goes on the track that leaves the sound as it is', () => {
  const p = edit(base(), [
    { op: 'add_clip', src: 'music.wav', track: 'A1', start: 0, dur: 4 },
    { op: 'add_clip', src: 'music.wav', track: 'A2', start: 0, dur: 4 },
    { op: 'update_track', id: 'A1', set: { volume: -6, pan: -0.5, fx: [{ type: 'gain', enabled: true, params: { gain: -3 } }] } },
  ])
  const before = heard(audioPlan(p))
  const q = edit(p, [{ op: 'precompose', ids: ['c1', 'c2'] }])
  assert.equal(q.tracks.find(t => t.id === 'A2').clips[0].kind, 'comp')
  assert.deepEqual(heard(audioPlan(q)), before)
})

test('a muted video track still receives the composition, so the picture keeps its stacking order', () => {
  const p = edit(base(), [
    { op: 'add_title', track: 'V1', start: 0, dur: 4, text: 'one' },
    { op: 'add_title', track: 'V2', start: 0, dur: 4, text: 'two' },
    { op: 'add_title', track: 'V3', start: 0, dur: 4, text: 'three' },
    { op: 'update_track', id: 'V3', set: { muted: true } },
  ])
  const q = edit(p, [{ op: 'precompose', ids: ['c1', 'c3'] }])
  assert.equal(q.tracks.find(t => t.id === 'V3').clips[0].kind, 'comp')
})

test('volume beyond the mix range is compensated as the mix clamps it', () => {
  for (const [a1, a2] of [[60, 48], [-132, -120]]) {
    const p = edit(base(), [
      { op: 'add_clip', src: 'music.wav', track: 'A1', start: 0, dur: 4 },
      { op: 'add_clip', src: 'music.wav', track: 'A2', start: 0, dur: 4 },
      { op: 'update_track', id: 'A1', set: { volume: a1 } },
      { op: 'update_track', id: 'A2', set: { volume: a2 } },
    ])
    const before = heard(audioPlan(p))
    const q = edit(p, [{ op: 'precompose', ids: ['c1', 'c2'] }])
    assert.deepEqual(heard(audioPlan(q)), before)
  }
})
