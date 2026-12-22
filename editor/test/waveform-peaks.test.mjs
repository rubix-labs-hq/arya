// Waveform peaks are reduced while ffmpeg decodes. The whole decode used to be kept in memory, so a
// recording longer than about 35 minutes (16 kHz mono 16-bit is 32 KB a second) passed the 64 MB
// output limit and its clips never showed a waveform, however often the editor asked again.
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createPeakReducer } from '../core/wav-signal.mjs'
import { runProcessingProcess } from '../core/processing-process.mjs'
import { guardedOutput } from '../core/output-path.js'

// The loop peaks() used before it streamed, kept here as the reference the reducer must match.
function wholePeaks(stdout, bucket) {
  const samples = new Int16Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.length / 2))
  const out = new Array(Math.ceil(samples.length / bucket))
  for (let i = 0; i < out.length; i++) {
    let max = 0
    for (let j = i * bucket; j < Math.min(samples.length, (i + 1) * bucket); j++) max = Math.max(max, Math.abs(samples[j]))
    out[i] = Math.round((max / 32768) * 255)
  }
  return out
}

// A swept tone with a rising level and full-scale extremes, so each bucket has its own peak.
function pcm(samples) {
  const out = Buffer.alloc(samples * 2)
  for (let i = 0; i < samples; i++) {
    const value = i % 997 === 0 ? -32768 : Math.round(Math.sin(i * i * 1e-7) * 32767 * ((i % 4001) / 4001))
    out.writeInt16LE(value, i * 2)
  }
  return out
}

function fakeChild() {
  const child = new EventEmitter()
  child.stdout = new EventEmitter(); child.stderr = new EventEmitter(); child.kills = []
  child.kill = signal => { child.kills.push(signal); return true }
  return child
}

test('peaks fed in pieces of any size match the peaks of the whole decode', () => {
  // 3 buckets and 37 samples more, so the last bucket is a short one.
  const bytes = pcm(160 * 3 + 37)
  const expected = wholePeaks(bytes, 160)
  for (const sizes of [[bytes.length], [1, 2, 3, 5, 7, 11, 13], [319, 1, 320, 161], [999]]) {
    const reducer = createPeakReducer(160)
    for (let at = 0, i = 0; at < bytes.length; i++) {
      const size = sizes[i % sizes.length]
      reducer.push(bytes.subarray(at, at + size))
      at += size
    }
    assert.deepEqual(reducer.finish(), expected, `pieces of ${sizes.join(', ')} bytes`)
  }
  assert.equal(expected.length, 4)
  assert.ok(expected.includes(255), 'a full-scale sample reads 255')
  assert.deepEqual(createPeakReducer(160).finish(), [], 'no sound gives no peaks')
})

test('output a caller does not keep is streamed past the memory limit', async () => {
  const child = fakeChild()
  let seen = 0
  const work = runProcessingProcess('fixture', [], { spawn: () => child, maxBuffer: 4, keepStdout: false, encoding: 'buffer', onStdout: chunk => { seen += chunk.length } })
  child.stdout.emit('data', Buffer.from('more than four bytes'))
  child.emit('close', 0)
  const { stdout } = await work
  assert.equal(seen, 20)
  assert.equal(stdout.length, 0)
  assert.deepEqual(child.kills, [])
})

test('a 40-minute recording gets a waveform', async t => {
  const server = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8')
  const pick = (from, to) => { const start = server.indexOf(from), end = server.indexOf(to, start); assert.ok(start >= 0 && end > start, from); return server.slice(start, end) }
  const ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'arya-long-peaks-'))
  t.after(() => fs.rmSync(ROOT, { recursive: true, force: true }))
  fs.mkdirSync(path.join(ROOT, 'media'))
  fs.writeFileSync(path.join(ROOT, 'media/interview.flac'), 'flac')
  const seconds = 40 * 60, second = pcm(16000)
  // ffmpeg's decode, one second at a time: 40 minutes is 76.8 MB, more than the 64 MB limit.
  const run = (command, argv, options) => {
    const child = fakeChild()
    const work = runProcessingProcess(command, argv, { ...options, spawn: () => child })
    setImmediate(() => { for (let i = 0; i < seconds; i++) child.stdout.emit('data', second); child.emit('close', 0) })
    return work
  }
  const values = { fs, path, randomUUID, guardedOutput, createPeakReducer, run, ROOT, CACHE: path.join(ROOT, '.reel/cache'),
    resolveMedia: rel => path.join(ROOT, rel), cacheKey: async () => 'interview', assertAssistantPublication() {}, KEEP_AUDIO_TIME: 'anull' }
  const peaks = new Function(...Object.keys(values), `
    ${pick('const inflight = new Map()', '\n// ---------------------------------------------------------------- media analysis')}
    ${pick('async function peaks(', '\nasync function audioRange(')}
    return peaks`)(...Object.values(values))
  const data = await peaks('media/interview.flac')
  assert.equal(data.perSec, 100)
  assert.equal(data.peaks.length, seconds * 100)
  assert.deepEqual(data.peaks.slice(0, 100), wholePeaks(second, 160))
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(ROOT, '.reel/cache/interview/peaks.json'), 'utf8')), data)
})
