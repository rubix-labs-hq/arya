// A reversed multicam clip reads its angles backwards in every renderer. The browser viewer and its
// WebCodecs export (engine/frame.js) used to read them forwards, while the Metal and native export
// plan (core/render-plan.js) and the audio mixer read them backwards, so the picture ran the wrong
// way against its own sound and angle cuts showed the wrong camera.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { applyOps, multicamTime, newProject } from '../core/project.js'
import { framePlan } from '../core/render-plan.js'

const root = fileURLToPath(new URL('..', import.meta.url))
const url = name => pathToFileURL(path.join(root, name)).href
const data = text => `data:text/javascript;base64,${Buffer.from(text).toString('base64')}`
const load = (file, replacements) => {
  let text = fs.readFileSync(path.join(root, file), 'utf8')
  for (const [name, replacement] of Object.entries(replacements)) text = text.replace(`from '${name}'`, `from ${JSON.stringify(replacement)}`)
  return data(text)
}
const compURL = load('web/engine/compositor.js', { '/core/project.js': url('core/project.js'), './grade.js': url('core/render-grade.js'), './render-resolution.js': url('web/engine/render-resolution.js') })
const shapesURL = load('web/engine/shapes.js', { '/core/project.js': url('core/project.js'), './render-resolution.js': url('web/engine/render-resolution.js') })
const { drawFrame, neededVideos } = await import(load('web/engine/frame.js', { '/core/project.js': url('core/project.js'), '/core/caption-render.js': url('core/caption-render.js'), './compositor.js': compURL, './render-resolution.js': url('web/engine/render-resolution.js'), './media.js': data('export const mediaUrl=(p,s)=>s;'), './shapes.js': shapesURL }))

function project({ reverse = true, speed } = {}) {
  const p = newProject('multicam')
  for (const src of ['a.mp4', 'b.mp4']) p.assets[src] = { duration: 20, hasVideo: true, hasAudio: true, fps: 30, width: 1920, height: 1080 }
  p.tracks.find(t => t.kind === 'video').clips.push({ id: 'mc', kind: 'multicam', start: 0, dur: 4, in: 0, audioAngle: 0, angles: [{ src: 'a.mp4', offset: 0 }, { src: 'b.mp4', offset: 0.5 }], cuts: [{ t: 0, angle: 0 }, { t: 1, angle: 1 }] })
  return applyOps(p, [{ op: 'speed', id: 'mc', speed: speed ?? 1, ...(reverse ? { reverse: true } : {}) }]).project
}

// The angle drawFrame asks the media cache for, read from the key it requests.
function drawnAngle(p, t) {
  const keys = []
  const comp = { size: [p.width, p.height], renderMaxEdge: () => 8192, beginFrame() {}, pooled: (key, w, h) => ({ tex: key, w, h }), sourceTexture: key => ({ tex: key }), clear() {}, drawLayer() {}, blendOnto() {}, present() {}, copyInto() {}, postEffects: target => target }
  const media = { useDecoders: false, frames: new Map(), video: key => { keys.push(key); return { ready: false } }, image: () => null }
  drawFrame(comp, media, p, t)
  return keys.find(key => key.startsWith('mc#a'))
}

test('the browser engine reads a reversed multicam clip backwards, like the native plan and the sound', () => {
  const p = project()
  for (const t of [0.5, 1.5, 2.9, 3.5]) {
    const browser = neededVideos(p, t).find(item => item.clip.id === 'mc')
    const native = framePlan(p, t).layers.find(layer => layer.clip?.id === 'mc').clip
    assert.equal(browser.url, native.src, `angle at ${t}s`)
    assert.ok(Math.abs(browser.srcTime - native.srcTime) < 1e-9, `source time at ${t}s: ${browser.srcTime} vs ${native.srcTime}`)
    assert.equal(drawnAngle(p, t), `mc#a${native.src === 'a.mp4' ? 0 : 1}`, `drawn angle at ${t}s`)
  }
  // Played backwards, the clip opens on the late angle and its picture runs toward the start.
  assert.equal(neededVideos(p, 0.5).find(item => item.clip.id === 'mc').url, 'b.mp4')
  // It shows the frame one timeline frame before the mirrored time, so it stays inside its trim.
  assert.ok(Math.abs(neededVideos(p, 0.5).find(item => item.clip.id === 'mc').srcTime - (4 - 1 / 30)) < 1e-9)
  assert.equal(neededVideos(p, 3.5).find(item => item.clip.id === 'mc').url, 'a.mp4')
})

test('forward and speed-changed multicam clips keep their timing', () => {
  for (const options of [{ reverse: false }, { reverse: false, speed: 2 }, { reverse: true, speed: 0.5 }]) {
    const p = project(options), clip = p.tracks.flatMap(t => t.clips).find(c => c.id === 'mc')
    for (const t of [0.25, 1.25, clip.dur - 0.25]) {
      const browser = neededVideos(p, t).find(item => item.clip.id === 'mc')
      const native = framePlan(p, t).layers.find(layer => layer.clip?.id === 'mc').clip
      assert.equal(browser.url, native.src, `${JSON.stringify(options)} angle at ${t}s`)
      assert.ok(Math.abs(browser.srcTime - native.srcTime) < 1e-9, `${JSON.stringify(options)} source time at ${t}s`)
    }
  }
  const forward = project({ reverse: false }).tracks.flatMap(t => t.clips).find(c => c.id === 'mc')
  assert.equal(multicamTime(forward, 1.5), 1.5)
  assert.equal(multicamTime({ ...forward, reverse: true }, 1.5), 2.5)
})

test('a cut on a reversed multicam clip is refused instead of switching angles before the playhead', () => {
  const p = project()
  assert.throws(() => applyOps(p, [{ op: 'multicam_cut', id: 'mc', at: 2, angle: 0 }]), /plays in reverse/)
  const forward = applyOps(project({ reverse: false }), [{ op: 'multicam_cut', id: 'mc', at: 2, angle: 0 }]).project
  assert.deepEqual(forward.tracks.flatMap(t => t.clips).find(c => c.id === 'mc').cuts, [{ t: 0, angle: 0 }, { t: 1, angle: 1 }, { t: 2, angle: 0 }])
})
