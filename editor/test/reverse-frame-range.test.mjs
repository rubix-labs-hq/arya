// A reversed clip plays the frames of its trim range backwards: the frames a forward clip shows,
// in the opposite order. It used to read its source from the out point, which is the first frame
// after the trim, so its first frame came from outside the range and its last frame (the in point)
// never showed. The browser viewer and export (engine/frame.js) and the native renderer and server
// export (core/render-plan.js) all take the frame from the same source time.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { newProject } from '../core/project.js'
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
const { neededVideos } = await import(load('web/engine/frame.js', { '/core/project.js': url('core/project.js'), '/core/caption-render.js': url('core/caption-render.js'), './compositor.js': compURL, './render-resolution.js': url('web/engine/render-resolution.js'), './media.js': data('export const mediaUrl=(p,s)=>s;'), './shapes.js': shapesURL }))

// The source frame a renderer decodes for a source time (media.js frameCenter, NativeClipRenderer).
const frameIndex = (seconds, fps) => Math.floor(seconds * fps + 1e-3)

function project({ fps = 30, sourceFps = 30, speed = 1, reverse = false, kind = 'video', start = 2, inPoint = 3, dur = 1 } = {}) {
  const p = newProject('reverse frames')
  p.fps = fps
  for (const src of ['a.mp4', 'b.mp4']) p.assets[src] = { duration: 20, fps: sourceFps, width: 1920, height: 1080, hasVideo: true, hasAudio: true }
  const clip = kind === 'multicam'
    ? { id: 'v', kind: 'multicam', start, dur, in: inPoint, speed, audioAngle: 0, angles: [{ src: 'a.mp4', offset: 0 }, { src: 'b.mp4', offset: 0 }], cuts: [{ t: 0, angle: 0 }] }
    : { id: 'v', kind: 'video', src: 'a.mp4', start, dur, in: inPoint, speed }
  if (reverse) clip.reverse = true
  p.tracks.find(t => t.kind === 'video').clips.push(clip)
  return p
}

// The source frames each timeline frame of the clip shows, from the shared plan and the browser engine.
function frames(options) {
  const p = project(options), c = p.tracks.flatMap(t => t.clips)[0], n = Math.round(c.dur * p.fps), out = []
  for (let k = 0; k < n; k++) {
    const t = c.start + k / p.fps
    const plan = framePlan(p, t).layers.find(layer => layer.clip?.id === 'v').clip
    const browser = neededVideos(p, t).find(item => item.clip.id === 'v')
    const sourceFps = p.assets['a.mp4'].fps
    assert.equal(frameIndex(browser.srcTime, sourceFps), frameIndex(plan.srcTime, sourceFps), `browser and plan agree at frame ${k}`)
    out.push(frameIndex(plan.srcTime, sourceFps))
  }
  return out
}

const cases = [
  { name: 'same frame rate' },
  { name: 'double speed', speed: 2 },
  { name: 'half speed', speed: 0.5 },
  { name: '24 fps source on a 30 fps timeline', sourceFps: 24 },
  { name: '60 fps source on a 25 fps timeline at 1.5x', fps: 25, sourceFps: 60, speed: 1.5 },
  { name: 'multicam', kind: 'multicam' },
  { name: 'multicam at double speed', kind: 'multicam', speed: 2 },
]

for (const spec of cases) {
  test(`a reversed clip shows its forward frames backwards and stays inside its trim: ${spec.name}`, () => {
    const forward = frames(spec), reversed = frames({ ...spec, reverse: true })
    const sourceFps = spec.sourceFps ?? 30, speed = spec.speed ?? 1
    const first = frameIndex(3, sourceFps), after = frameIndex(3 + 1 * speed, sourceFps)
    for (const index of reversed) assert.ok(index >= first && index < after, `frame ${index} is outside the trim [${first}, ${after})`)
    assert.deepEqual(reversed, [...forward].reverse())
  })
}

test('a reversed clip opens on the last frame of its trim, not the first frame after it', () => {
  const p = project({ reverse: true })
  const plan = framePlan(p, 2).layers.find(layer => layer.clip?.id === 'v').clip
  // The trim reads source 3 s to 4 s, frames 90 to 119.
  assert.equal(frameIndex(plan.srcTime, 30), 119)
})
