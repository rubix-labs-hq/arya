// Timeline and caption files in the hosted editor: names that relink elsewhere, media matched on the
// way back, and a project that stays safe to back up.
import assert from 'node:assert/strict'
import test from 'node:test'
import { applyOps, newProject } from '../core/project.js'
import { exportInterchange, readInterchange } from '../web/browser-local/interchange.js'
import { admitBackupProject } from '../web/browser-local/project-admission.js'

const A = 'media/11111111-1111-4111-8111-111111111111-Interview.mp4'
const B = 'media/22222222-2222-4222-8222-222222222222-B roll.mp4'
const asset = name => ({ hasVideo: true, hasAudio: true, duration: 20, width: 1920, height: 1080, fps: 30, name, originalPath: name, size: 10 })
function project() {
  const p = newProject('Harbour cut', { width: 1920, height: 1080, fps: 30 })
  p.assets = { [A]: asset('Interview.mp4'), [B]: asset('B roll.mp4') }
  return applyOps(p, [
    { op: 'add_clip', kind: 'video', src: A, track: 'V1', start: 0, in: 2, dur: 4 },
    { op: 'add_clip', kind: 'video', src: B, track: 'V1', start: 4, in: 1, dur: 3 },
    { op: 'captions', items: [{ t: 0.5, end: 2, text: 'Café, at last' }, { t: 2.5, end: 4, text: 'Two\nlines' }] },
  ]).project
}
const picture = p => p.tracks.filter(track => track.kind === 'video').flatMap(track => track.clips).filter(clip => clip.src).map(({ src, start, in: from, dur }) => ({ src, start, in: from, dur }))
let serial = 0
const uuid = () => `00000000-0000-4000-8000-${String(++serial).padStart(12, '0')}`

