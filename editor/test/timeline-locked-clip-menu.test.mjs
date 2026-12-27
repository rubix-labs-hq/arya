// The clip menu on a locked clip offers only what can work, and Detach audio puts the clip's
// own audio under it with the same timing and direction instead of at the end of the track.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { h } from 'preact'
import htm from 'htm'
import * as core from '../core/project.js'
import { detachedAudioSettings } from '../core/audio-cleanup.js'

const source = fs.readFileSync(new URL('../web/ui/timeline.js', import.meta.url), 'utf8')
const body = source.replace(/^import .*$/gm, '').replace(/^export function /gm, 'function ').replace(/^export \{.*\}\s*$/gm, '')
const factory = new Function('deps', 'matchMedia', `const {h,htm,useEffect,useLayoutEffect,useRef,useState,applyOps,canJoin,clipEnd,duration,hasAudio,snapToFrame,timecode,MARKER_COLORS,addRef,api,edit,onTime,set,store,subscribe,time,toast,useStore,useTime,viewProject,openMenu,player,registry,devicePixelRatio,ResizeObserver,requestAnimationFrame,mediaDisplayName,detachedAudioSettings}=deps;${body};return {clipMenu,detachAudio}`)

function menu(p, selection) {
  const edits = [], notices = []
  const store = { project: p, selection, linked: true, root: 'r', version: 1, caps: { host: 'browser-local' } }
  const deps = {
    ...core, h, htm, store, set: patch => Object.assign(store, patch), time: { t: 3 }, edit: ops => edits.push(structuredClone(ops)),
    toast: text => notices.push(text), addRef() {}, registry: { clipMenus: [] }, mediaDisplayName: s => s, detachedAudioSettings,
  }
  return { ...factory(deps, () => ({ matches: false })), edits, notices, store }
}

function fixture() {
  const p = core.newProject('Menu')
  p.assets['m.mp4'] = { hasVideo: true, hasAudio: true, duration: 30, fps: 30 }
  p.tracks = [
    { id: 'V1', kind: 'video', clips: [{ id: 'c1', kind: 'video', src: 'm.mp4', start: 2, dur: 4, in: 3, speed: 1, reverse: true }] },
    { id: 'A1', kind: 'audio', clips: [{ id: 'x', kind: 'audio', src: 'm.mp4', start: 10, dur: 2, in: 0 }] },
  ]
  return p
}

test('the clip menu on a locked clip says it is locked and offers no edits', () => {
  const p = fixture()
  p.tracks[0].locked = true
  const m = menu(p, ['c1'])
  const items = m.clipMenu(p, { clip: p.tracks[0].clips[0] }, 3)
  assert.match(items[0].label, /V1 is locked/)
  assert.equal(items[0].disabled, true)
  assert.deepEqual(items.filter(it => it.label).map(it => it.label).slice(1), ['Copy'])
})

test('Detach audio places matching reversed audio under the clip and mutes the picture', () => {
  const p = fixture()
  const m = menu(p, ['c1'])
  const item = m.clipMenu(p, { clip: p.tracks[0].clips[0] }, 3).find(it => it.label === 'Detach audio')
  item.run()
  const after = core.applyOps(p, m.edits[0]).project
  const audio = after.tracks[1].clips.find(c => c.id !== 'x')
  assert.deepEqual({ kind: audio.kind, start: audio.start, dur: audio.dur, in: audio.in, reverse: audio.reverse }, { kind: 'audio', start: 2, dur: 4, in: 3, reverse: true })
  assert.equal(after.tracks[0].clips.length, 1, 'no extra video clip')
  assert.equal(after.tracks[0].clips[0].audioDetached, true)
  assert.equal(m.clipMenu(after, { clip: after.tracks[0].clips[0] }, 3).some(it => it.label === 'Detach audio'), false)
})

test('Detach audio never cuts other audio: it uses a free track or adds one', () => {
  const p = fixture()
  p.tracks[1].clips.push({ id: 'music', kind: 'audio', src: 'm.mp4', start: 0, dur: 8, in: 0 })
  const m = menu(p, ['c1'])
  m.clipMenu(p, { clip: p.tracks[0].clips[0] }, 3).find(it => it.label === 'Detach audio').run()
  const after = core.applyOps(p, m.edits[0]).project
  assert.deepEqual(after.tracks.find(t => t.id === 'A1').clips, p.tracks[1].clips, 'the music on A1 is untouched')
  const added = after.tracks.find(t => t.id === 'A2')
  assert.equal(added.clips.length, 1)
  assert.equal(added.clips[0].start, 2)
})

