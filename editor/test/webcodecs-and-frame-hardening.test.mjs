import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import test from 'node:test'

const asModule = code => `data:text/javascript;base64,${Buffer.from(code).toString('base64')}`

async function exportFixture({ canAAC = true, loseContextAt = -1, hasAudio = true, preset = 'h264-high', width = 1920, height = 1080, fps = 60, frames = 4 } = {}) {
  const state = {
    qualities: [],
    videoTrackAdded: false,
    audioTrackAdded: false,
    writes: [],
    removedVideos: 0,
    buffersCleared: 0,
    renderedFrames: 0,
    finalized: 0,
    contextLost: false,
  }
  globalThis.__wcHardening = state
  const videoEl = { pause() {}, removeAttribute() {}, load() {}, remove() { state.removedVideos++ } }
  const buffers = new Map([['clip|all', {}]])
  buffers.clear = () => { state.buffersCleared++; Map.prototype.clear.call(buffers) }
  const comp = {
    get contextLost() { return state.contextLost },
    gl: { isContextLost: () => state.contextLost, getExtension: () => ({ loseContext() {} }) },
    resize() {},
    clearLuts() {},
  }
  const media = { videos: new Map([['c1', { el: videoEl }]]), closeDecoders() {} }
  const audio = {
    buffers,
    ctx: { close: async () => {} },
    stop() {},
    renderBuffer: async () => [new Float32Array([0.5, -0.5, 0.25, -0.25]), new Float32Array([0.5, -0.5, 0.25, -0.25])],
  }
  globalThis.__wcObjects = { comp, media, audio, hasAudio, canAAC, loseContextAt }
  globalThis.document = { createElement: () => ({}) }
  globalThis.AudioBuffer ??= class { constructor(o) { Object.assign(this, o) } copyToChannel() {} }

  const helper = asModule(`
    const st = () => globalThis.__wcHardening
    const obj = () => globalThis.__wcObjects
    export class Compositor { constructor() { return obj().comp } }
    export class Media { constructor() { return obj().media } }
    export class AudioEngine {
      constructor() { return obj().audio }
      static hasAudioInRange() { return obj().hasAudio }
    }
    export class Player {
      async renderExact() {
        st().renderedFrames++
        if (st().renderedFrames === obj().loseContextAt) st().contextLost = true
      }
    }
    export class Quality { constructor(v) { Object.assign(this, v); st().qualities.push(v) } }
    export class StreamTarget { constructor() {} }
    export class Mp4OutputFormat {}
    export class CanvasSource { constructor(_c, opts) { this.opts = opts } async add() {} }
    export class AudioBufferSource { async add() {} }
    export class Output {
      constructor() { this.state = 'pending' }
      addVideoTrack() { st().videoTrackAdded = true }
      addAudioTrack() { st().audioTrackAdded = true }
      async start() { this.state = 'started' }
      async finalize() { st().finalized++; this.state = 'finalized' }
      async cancel() { this.state = 'canceled' }
    }
    export const canEncodeAudio = async () => obj().canAAC
    export const canEncodeVideo = async () => true
    export const host = { save: async (data, target) => { st().writes.push({ data: new Uint8Array(data), position: target.position }); return {} } }
    export async function api(url) {
      if (url === '/api/export/progress') return { state: 'running', cancelled: false }
      if (url === '/api/export/finish') return { ok: true }
      throw new Error('Unexpected API: ' + url)
    }
    export class NativeExportDrain {
      trackMedia() {}
      wait(p) { return p }
      async finish(_api, _id, close, err) { await close(); if (err) return { failed: true }; return { ok: true } }
    }
    export const waitNativeAdmission = async () => {}
    export const buildDecoderPlans = async () => new Map()
    export const neededVideos = () => []
    export const frameCenter = t => t
    export const loadLuts = async () => ({ validate: async () => {} })
  `)
  const source = (await fs.readFile(new URL('../web/engine/export-webcodecs.js', import.meta.url), 'utf8'))
    .replace(/^import .* from .*$/gm, line => line.replace(/from .*$/, `from ${JSON.stringify(helper)}`))
  const { runNativeExport } = await import(asModule(source))
  const project = { name: 'Test', width, height, fps, tracks: [], assets: {} }
  const job = { id: 'j1', acceptedProject: project, sourceCohort: [], sourceCohortID: 's1', spec: { preset, width, height, fps, frames, range: { in: 0, out: frames / fps } } }
  return { state, run: () => runNativeExport(project, job) }
}

test('WebCodecs clamps video bitrates to realistic hardware ceilings (16M 1080p, 40M 4K)', async () => {
  const hd = await exportFixture({ width: 1920, height: 1080, fps: 60 })
  await hd.run()
  assert.equal(hd.state.qualities[0].bitrate, 16_000_000)
  assert.equal(hd.state.removedVideos, 1, 'renderer.close removes video elements from DOM')
  assert.ok(hd.state.buffersCleared >= 1, 'audio buffers cleared after renderBuffer')

  const uhd = await exportFixture({ width: 3840, height: 2160, fps: 60 })
  await uhd.run()
  assert.equal(uhd.state.qualities[0].bitrate, 40_000_000)
})

test('WebCodecs fails clearly on WebGL context loss instead of encoding black frames', async () => {
  const f = await exportFixture({ loseContextAt: 2 })
  await assert.rejects(f.run(), /GPU context was lost during export/)
  assert.equal(f.state.finalized, 0)
})

