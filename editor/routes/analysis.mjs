// Analysis and media-processing routes: multicam audio sync, optical-flow retiming and
// ffmpeg deshake stabilization. Loaded by server.mjs (every editor/routes/*.mjs).
//
//   POST /api/multicam/sync      { srcs, window?, rate?, maxSeconds? }
//        → { offsets, lags, confidence, sharpness, inverted, rate, window, warnings }
//        offsets are ready for make_multicam: angle a reads its source at multicam time + offsets[a],
//        and the smallest offset is 0 (multicam time 0 is where the last camera to roll starts).
//        lags[a] is the raw lag against the first angle: the first angle's moment t is at t + lags[a] in angle a.
//   POST /api/retime             { src, in, dur, speed, fps?, clip?, wait? }   → job
//        renders source [in, in + dur] slowed to `speed` with minterpolate into media/retimed/;
//        admits the finished copy to Media, then optionally replaces the clip in a separate undoable edit.
//   POST /api/stabilize/render   { src, in, dur, zoom?, clip?, wait? }        → job
//        renders source [in, in + dur] through deshake into media/stabilized/; with `clip`, replaces its src/in.
//   GET  /api/analysis/jobs                                                   → { jobs }
//   GET  /api/analysis/jobs/wait?id=&timeout=                                  → the job when it ends or times out
//   POST /api/analysis/jobs/cancel { id }                                      → { ok }
//
// Jobs are broadcast as `job` events ({ id, kind: retime|stabilize, state, progress, output }),
// so the editor's job pill shows them.

import fs from 'node:fs'
import path from 'node:path'

import { guardedOutput } from '../core/output-path.js'
import { KEEP_AUDIO_TIME } from '../core/audio-time.mjs'
import { syncRequest, syncSignals } from '../core/multicam-sync.js'
import { captureProcessingProject, currentProcessingProject, processingSourceFingerprint, processedVideoAsset, admitProcessedOutput } from '../processing-output-admission.mjs'

export { crossCorrelate, fft, findLag, nextPow2, offsetsFromLags, prepare } from '../core/multicam-sync.js'

// ---------------------------------------------------------------- media helpers

function atempoChain(speed) {
  const parts = []
  let s = speed
  while (s < 0.5) {
    parts.push('atempo=0.5')
    s /= 0.5
  }
  parts.push(`atempo=${s.toFixed(6)}`)

  return parts.join(',')
}

const safeName = rel => path.parse(rel).name.replace(/[^\w.-]+/g, '-').slice(0, 48) || 'clip'