test('Detach audio keeps the level, pan, fades and volume keyframes', () => {
  const p = fixture()
  Object.assign(p.tracks[0].clips[0], { volume: -12, pan: -0.5, fadeIn: 0.5, fadeOut: 1, anim: { volume: [[0, -12], [2, -6]], opacity: [[0, 1]] } })
  const m = menu(p, ['c1'])
  m.clipMenu(p, { clip: p.tracks[0].clips[0] }, 3).find(it => it.label === 'Detach audio').run()
  const audio = core.applyOps(p, m.edits[0]).project.tracks[1].clips.find(c => c.start === 2)
  assert.deepEqual({ volume: audio.volume, pan: audio.pan, fadeIn: audio.fadeIn, fadeOut: audio.fadeOut, anim: audio.anim },
    { volume: -12, pan: -0.5, fadeIn: 0.5, fadeOut: 1, anim: { volume: [[0, -12], [2, -6]] } })
  assert.ok(Math.abs(core.gainAt(p, audio, 1.5) - core.gainAt(p, p.tracks[0].clips[0], 1.5)) < 1e-9)
})

test('Detach audio never lands on a muted track or one silenced by solo', () => {
  for (const setup of [p => { p.tracks[1].muted = true }, p => { p.tracks.push({ id: 'A9', kind: 'audio', solo: true, clips: [] }) }]) {
    const p = fixture()
    p.tracks[1].clips = []
    setup(p)
    const m = menu(p, ['c1'])
    m.clipMenu(p, { clip: p.tracks[0].clips[0] }, 3).find(it => it.label === 'Detach audio').run()
    const after = core.applyOps(p, m.edits[0]).project
    const home = after.tracks.find(t => t.clips.some(c => c.kind === 'audio' && c.start === 2))
    assert.equal(home.muted, undefined)
    assert.ok(!after.tracks.some(t => t.solo) || home.solo || home.id === 'A9', `audio on ${home.id} is audible`)
  }
})

test('Detach audio keeps a disabled clip silent and keeps its effect automation', () => {
  const p = fixture()
  Object.assign(p.tracks[0].clips[0], { enabled: false, fx: [{ id: 'f1', type: 'reverb', mix: 0.3 }], anim: { 'fx.f1.mix': [[0, 0.3], [2, 0.8]], opacity: [[0, 1]] } })
  const m = menu(p, ['c1'])
  m.clipMenu(p, { clip: p.tracks[0].clips[0] }, 3).find(it => it.label === 'Detach audio').run()
  const audio = core.applyOps(p, m.edits[0]).project.tracks[1].clips.find(c => c.start === 2)
  assert.equal(audio.enabled, false)
  assert.equal(audio.reverse, true)
  assert.deepEqual(audio.anim, { 'fx.f1.mix': [[0, 0.3], [2, 0.8]] })
})

test('Detach audio solos the track it adds when another track is soloed', () => {
  const p = fixture()
  p.tracks[1].solo = true
  p.tracks[1].clips.push({ id: 'music', kind: 'audio', src: 'm.mp4', start: 0, dur: 8, in: 0 })
  const m = menu(p, ['c1'])
  m.clipMenu(p, { clip: p.tracks[0].clips[0] }, 3).find(it => it.label === 'Detach audio').run()
  const after = core.applyOps(p, m.edits[0]).project
  const added = after.tracks.find(t => t.id === 'A2')
  assert.equal(added.solo, true)
  assert.equal(added.clips[0].start, 2)
})

for (const label of ['Delete (leave gap)', 'Ripple delete']) test(`${label} from the clip menu leaves nothing selected, as the Delete key does`, () => {
  const p = fixture()
  const m = menu(p, ['c1'])
  const item = m.clipMenu(p, { clip: p.tracks[0].clips[0] }, 3).find(it => it.label === label)
  item.run()
  assert.equal(m.edits.length, 1)
  assert.equal(core.applyOps(p, [m.edits[0]].flat()).project.tracks[0].clips.length, 0)
  assert.deepEqual(m.store.selection, [], 'the selection no longer names the deleted clip')
})

test('Join is offered for a reverse cut only while the cut is safe to remove', () => {
  const original = fixture()
  const p = core.applyOps(original, [{ op: 'blade', id: 'c1', at: 4 }]).project
  const m = menu(p, ['c1'])
  const [head, tail] = p.tracks[0].clips
  const join = () => m.clipMenu(p, { clip: head }, 3).find(it => it.label === 'Join with next clip')
  join().run()
  assert.deepEqual(core.applyOps(p, m.edits).project.tracks[0].clips, original.tracks[0].clips)
  tail.start += 1 / p.fps
  assert.equal(join(), undefined)
  tail.start = 4
  p.tracks[1].clips[0].parent = tail.id
  assert.equal(join(), undefined)
  delete p.tracks[1].clips[0].parent
  p.tracks[1].clips[0].matte = { source: tail.id, mode: 'alpha' }
  assert.equal(join(), undefined)
})