test('WebCodecs omits audio track on silent timelines when AAC encoder is unavailable, and rejects non-silent ones', async () => {
  const silent = await exportFixture({ canAAC: false, hasAudio: false })
  await silent.run()
  assert.equal(silent.state.videoTrackAdded, true)
  assert.equal(silent.state.audioTrackAdded, false)
  assert.equal(silent.state.finalized, 1)

  const audible = await exportFixture({ canAAC: false, hasAudio: true })
  await assert.rejects(audible.run(), /AAC encoding is unavailable/)
})

test('WebCodecs wavOnly streams header and PCM chunks directly without Blob arrayBuffer copies', async () => {
  const wav = await exportFixture({ preset: 'audio-wav' })
  await wav.run()
  assert.equal(wav.state.writes.length, 2)
  assert.equal(wav.state.writes[0].position, 0)
  assert.equal(wav.state.writes[0].data.byteLength, 44)
  assert.equal(new TextDecoder().decode(wav.state.writes[0].data.subarray(0, 4)), 'RIFF')
  assert.equal(wav.state.writes[1].position, 44)
  assert.equal(wav.state.writes[1].data.byteLength, 4 * 2 * 2)
  assert.ok(wav.state.buffersCleared >= 1)
})

test('audio.js automate schedules final endpoint at item.to with non-negative time to avoid fade-out click', async () => {
  const source = await fs.readFile(new URL('../web/engine/audio.js', import.meta.url), 'utf8')
  const automateSrc = source.slice(source.indexOf('function automate('), source.indexOf('\nexport class AudioEngine'))
  const itemLocal = (item, T) => (T - item.A) / item.B - item.clip.start
  const gainAt = (_view, c, local) => {
    const fadeOut = c.fadeOut ?? 0
    if (fadeOut > 0 && local >= c.dur - fadeOut) return Math.max(0, (c.dur - local) / fadeOut)
    return 1
  }
  const valueAt = () => 0
  const automate = new Function('STEP', 'itemLocal', 'gainAt', 'valueAt', `${automateSrc}; return automate`)(1 / 50, itemLocal, gainAt, valueAt)
  const calls = []
  const param = () => ({
    setValueAtTime: (v, t) => calls.push(['set', v, t]),
    linearRampToValueAtTime: (v, t) => calls.push(['ramp', v, t]),
  })
  const vol = param()
  const built = { volume: { gain: vol }, pan: { pan: param() }, fx: {} }
  const clip = { start: 0, dur: 1.015, fadeOut: 0.2 }
  automate({ when: 0, t0: 0, rate: 1 }, { clip, view: {}, A: 0, B: 1, from: 0, to: 1.015 }, built, 0.05)
  const ramps = calls.filter(c => c[0] === 'ramp')
  assert.ok(ramps.every(([, , t]) => t >= 0), 'all scheduled ramp times clamped >= 0')
  const lastVolRamp = ramps.filter(([, v]) => v === 0 || v > 0).at(-2) ?? ramps.at(-1)
  // Find the volume ramps specifically (every odd call before pan is volume, so verify directly on vol).
  const volCalls = []
  const vol2 = { setValueAtTime: (v, t) => volCalls.push(['set', v, t]), linearRampToValueAtTime: (v, t) => volCalls.push(['ramp', v, t]) }
  automate({ when: 1, t0: 0, rate: 1 }, { clip, view: {}, A: 0, B: 1, from: 0, to: 1.015 }, { volume: { gain: vol2 }, pan: { pan: param() }, fx: {} }, 0)
  const last = volCalls.at(-1)
  assert.equal(last[0], 'ramp')
  assert.equal(last[1], 0, 'final fade-out endpoint lands at exact zero gain')
  assert.ok(Math.abs(last[2] - 2.015) < 1e-9, `final ramp lands at item.to (${last[2]})`)
})

test('frame.js parallel node skips weight <= 0 inputs and never produces NaN', async () => {
  const source = await fs.readFile(new URL('../web/engine/frame.js', import.meta.url), 'utf8')
  const parallelCase = source.slice(source.indexOf("      case 'parallel': {"), source.indexOf("      case 'layerMixer': {"))
  const runParallel = new Function('comp', 'depth', 'sw', 'sh', 'target', 'ins', 'n', `switch ('parallel') {\n${parallelCase}\n}`)
  const blends = []
  const comp = {
    pooled: () => ({ id: 'tmp' }),
    blendOnto: (_target, _tmp, inp, mode, mix) => blends.push({ inp, mode, mix }),
    copyInto() {},
  }
  runParallel(comp, 0, 10, 10, { id: 'out' }, ['A', 'B'], { weights: [0, 1] })
  assert.deepEqual(blends, [{ inp: 'B', mode: 'normal', mix: 1 }])

  blends.length = 0
  runParallel(comp, 0, 10, 10, { id: 'out' }, ['A', 'B'], { weights: [0, 0] })
  assert.deepEqual(blends, [])

  blends.length = 0
  runParallel(comp, 0, 10, 10, { id: 'out' }, ['A', 'B', 'C'], { weights: [0, 2, 3] })
  assert.deepEqual(blends, [{ inp: 'B', mode: 'normal', mix: 1 }, { inp: 'C', mode: 'normal', mix: 0.6 }])
  assert.ok(blends.every(b => Number.isFinite(b.mix)))
})