export default function analysisRoutes(ctx) {
  const jobs = new Map()

  async function pcm(src, rate, maxSeconds) {
    const abs = ctx.resolveMedia(src)
    const { stdout } = await ctx.run('ffmpeg', ['-nostdin', '-loglevel', 'error', '-i', abs, '-vn', '-af', KEEP_AUDIO_TIME, '-ac', '1', '-ar', String(rate), '-t', String(maxSeconds), '-f', 's16le', 'pipe:1'], { encoding: 'buffer' })
    const s16 = new Int16Array(stdout.buffer, stdout.byteOffset, Math.floor(stdout.length / 2))
    const out = new Float64Array(s16.length)
    for (let i = 0; i < s16.length; i++) out[i] = s16[i] / 32768

    return out
  }

  async function sync(body) {
    const request = syncRequest(body)
    const signals = []
    for (const src of request.srcs) { ctx.assertCurrent?.(); signals.push(await pcm(src, request.rate, request.maxSeconds).catch(error => { if (error.name === 'AbortError') throw error; return new Float64Array(0) })) }

    return syncSignals(signals, request)
  }

  // ---------------------------------------------------------------- jobs

  const publicJob = job => {
    const { proc: _p, waiters: _w, ...rest } = job

    return rest
  }

  function publish(job) {
    ctx.broadcast('job', publicJob(job))
  }

  function newJob(kind, spec, placementRequested) {
    const job = { id: `${kind[0]}${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, kind, spec, placementRequested, state: 'queued', progress: 0, created: Date.now() }
    jobs.set(job.id, job)
    if (jobs.size > 60) for (const [id, previous] of jobs) { if (!['queued', 'running'].includes(previous.state) && previous !== job) { jobs.delete(id); break } }
    publish(job)

    return job
  }

  async function ffmpegJob(job, argv, outSeconds) {
    let buf = '', last = 0
    await ctx.run('ffmpeg', [...argv.slice(0, -1), '-progress', 'pipe:1', '-nostats', argv.at(-1)], {
      signal: job.controller.signal,
      onChild: proc => { job.proc = proc },
      onStdout: data => {
        buf = (buf + data).slice(-8192)
        let index
        while ((index = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, index); buf = buf.slice(index + 1)
          const match = /^out_time_(?:us|ms)=(\d+)/.exec(line)
          if (match && outSeconds > 0) {
            job.progress = Math.min(.99, Number(match[1]) / 1e6 / outSeconds)
            if (Date.now() - last > 250) { last = Date.now(); publish(job) }
          }
        }
      },
    }).finally(() => { job.proc = null })
  }

  async function finish(job, work) {
    try {
      await work()
      if (job.state === 'cancelled') throw new Error('cancelled')
      ctx.assertCurrent?.()
      job.state = 'done'
      job.progress = 1
    } catch (error) {
      if (job.state !== 'cancelled') job.state = 'failed'
      job.error = String(error.message ?? error)
      ctx.pushActivity('reel', `${job.kind} failed: ${job.error}`)
    }
    job.finished = Date.now()
    publish(job)
  }

  function renderTarget(p, id, comp) {
    if (!p) return null
    const canvases = comp === undefined ? [[null, p], ...Object.entries(p.comps ?? {})] : [[comp, comp === null ? p : p.comps?.[comp]]]
    const found = canvases.flatMap(([scope, canvas]) => (canvas?.tracks ?? []).flatMap(track => track.clips.filter(clip => clip.id === id).map(clip => ({ track, clip, comp: scope }))))
    return found.length === 1 ? found[0] : null
  }

  function clipFor(id, comp) {
    const found = renderTarget(ctx.getProject(), id, comp)
    if (!found) throw new Error(`clip ${id} is gone`)

    return found.clip
  }

  async function startRender(kind, body) {
    const guard = ctx.captureProcessing?.() ?? {}
    const capture = captureProcessingProject(ctx), p = capture.project
    if (body.expectedVersion !== undefined && body.expectedVersion !== capture.version) throw new Error('The project changed. Refresh before processing media.')
    const initialTarget = body.clip ? renderTarget(p, body.clip, Object.hasOwn(body, 'comp') ? body.comp : undefined) : null, targetIdentity = initialTarget ? JSON.stringify(initialTarget) : null
    const src = body.src
    if (!src) throw new Error('src is required')
    const abs = ctx.resolveMedia(src)
    ctx.checkAgentFile?.(abs)
    const sourceFingerprint = processingSourceFingerprint(fs, abs)
    const asset = p?.assets?.[src] ?? (await ctx.probe(src))
    ctx.assertCurrent?.()
    if (!asset.hasVideo || asset.still || !asset.duration) throw new Error(`${src} is not a video`)
    const from = Math.max(0, Number(body.in ?? 0))
    const dur = Math.min(Number(body.dur ?? asset.duration - from), asset.duration - from)
    if (!Number.isFinite(from) || !Number.isFinite(dur) || dur > 3600) throw new Error('Render a finite range of at most one hour')
    if (!(dur > 0)) throw new Error('nothing to render: dur must be positive')
    const dir = kind === 'retime' ? 'retimed' : 'stabilized'
    let argv
    let outSeconds
    let rel
    let spec
    if (kind === 'retime') {
      const speed = Number(body.speed)
      if (!(speed >= 0.05 && speed < 1)) throw new Error('optical-flow retiming is for slow motion: speed must be 0.05 to 0.99')
      const fps = Number(body.fps ?? p?.fps ?? asset.fps ?? 30)
      if (!Number.isFinite(fps) || fps <= 0) throw new Error('Choose a finite positive retime frame rate.')
      outSeconds = dur / speed
      if (!Number.isFinite(fps) || fps <= 0 || fps > 120 || outSeconds > 3600 || outSeconds * fps > 216000) throw new Error('Retime output exceeds the one-hour, 120 fps or 216000-frame limit')
      const key = await ctx.cacheKey(abs, 'retime2', from.toFixed(3), dur.toFixed(3), speed, fps)
      rel = path.join('media', dir, `${safeName(src)}-${Math.round(speed * 100)}pct-${key.slice(0, 8)}.mp4`)
      spec = { src, in: from, dur, speed, fps, clip: body.clip ?? null, comp: initialTarget?.comp ?? body.comp ?? null }
      // Read two source frames past the range (cloned at the source's end) so the last
      // interpolated frames have a frame to blend toward, then cut the output to dur / speed.
      const srcFps = asset.fps || fps
      argv = [
        '-nostdin', '-y', '-loglevel', 'error', '-ss', String(from), '-t', String(dur + 2 / srcFps), '-i', abs,
        '-map', '0:v:0', ...(asset.hasAudio ? ['-map', '0:a:0', '-af', atempoChain(speed), '-c:a', 'aac', '-b:a', '192k'] : ['-an']),
        '-vf', `tpad=stop_mode=clone:stop=2,setpts=(PTS-STARTPTS)/${speed},minterpolate=fps=${fps}:mi_mode=mci:mc_mode=aobmc:vsbmc=1`,
        '-t', String(outSeconds), '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
      ]
    } else {
      const requestedZoom = Number(body.zoom ?? 1)
      if (!Number.isFinite(requestedZoom)) throw new Error('Choose a finite stabilization zoom.')
      const zoom = Math.max(1, Math.min(1.5, requestedZoom))
      if (!Number.isFinite(zoom)) throw new Error('Stabilization zoom must be finite')
      outSeconds = dur
      const key = await ctx.cacheKey(abs, 'deshake1', from.toFixed(3), dur.toFixed(3), zoom)
      rel = path.join('media', dir, `${safeName(src)}-stab-${key.slice(0, 8)}.mp4`)
      spec = { src, in: from, dur, zoom, clip: body.clip ?? null, comp: initialTarget?.comp ?? body.comp ?? null }
      const vf = ['deshake=rx=64:ry=64:edge=mirror']
      if (zoom > 1) vf.push(`crop=iw/${zoom}:ih/${zoom}`, `scale=${asset.width}:${asset.height}`)
      argv = [
        '-nostdin', '-y', '-loglevel', 'error', '-ss', String(from), '-t', String(dur), '-i', abs,
        '-map', '0:v:0', ...(asset.hasAudio ? ['-map', '0:a:0', '-c:a', 'aac', '-b:a', '192k'] : ['-an']),
        '-vf', vf.join(','), '-t', String(dur), '-c:v', 'libx264', '-preset', 'medium', '-crf', '16', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
      ]
    }
    ctx.assertCurrent?.()
    const out = guardedOutput(ctx.ROOT, path.join(ctx.ROOT, rel))
    guard.assertCurrent?.(); ctx.assertCapacity?.()
    const job = newJob(kind, spec, Boolean(spec.clip) && body.apply !== false)
    const controller = new AbortController()
    Object.defineProperty(job, 'controller', { value: controller })
    job.output = rel
    const work = async () => finish(job, async () => {
      job.state = 'running'; publish(job)
      if (!fs.existsSync(out)) {
        ctx.assertCurrent?.()
        fs.mkdirSync(guardedOutput(ctx.ROOT, path.dirname(out)), { recursive: true })
        const part = guardedOutput(ctx.ROOT, `${out}.part.mp4`)
        try {
          await ffmpegJob(job, [...argv, part], outSeconds)
          if (job.state === 'cancelled') throw new Error('cancelled')
          ctx.assertCurrent?.()
          fs.renameSync(guardedOutput(ctx.ROOT, part), guardedOutput(ctx.ROOT, out))
        } finally {
          try { fs.rmSync(guardedOutput(ctx.ROOT, part), { force: true }) } catch {}
        }
      }
      if (job.state === 'cancelled') throw new Error('cancelled')
      const probed = await ctx.probe(rel)
      if (job.state === 'cancelled') throw new Error('cancelled')
      if (processingSourceFingerprint(fs, abs) !== sourceFingerprint) throw new Error('The original input changed while processing. The copy was not added to Media.')
      const engine = kind === 'retime' ? 'ffmpeg-minterpolate' : 'ffmpeg-deshake'
      const settings = kind === 'retime' ? { speed: spec.speed, fps: spec.fps, codec: 'h264' } : { zoom: spec.zoom, codec: 'h264' }
      const rendered = processedVideoAsset(probed, { output: rel, kind, src, input: from, duration: dur, outputDuration: outSeconds, engine, settings, fps: spec.fps ?? asset.fps ?? p.fps })
      job.asset = rendered; job.assetRegistered = false
      if (job.placementRequested) job.applied = false
      let admission
      try {
        admission = await admitProcessedOutput(ctx, capture, rel, rendered, { cancelled: () => job.state === 'cancelled', validateSource: () => { if (processingSourceFingerprint(fs, abs) !== sourceFingerprint) throw new Error('The original input changed while processing. The copy was not added to Media.') } })
        job.asset = admission.asset; job.assetRegistered = true; job.admissionVersion = admission.version; job.version = admission.version
      } catch (error) { job.registrationError = String(error.message ?? error); job.applied = false }
      if (job.state === 'cancelled') throw new Error('cancelled')
      ctx.pushActivity('reel', `${kind === 'retime' ? `optical-flow ${Math.round(spec.speed * 100)}%` : 'stabilized'} render ready: ${rel}`)
      if (job.placementRequested) {
        try {
          if (!admission) throw new Error(job.registrationError)
          const now = currentProcessingProject(ctx, capture)
          if (!admission.placementCurrent || now.version !== admission.version || !initialTarget || JSON.stringify(renderTarget(now.project, spec.clip, spec.comp)) !== targetIdentity) throw new Error(`clip ${spec.clip} changed while rendering; the copy was added to Media`)
          await applyRender(kind, job, rel, admission.version)
        } catch (error) {
          job.applyError = String(error.message ?? error)
          ctx.pushActivity('reel', `${rel} rendered but not applied: ${job.applyError}`)
        }
      }
    })
    const options = { ...guard, signal: controller.signal, onState: state => { if (state === 'running' && job.state === 'queued') job.state = 'running'; job.admissionState = state; publish(job) } }
    const done = (ctx.admit ? ctx.admit(work, options) : work()).catch(error => { if (job.state !== 'cancelled') job.state = 'failed'; job.error = error.message; job.finished = Date.now(); publish(job) })
    if (body.wait) await done

    return publicJob(job)
  }

  /** Swaps the rendered file into the clip as one edit (so one undo restores it). */
  async function applyRender(kind, job, rel, expectedVersion) {
    const { spec } = job
    const c = clipFor(spec.clip, spec.comp)
    const ops = []
    if (kind === 'retime') {
      // Back to the original media first when the clip already shows an earlier render.
      const orig = c.retime ? { src: c.retime.src, in: c.retime.in, speed: c.retime.speed } : { src: c.src, in: c.in ?? 0, speed: c.speed ?? 1 }
      if (orig.src !== spec.src || Math.abs(orig.in - spec.in) > 1e-3) throw new Error(`clip ${c.id} changed while rendering`)
      if (c.retime) ops.push({ op: 'update', id: c.id, comp: spec.comp, set: { src: orig.src, in: orig.in, speed: orig.speed, retime: null } })
      if (Math.abs(orig.speed - spec.speed) > 1e-6) ops.push({ op: 'speed', id: c.id, comp: spec.comp, speed: spec.speed })
      ops.push({ op: 'update', id: c.id, comp: spec.comp, set: { src: rel, in: 0, speed: 1, retime: { mode: 'opticalFlow', src: orig.src, in: orig.in, speed: spec.speed } } })
    } else {
      const orig = c.deshake ? { src: c.deshake.src, in: c.deshake.in } : { src: c.src, in: c.in ?? 0 }
      if (orig.src !== spec.src || Math.abs(orig.in - spec.in) > 1e-3) throw new Error(`clip ${c.id} changed while rendering`)
      ops.push({ op: 'update', id: c.id, comp: spec.comp, set: { src: rel, in: 0, deshake: { src: orig.src, in: orig.in, zoom: spec.zoom } } })
    }
    const r = await ctx.editOps(ops, 'reel', kind === 'retime' ? `optical-flow slow motion ${Math.round(spec.speed * 100)}% on ${c.id}` : `stabilized ${c.id} (deshake)`, { expectedVersion })
    job.applied = true; job.version = r.version
  }

  return {
    routes: {
      'POST /api/multicam/sync': body => ctx.admit ? ctx.admit(() => sync(body)) : sync(body),
      'POST /api/retime': body => startRender('retime', body),
      'POST /api/stabilize/render': body => startRender('stabilize', body),
      'GET /api/analysis/jobs': () => ({ jobs: [...jobs.values()].map(publicJob) }),
      'GET /api/analysis/jobs/wait': async (_b, q) => {
        const id = q.get('id')
        const until = Date.now() + Math.min(60000, Number(q.get('timeout') ?? 25000))
        for (;;) {
          const job = jobs.get(id)
          if (!job) throw new Error(`no job ${id}`)
          if (!['queued', 'running'].includes(job.state) || Date.now() >= until) return publicJob(job)
          await new Promise(r => setTimeout(r, 200))
        }
      },
      'POST /api/analysis/jobs/cancel': body => {
        const job = jobs.get(body.id)
        if (job && ['queued', 'running'].includes(job.state)) {
          job.state = 'cancelled'
          job.controller.abort()
          publish(job)
        }

        return { ok: true }
      },
    },
  }
}
