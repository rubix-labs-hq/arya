import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { applyOps, newProject } from '../core/project.js'
import { createTranscriptRoutes } from '../routes/transcript.mjs'
import { hasFFmpeg, runningServer } from './fixtures/running-server.mjs'

// A two-second picture whose one-second tone starts half a second in.
const delayed = (root, initial) => {
  fs.mkdirSync(path.join(root, 'media'))
  execFileSync('ffmpeg', ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=64x64:d=2:r=30', '-itsoffset', '0.5', '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1:sample_rate=48000', '-map', '0:v', '-map', '1:a', '-c:v', 'mpeg4', '-c:a', 'pcm_s16le', path.join(root, 'media', 'delayed.mov')])
  initial.assets['media/delayed.mov'] = { duration: 2, hasAudio: true, hasVideo: true, assetKind: 'video' }
  return initial
}

test('sound that starts after the picture keeps its time in audio ranges and the waveform', { skip: !hasFFmpeg && 'ffmpeg is not installed' }, async t => {
  const server = await runningServer(t, [], { tools: true, setup: delayed })
  const { peaks, perSec } = (await server.api('GET', '/api/peaks?src=media/delayed.mov')).body
  assert.equal(perSec, 100)
  assert.equal(Math.max(...peaks.slice(0, 49)), 0)
  assert.ok(peaks[55] > 5, `level ${peaks[55]} at 0.55 seconds`)

  // The first loud sample of [from, from + 1) is where the tone starts, less the start of the range.
  const cache = path.join(server.root, '.reel', 'cache', 'audio')
  for (const [from, expected] of [[0, 0.5], [0.25, 0.25], [0.75, 0]]) {
    const before = new Set(fs.existsSync(cache) ? fs.readdirSync(cache) : [])
    await server.api('GET', `/api/audio?src=media/delayed.mov&in=${from}&dur=1`).catch(() => {})
    const [name] = fs.readdirSync(cache).filter(file => !before.has(file) && file.endsWith('.wav'))
    const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', path.join(cache, name), '-ac', '1', '-f', 's16le', 'pipe:1'])
    const samples = new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length))
    const first = samples.findIndex(value => Math.abs(value) > 500) / 48000
    assert.ok(Math.abs(first - expected) < 0.01, `from ${from}: sound starts at ${first}, not ${expected}`)
  }
})

test('the recognizer hears speech at its time in the file when sound starts after the picture', { skip: !hasFFmpeg && 'ffmpeg is not installed' }, async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arya-late-speech-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const { assets } = delayed(root, { assets: {} }), model = path.join(root, 'ggml-base.en.bin'); fs.writeFileSync(model, 'fixture-model')
  const project = applyOps(newProject('Late'), [{ op: 'import', assets }]).project
  let first
  const routes = createTranscriptRoutes({ root, resolveMedia: src => path.join(root, src), getProject: () => project, getVersion: () => 1, findWhisper: async () => 'fixture-whisper', modelPaths: [model],
    newJob: (kind, spec) => ({ id: 'j1', kind, spec, state: 'queued', progress: 0 }), publish: () => {},
    process: async (command, args) => {
      if (command === 'ffmpeg') return void execFileSync(command, args)
      const pcm = execFileSync('ffmpeg', ['-v', 'error', '-i', args[args.indexOf('-f') + 1], '-f', 's16le', 'pipe:1'])
      const samples = new Int16Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.length))
      first = samples.findIndex(value => Math.abs(value) > 500) / 16000
      fs.writeFileSync(args[args.indexOf('-of') + 1] + '.json', JSON.stringify({ transcription: [{ offsets: { from: 500, to: 1400 }, text: ' tone' }] }))
    } })
  await routes.transcribe({ src: 'media/delayed.mov' })
  assert.ok(Math.abs(first - 0.5) < 0.01, `sound reaches the recognizer at ${first}, not 0.5`)
})
