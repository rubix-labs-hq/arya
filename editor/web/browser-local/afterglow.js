// The three original Afterglow postcards and score are made on device. Each
// becomes a normal, portable project asset, independent of the hosted editor.
function postcard(scene) {
  const canvas = document.createElement('canvas')
  canvas.width = 720
  canvas.height = 1280
  const c = canvas.getContext('2d')
  c.scale(2 / 3, 2 / 3)
  const sky = c.createLinearGradient(0, 0, 0, 1160)
  const palette = [['#223f77', '#f68a77', '#fecc9b'], ['#18244b', '#9368aa', '#ff9c78'], ['#0c1539', '#31478a', '#bb7596']]
  palette[scene].forEach((color, i) => sky.addColorStop(i / 2, color))
  c.fillStyle = sky
  c.fillRect(0, 0, 1080, 1920)
  c.fillStyle = '#fff1ce'
  c.beginPath()
  c.arc([690, 360, 550][scene], 714 + 145 * scene, 154, 0, 2 * Math.PI)
  c.fill()
  for (let i = 0; i < 5; i++) {
    c.fillStyle = ['#846596', '#58477f', '#3d3568', '#272451', '#141735'][i]
    c.beginPath()
    c.moveTo(0, 1920)
    for (let x = 0; x <= 1080; x += 6) {
      const t = x / 1080, phase = i * 5 + scene * 3
      c.lineTo(x, 1030 + i * 146 + 115 * Math.sin(5 * t + phase) + 55 * Math.cos(12 * t + phase) + 14 * Math.sin(39 * t))
    }
    c.lineTo(1080, 1920)
    c.fill()
  }
  return new Promise((resolve, reject) => canvas.toBlob(blob => blob
    ? resolve(new File([blob], 'Coast-' + (scene + 1) + '.png', { type: 'image/png' }))
    : reject(new Error('Could not draw the sample.')), 'image/png'))
}

export function score() {
  const rate = 24000, count = rate * 6, bytes = new Uint8Array(44 + 2 * count)
  const data = new DataView(bytes.buffer), text = new TextEncoder()
  bytes.set(text.encode('RIFF'))
  bytes.set(text.encode('WAVEfmt '), 8)
  bytes.set(text.encode('data'), 36)
  for (const [offset, value] of [[4, bytes.length - 8], [16, 16], [24, rate], [28, rate * 2], [40, 2 * count]]) data.setUint32(offset, value, true)
  for (const [offset, value] of [[20, 1], [22, 1], [32, 2], [34, 16]]) data.setUint16(offset, value, true)
  const notes = [2, 3, 4, 3, 2, 4, 3, 6], roots = [146.832, 116.541, 174.614]
  for (let i = 0; i < count; i++) {
    const t = (i % (rate / 4)) / rate, beat = (i % (rate / 2)) / rate
    const base = roots[Math.floor(i / (rate * 2))] * 2 * Math.PI
    const tone = Math.sin(base * notes[Math.floor(i / (rate / 4)) % 8] * t) * Math.exp(-16 * t)
    const bass = Math.sin(base * beat / 2) * Math.exp(-7 * beat)
    const kick = Math.sin(2 * Math.PI * (58 * beat + 2 * (1 - Math.exp(-40 * beat)))) * Math.exp(-20 * beat)
    const mix = 0.18 * tone * Math.min(1, t * 350) + 0.19 * bass + 0.22 * kick
    data.setInt16(44 + 2 * i, Math.round(mix * Math.min(1, (count - i) / 4800) * 32767), true)
  }
  return new File([bytes], 'Afterglow.wav', { type: 'audio/wav' })
}

export function sampleProject(core, names) {
  const paths = names.map(name => 'media/' + name)
  const assets = Object.fromEntries(paths.map((path, i) => [path, i === 3
    ? { hasVideo: false, hasAudio: true, duration: 6, sampleRate: 24000, channels: 1 }
    : { hasVideo: true, hasAudio: false, still: true, width: 720, height: 1280 }]))
  const project = core.newProject('Afterglow', { width: 720, height: 1280, fps: 30 })
  const items = ['THE COAST', 'AFTER HOURS', 'LAST LIGHT'].map((text, i) => ({ t: 2 * i, end: 2 * i + 2, text }))
  return core.applyOps(project, [
    { op: 'import', assets },
    ...paths.slice(0, 3).map(src => ({ op: 'append', track: 'V1', src, dur: 2, set: { fit: 'cover' } })),
    { op: 'append', track: 'A3', src: paths[3], kind: 'audio', set: { volume: -8 } },
    { op: 'captions', burnIn: true, style: { preset: 'karaoke' }, items },
  ]).project
}

export async function afterglow(core) {
  const files = await Promise.all([postcard(0), postcard(1), postcard(2), score()])
  return {
    project: sampleProject(core, files.map(file => file.name)),
    files: files.map(file => ({ file, name: file.name, path: 'media/' + file.name, size: file.size })),
  }
}