for (const format of ['fcpxml', 'otio']) {
  test(`${format} names the original files and returns to the same media`, () => {
    const current = project(), before = structuredClone(current)
    const file = exportInterchange(current, { format })
    assert.equal(file.name, `Harbour-cut.${format}`)
    assert.doesNotMatch(file.text, /file:[^"<]*(11111111|22222222)/, 'other editors see original names')
    assert.match(file.text, /Interview\.mp4/)
    assert.deepEqual(current, before, 'exporting does not change the project')
    const back = readInterchange(file.name, file.text, current, uuid)
    assert.deepEqual(back.missing, [])
    assert.deepEqual(picture(back.project), picture(current))
    assert.deepEqual(back.project.assets[A], current.assets[A])
    admitBackupProject(structuredClone(back.project), Object.keys(back.project.assets))
  })

  test(`${format} opened without its media lists each file to relink and keeps Media`, () => {
    const file = exportInterchange(project(), { format }), empty = newProject('Other', { width: 1280, height: 720, fps: 30 })
    empty.assets = { [B]: asset('B roll.mp4'), 'media/3-unused.mp4': asset('unused.mp4') }
    const back = readInterchange(file.name, file.text, empty, uuid)
    assert.equal(back.missing.length, 1)
    assert.match(back.missing[0], /^media\/[0-9a-f-]{36}-Interview\.mp4$/)
    assert.equal(back.project.assets[back.missing[0]].name, 'Interview.mp4')
    assert.deepEqual(picture(back.project).map(clip => clip.src), [back.missing[0], B])
    assert.ok(back.project.assets['media/3-unused.mp4'])
  })
}

// A file made elsewhere: it names media by path and knows nothing of this browser's copies.
const foreign = current => exportInterchange(current, { format: 'otio' }).text.replaceAll('browserCopy', 'other')

test('two files with one name are left to relink instead of guessing', () => {
  const file = { text: foreign(project()) }, current = project()
  current.assets['media/4-Interview.mp4'] = asset('Interview.mp4')
  const back = readInterchange('cut.otio', file.text, current, uuid)
  assert.equal(back.missing.length, 1)
  assert.match(back.warnings.join(' '), /More than one file is named Interview\.mp4/)
})

test('captions export as SRT and WebVTT and read back with their text and times', () => {
  for (const format of ['srt', 'vtt']) {
    const { captions } = readInterchange(`cut.${format}`, exportInterchange(project(), { format }).text, project())
    assert.deepEqual(captions.map(({ t, end, text }) => ({ t, end, text })), [{ t: 0.5, end: 2, text: 'Café, at last' }, { t: 2.5, end: 4, text: 'Two\nlines' }])
  }
  assert.throws(() => exportInterchange(newProject('Empty'), { format: 'srt' }), /no captions to export/)
  assert.match(exportInterchange(project(), { format: 'edl' }).text, /FROM CLIP NAME: +Interview\.mp4/i)
})

test('files that are not a timeline or captions are refused by name', () => {
  assert.throws(() => readInterchange('old.xml', '<xmeml version="4"/>', project()), /Final Cut Pro 7 and Premiere XML are not supported/)
  assert.throws(() => readInterchange('notes.txt', 'hello', project()), /reads \.fcpxml, \.otio, \.srt and \.vtt/)
  assert.throws(() => readInterchange('empty.srt', '', project()), /No captions found/)
})

test('two cards with the same file names never share one file', () => {
  const current = project(), text = foreign(current).replaceAll('B roll.mp4', 'cardB/Interview.mp4').replaceAll('B%20roll.mp4', 'cardB/Interview.mp4')
  const back = readInterchange('cards.otio', text, current, uuid)
  assert.equal(back.missing.length, 2); assert.equal(new Set(picture(back.project).map(clip => clip.src)).size, 2)
})

test('a file with the right name and the wrong length is not used', () => {
  const current = project(), text = foreign(current)
  current.assets[A].duration = 3
  const back = readInterchange('cut.otio', text, current, uuid)
  assert.equal(back.missing.length, 1); assert.match(back.warnings.join(' '), /Interview\.mp4 in Media has a different length/)
})

test('files that share a name come back to their own copies, beside a file with the numbered name', () => {
  const current = project(), C = 'media/5-Interview-2.mp4'
  current.assets[B] = asset('Interview.mp4'); current.assets[C] = asset('Interview-2.mp4')
  for (const format of ['otio', 'fcpxml']) {
    const file = exportInterchange(current, { format }), back = readInterchange(file.name, file.text, current, uuid)
    assert.deepEqual(back.missing, []); assert.deepEqual(picture(back.project).map(clip => clip.src), [A, B])
  }
})

test('an import keeps the library and says what an HDR or processed timeline loses', () => {
  const current = applyOps(project(), [{ op: 'library_register', item: { name: 'Look', category: 'effect', body: { settings: { grade: { exposure: 0.5 } } } } }]).project
  const made = project(), clip = made.tracks.flatMap(track => track.clips).find(row => row.src === A)
  made.colorSpace = 'rec2020-pq'; clip.retime = { src: B, in: 0, speed: 1 }
  const back = readInterchange('hdr.fcpxml', exportInterchange(made, { format: 'fcpxml' }).text, current, uuid)
  assert.deepEqual(back.project.library, current.library)
  assert.equal(back.project.colorSpace, 'rec709'); assert.match(back.warnings.join(' '), /HDR timeline/)
  assert.ok(!JSON.stringify(back.project.tracks).includes('retime'))
})

test('captions that would make the project too large to back up are refused before they are added', () => {
  const cue = index => `${index + 1}\n00:${String(Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')},000 --> 00:${String(Math.floor(index / 60)).padStart(2, '0')}:${String(index % 60).padStart(2, '0')},900\nLine\n`
  const file = count => Array.from({ length: count }, (_, index) => cue(index)).join('\n')
  assert.equal(readInterchange('ok.srt', file(1994), project()).captions.length, 1994)
  assert.throws(() => readInterchange('long.srt', file(1995), project()), /holds up to 2000 clips and captions, and this one has 6/)
})
