// The file name an export gets from its name: unsafe runs become one dash, with no dash or dot left at either end.
// "Opening!" becomes "Opening", not "Opening-". The Deliver page shows the same name the server writes.
export const exportFileName=value=>String(value??'').replace(/[^\w.-]+/g,'-').replace(/^[-.]+|[-.]+$/g,'')||'reel'
export const EXPORT_LIMITS=Object.freeze({maximumEdge:8192,maximumPixels:33554432,maximumFPS:120,maximumSeconds:3600,maximumFrames:216000,maximumSourceTimes:2000000,maximumDecoderInstances:32})
export function validateExportSpec(spec,project,{frame=false}={}){
  if(!project)throw Error('Open a project before rendering')
  const width=spec.width??project.width,height=spec.height??Math.round(width*project.height/project.width/2)*2
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<2||height<2||width%2||height%2||width>EXPORT_LIMITS.maximumEdge||height>EXPORT_LIMITS.maximumEdge||width*height>EXPORT_LIMITS.maximumPixels)throw Error('Export dimensions must be positive even pixels within 8192 pixels per side and the 32-megapixel limit')
  const fps=spec.fps??project.fps
  if(!Number.isFinite(fps)||fps<=0||fps>EXPORT_LIMITS.maximumFPS)throw Error('Export frame rate must be finite, positive and at most 120 fps')
  const range=spec.range??{in:0,out:project.duration}
  if(!range||!Number.isFinite(range.in)||!Number.isFinite(range.out)||range.in<0||range.out<=range.in||(!frame&&range.out-range.in>EXPORT_LIMITS.maximumSeconds))throw Error('Export a finite nonempty source range of at most one hour')
  const frames=frame?1:Math.max(1,Math.round((range.out-range.in)*fps))
  if(!Number.isSafeInteger(frames)||frames>EXPORT_LIMITS.maximumFrames)throw Error('Export range exceeds the 216000-frame planning limit. Choose a shorter range or lower frame rate')
  if(frame&&(!Number.isFinite(spec.at)||spec.at<0||spec.at>range.out))throw Error('Frame time must be finite and within the composition')
  return{...spec,width,height,fps,range:{in:range.in,out:range.out},frames}
}

/** Bounded, yielding timestamp expansion; cancel/version changes run before each chunk. */
export async function buildDecoderPlans(spec,project,neededVideos,frameCenter,{check=()=>{},yieldTask=()=>new Promise(resolve=>setTimeout(resolve,0)),limits=EXPORT_LIMITS}={}){
  if(!Number.isSafeInteger(spec.frames)||spec.frames<1||spec.frames>limits.maximumFrames||!Number.isFinite(spec.fps)||spec.fps<=0||spec.fps>limits.maximumFPS||!Number.isFinite(spec.range?.in)||spec.range.in<0)throw Error('Invalid decoder planning bounds')
  const plans=new Map();let sourceTimes=0
  for(let i=0;i<spec.frames;i++){
    if(i%128===0){check();if(i)await yieldTask();check()}
    for(const n of neededVideos(project,spec.range.in+(i+.0001)/spec.fps)){
      let plan=plans.get(n.key)
      if(!plan){if(plans.size>=limits.maximumDecoderInstances)throw Error('This export exceeds the 32-source-instance decoder limit. Export a shorter range');plan={url:n.url,times:[]};plans.set(n.key,plan)}
      const t=frameCenter(n.srcTime,n.fps)
      if(!Number.isFinite(t)||t<0)throw Error('Export source timestamp is invalid')
      if(!plan.times.length||t>plan.times.at(-1)+1e-6){if(++sourceTimes>limits.maximumSourceTimes)throw Error('This export exceeds its source-timestamp planning limit. Choose a shorter range');plan.times.push(t)}
    }
  }
  check();return plans
}

/**
 * Conservative byte estimate for an export spec (output media + temporary WAV mix + safety margin),
 * used for pre-flight disk-space checks so long renders fail immediately instead of mid-encode.
 */
export function estimateExportBytes(spec) {
  const width = spec?.width ?? 1920
  const height = spec?.height ?? 1080
  const fps = spec?.fps ?? 30
  const dur = Math.max(0, (spec?.range?.out ?? 0) - (spec?.range?.in ?? 0))
  const frames = spec?.frames ?? Math.max(1, Math.round(dur * fps))
  const scale = (width * height * fps) / (1920 * 1080 * 30)
  const audioBps = 256_000
  const wavTempBytes = dur * 48000 * 2 * 4 // 32-bit/24-bit staging WAV in .reel/<job>.wav
  const margin = 16 * 1024 * 1024
  let outputBytes = 0
  switch (spec?.preset ?? 'h264-high') {
    case 'h264-high': outputBytes = (25_000_000 * scale + 320_000) * dur / 8; break
    case 'h264-web': outputBytes = (12_000_000 * scale + 192_000) * dur / 8; break
    case 'h264-fast': outputBytes = (20_000_000 * scale + audioBps) * dur / 8; break
    case 'hevc': outputBytes = (16_000_000 * scale + audioBps) * dur / 8; break
    case 'prores-422': outputBytes = (147_000_000 * scale + 2_304_000) * dur / 8; break
    case 'prores-422hq': outputBytes = (220_000_000 * scale + 2_304_000) * dur / 8; break
    case 'prores-4444': outputBytes = (330_000_000 * scale + 2_304_000) * dur / 8; break
    case 'gif': outputBytes = width * height * 0.25 * frames; break
    case 'png-seq': outputBytes = width * height * 2.5 * frames; break
    case 'audio-wav': outputBytes = dur * 48000 * 2 * 3; break
    case 'audio-m4a': outputBytes = dur * 256_000 / 8; break
    default: outputBytes = (25_000_000 * scale + audioBps) * dur / 8; break
  }
  const needsWav = !['gif', 'png-seq'].includes(spec?.preset ?? 'h264-high')
  return Math.ceil(outputBytes + (needsWav ? wavTempBytes : 0) + margin)
}

/**
 * Splits a timeline range into named sections delimited by chapter markers (or all markers when
 * `allMarkers` is true), suitable for multi-chapter batch exports.
 */
export function chapterSections(project, range = null, { allMarkers = false } = {}) {
  const from = range?.in ?? 0
  const out = range?.out ?? (project?.tracks ?? []).reduce((m, t) => Math.max(m, ...(t.clips ?? []).map(c => c.start + c.dur)), 0)
  if (!(out > from)) return []
  const markers = (project?.markers ?? [])
    .filter(m => Number.isFinite(m?.t) && (allMarkers || m.kind === 'chapter') && m.t >= from - 1e-4 && m.t < out - 1e-4)
    .sort((a, b) => a.t - b.t)
  if (!markers.length) return []
  const starts = []
  if (markers[0].t > from + 0.05) starts.push({ t: from, label: 'Intro' })
  for (const m of markers) {
    const t = Math.max(from, m.t)
    if (starts.length && Math.abs(t - starts.at(-1).t) < 0.05) continue
    starts.push({ t, label: String(m.label ?? '').trim() || `Chapter ${starts.length + 1}` })
  }
  return starts.map((s, i) => ({
    name: s.label,
    from: s.t,
    to: i + 1 < starts.length ? starts[i + 1].t : out,
  })).filter(sec => sec.to > sec.from + 1e-4)
}
