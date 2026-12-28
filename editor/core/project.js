// Reel project model, shared by the server (Node) and the editor (browser).
// A project is plain JSON; every edit is an op applied by applyOps, all or nothing.

import { check as checkExpr, evaluate as evalExpr } from './expr.js'
import { captionWordRanges } from './caption-render.js'
import { applyLibraryOp, describeLibraryItem } from './library.js'
import { pasteClips } from './clipboard.js'

export const FORMAT_VERSION = 3

export const ANIM_PROPS = ['x', 'y', 'scale', 'scaleX', 'scaleY', 'rotation', 'opacity', 'anchorX', 'anchorY', 'volume', 'pan', 'blur']

export const SHAPE_TYPES = ['rect', 'ellipse', 'polygon', 'star', 'line', 'path']

export const NODE_TYPES = ['source', 'primary', 'corrector', 'parallel', 'layerMixer', 'key', 'lut', 'blur', 'sharpen', 'glow', 'output']

export const MATTE_MODES = ['alpha', 'alphaInverted', 'luma', 'lumaInverted']

export const MASK_MODES = ['add', 'subtract', 'intersect']

export const BLEND_MODES = ['normal', 'add', 'screen', 'multiply', 'overlay', 'softLight', 'lighten', 'darken', 'difference', 'colorDodge']

export const TRANSITIONS = [
  'crossDissolve', 'gammaCross', 'dipBlack', 'dipWhite', 'wipeLeft', 'wipeRight', 'wipeUp', 'wipeDown',
  'slideLeft', 'slideRight', 'pushLeft', 'pushRight', 'zoomIn', 'iris', 'blurDissolve',
]

export const EFFECTS = {
  blur: { radius: 8 },
  sharpen: { amount: 0.5 },
  vignette: { amount: 0.5, softness: 0.6 },
  grain: { amount: 0.08, size: 1.2 },
  pixelate: { size: 24 },
  glow: { amount: 0.5, threshold: 0.7, radius: 12 },
  mirror: { axis: 'x' },
  invert: {},
  posterize: { levels: 6 },
  chromaticAberration: { amount: 4 },
  letterbox: { ratio: 2.39 },
}

export const TITLE_ANIMS = ['none', 'fade', 'rise', 'drop', 'pop', 'slideLeft', 'slideRight', 'typewriter', 'blurIn', 'tracking']

export const LOOKS = ['none', 'mono', 'warm', 'cool', 'punch', 'film', 'fade', 'teal-orange', 'bleach', 'noir']

export const MARKER_COLORS = ['#f5b942', '#ff5f57', '#3fb950', '#58a6ff', '#bc8cff', '#ff7b72', '#39c5cf']

export const round = (n, places = 4) => Math.round(n * 10 ** places) / 10 ** places

// ---------------------------------------------------------------- creation and migration

export function newProject(name = 'Untitled', options = {}) {
  return {
    version: 2,
    name,
    width: options.width ?? 1920,
    height: options.height ?? 1080,
    fps: options.fps ?? 30,
    sampleRate: 48000,
    background: '#000000',
    tracks: [
      { id: 'V1', kind: 'video', name: 'Video 1', clips: [] },
      { id: 'V2', kind: 'video', name: 'Video 2', clips: [] },
      { id: 'V3', kind: 'video', name: 'Titles', clips: [] },
      { id: 'A1', kind: 'audio', name: 'Audio 1', volume: 0, pan: 0, clips: [] },
      { id: 'A2', kind: 'audio', name: 'Audio 2', volume: 0, pan: 0, clips: [] },
      { id: 'A3', kind: 'audio', name: 'Music', volume: 0, pan: 0, clips: [] },
    ],
    markers: [],
    assets: {},
    library: { version: 1, items: [] },
    range: null,
  }
}

/** Brings a v1 or v2 project (or a hand-written one) to the v3 shape, in place. */
export function migrate(p) {
  p.markers ??= []
  p.assets ??= {}
  p.tracks ??= []
  p.comps ??= {}
  p.library ??= { version: 1, items: [] }
  p.sampleRate ??= 48000
  p.background ??= '#000000'
  p.colorSpace ??= 'rec709'
  const tracks = [...p.tracks, ...Object.values(p.comps).flatMap(k => (k.tracks ??= []))]
  for (const track of tracks) {
    track.clips ??= []
    if (track.id === 'T1' && track.kind === 'video') track.name ??= 'Titles'
    for (const clip of track.clips) {
      if (clip.gain !== undefined && clip.volume === undefined) {
        clip.volume = clip.gain > 0 ? round(20 * Math.log10(clip.gain), 2) : -60
        delete clip.gain
      }
      if (clip.title && clip.title.shadow === true) clip.title.shadow = { color: '#000000aa', blur: 12, x: 0, y: 4 }
    }
  }
  p.version = FORMAT_VERSION

  return p
}

// ---------------------------------------------------------------- queries

export function duration(p) {
  if (p.compId && p.comps?.[p.compId]) return compDuration(p.comps[p.compId])
  let end = 0
  for (const track of p.tracks) for (const c of track.clips) end = Math.max(end, c.start + c.dur)

  return round(end, 4)
}

/** A composition's length: its set duration, else the end of its last clip. */
export function compDuration(comp) {
  if (comp?.duration) return comp.duration
  let end = 0
  for (const track of comp?.tracks ?? []) for (const c of track.clips) end = Math.max(end, c.start + c.dur)

  return round(end || 5, 5)
}

/** The project-shaped view of a composition: its own tracks, size and rate, the project's media. */
// Denoise, deshake, optical-flow retime and person-masking point the clip at a processed copy and
// keep the original in these fields only so the step can be undone. A render never reads it.
export const RETAINED_ORIGINALS = new Set(['noiseReduction', 'deshake', 'retime', 'magicMask'])

/**
 * Project-relative files the project names. By default: all of Media with its preview copies, and
 * every path the timeline and its compositions name (src, proxy, lut), which an export must never
 * write over. With `rendered`, only the files a render can read: the paths the timeline and its
 * compositions name, minus kept originals, plus the preview copy of each of those media files.
 */
export function projectFileReferences(project, { rendered = false } = {}) {
  const assets = project.assets ?? {}
  const paths = new Set(rendered ? [] : Object.entries(assets).flatMap(([src, asset]) => [src, asset?.proxy].filter(value => typeof value === 'string' && value)))
  const visit = value => {
    if (!value || typeof value !== 'object') return
    for (const [key, item] of Object.entries(value)) {
      if ((key === 'src' || key === 'proxy' || key === 'lut') && typeof item === 'string' && item) paths.add(item)
      else if (!rendered || !RETAINED_ORIGINALS.has(key)) visit(item)
    }
  }
  // Compositions are visited one by one, so a composition id is never read as a clip field.
  visit(project.tracks); for (const comp of Object.values(project.comps ?? {})) visit(comp)
  if (rendered) for (const src of [...paths]) {
    const proxy = Object.hasOwn(assets, src) ? assets[src]?.proxy : null
    if (typeof proxy === 'string' && proxy) paths.add(proxy)
  }

  return [...paths]
}

export function compView(p, compId) {
  if (!compId) return p
  const comp = p.comps?.[compId]
  if (!comp) throw new Error(`no composition ${compId}`)

  return { ...p, __rootMarkers: p.__rootMarkers ?? p.markers, markers: comp.markers ?? [], tracks: comp.tracks, width: comp.width ?? p.width, height: comp.height ?? p.height, fps: comp.fps ?? p.fps, background: comp.background ?? 'transparent', range: comp.range ?? null, compId }
}

export function timecode(t, fps = 30, withFrames = true) {
  const rate = Number.isFinite(fps) && fps > 0 ? fps : 30
  const base = Math.max(1, Math.round(rate))
  const total = Math.max(0, Math.round((Number.isFinite(t) ? t : 0) * rate))
  const f = total % base
  const s = Math.floor(total / base)
  const pad = n => String(n).padStart(2, '0')
  const hms = `${pad(Math.floor(s / 3600))}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`

  return withFrames ? `${hms}:${pad(f)}` : hms
}

export const snapToFrame = (t, fps) => round(Math.round(t * fps) / fps, 5)

/** Finds a clip anywhere: the main timeline or any composition. `comp` is null on the main timeline. */
export function findClip(p, id) {
  for (const track of p.__rootTracks ?? p.tracks) {
    const clip = track.clips.find(c => c.id === id)
    if (clip) return { track, clip, comp: null }
  }
  for (const [compId, comp] of Object.entries(p.comps ?? {})) {
    for (const track of comp.tracks ?? []) {
      const clip = track.clips.find(c => c.id === id)
      if (clip) return { track, clip, comp: compId }
    }
  }

  return null
}

/** Clips of the current scope (p.tracks); pass `everywhere` to include every composition. */
export function allClips(p, everywhere = false) {
  const out = p.tracks.flatMap(track => track.clips.map(clip => ({ track, clip, comp: p.compId ?? null })))
  if (everywhere) for (const [compId, comp] of Object.entries(p.comps ?? {})) if (compId !== p.compId) for (const track of comp.tracks) for (const clip of track.clips) out.push({ track, clip, comp: compId })

  return out
}

/** Whether composition `inner` is, or contains (at any depth), composition `outer`. */
export function compContains(p, inner, outer, seen = new Set()) {
  if (inner === outer) return true
  if (seen.has(inner)) return false
  seen.add(inner)
  for (const track of p.comps?.[inner]?.tracks ?? []) for (const c of track.clips) if (c.kind === 'comp' && compContains(p, c.comp, outer, seen)) return true

  return false
}

export function trackOf(p, id) {
  const track = p.tracks.find(t => t.id === id)
  if (!track) throw new Error(`no track ${id} (tracks: ${p.tracks.map(t => t.id).join(', ')})`)

  return track
}

function visualCreationTrack(p, requested, top = false, span = null) {
  const tracks = top ? [...p.tracks].reverse() : p.tracks
  let track = requested == null ? tracks.find(t => t.kind === 'video' && !t.locked) : trackOf(p, requested)
  if (!track) throw new Error('Add an unlocked video track before creating a visual layer.')
  // A new layer without a named track goes on top, as in After Effects. When the top track is
  // already busy at that time, a new video track above it holds the layer, so it never hides
  // under (or hides) the layer that was there.
  if (requested == null && top && span && track.clips.some(c => c.start < span.start + span.dur - 1e-6 && clipEnd(c) > span.start + 1e-6)) {
    let n = 1
    while (p.tracks.some(t => t.id === `V${n}`)) n++
    track = { id: `V${n}`, kind: 'video', name: `Video ${n}`, clips: [] }
    p.tracks.splice(p.tracks.map(t => t.kind).lastIndexOf('video') + 1, 0, track)
  }
  if (track.kind !== 'video') throw new Error(`visual layers require a video track, not ${track.id}`)
  if (track.locked) throw new Error(`track ${track.id} is locked`)

  return track
}

export const clipEnd = c => c.start + c.dur

export function isVisual(c) {
  return c.kind !== 'audio' && c.kind !== 'caption' && c.kind !== 'null'
}

export function hasAudio(p, c) {
  if (c.kind === 'audio') return !c.mute
  if (c.kind === 'multicam') return !c.mute && Boolean(p.assets[c.angles?.[c.audioAngle ?? 0]?.src]?.hasAudio)
  if (c.kind === 'comp') return !c.mute && (p.comps?.[c.comp]?.tracks ?? []).some(t => t.kind === 'audio' && t.clips.length)
  if (c.kind !== 'video' || c.mute || c.audioDetached || c.freeze !== undefined) return false

  return Boolean(c.src && p.assets[c.src]?.hasAudio)
}

/**
 * Source seconds read at timeline time t (clamped to the source). A reversed picture shows the
 * frames of its trim backwards: timeline frame k shows the frame a forward clip shows at its last
 * frame minus k. So it reads one timeline frame (of `p.fps`, the clip's own timeline) before the
 * mirrored time, which would otherwise be the out point, the first frame after the trim. Sound has
 * no frames, so a reversed audio clip reads the mirrored time itself, as the mixers play it.
 */
export function sourceTime(p, c, t) {
  const speed = c.speed ?? 1
  const local = t - c.start
  const len = (c.src && p.assets[c.src]?.duration) || Infinity
  let s = c.reverse ? (c.in ?? 0) + (c.kind === 'audio' ? c.dur - local : mirroredFrame(c.dur, local, p?.fps)) * speed : (c.in ?? 0) + local * speed
  if (c.freeze !== undefined) s = c.freeze

  return Math.max(0, Math.min(len - 0.001, s))
}

/**
 * Clip-local seconds a reversed picture reads at `local`: the start of the timeline frame that
 * mirrors the one playing. `local` is snapped to its frame first, because exports sample each frame
 * just after it starts, and on a reversed clip late on the timeline is early in the source; at high
 * speed that would cross into the previous source frame.
 */
function mirroredFrame(dur, local, fps) {
  const rate = Number.isFinite(fps) && fps > 0 ? fps : 30

  return dur - (Math.floor(local * rate + 1e-3) + 1) / rate
}

/**
 * Multicam time at clip-local time `local`: the second on the angles' shared clock before each
 * angle's offset. Cuts are stored in it. A reversed clip reads it backwards, as its sound does.
 * With the timeline's `fps`, a reversed clip reads the frame it shows, one frame before the
 * mirrored time, as sourceTime does.
 */
export function multicamTime(c, local, fps) {
  const speed = Number.isFinite(c.speed) && c.speed > 0 ? c.speed : 1
  const reversed = fps === undefined ? c.dur - local : mirroredFrame(c.dur, local, fps)

  return (c.in ?? 0) + (c.reverse ? reversed : local) * speed
}

// ---------------------------------------------------------------- keyframes and easing

function cubicBezier(x1, y1, x2, y2) {
  const cx = 3 * x1
  const bx = 3 * (x2 - x1) - cx
  const ax = 1 - cx - bx
  const cy = 3 * y1
  const by = 3 * (y2 - y1) - cy
  const ay = 1 - cy - by
  const sampleX = t => ((ax * t + bx) * t + cx) * t
  const sampleY = t => ((ay * t + by) * t + cy) * t
  const slopeX = t => (3 * ax * t + 2 * bx) * t + cx

  return x => {
    let t = x
    for (let i = 0; i < 8; i++) {
      const err = sampleX(t) - x
      const d = slopeX(t)
      if (Math.abs(err) < 1e-6 || Math.abs(d) < 1e-6) break
      t -= err / d
    }
    t = Math.max(0, Math.min(1, t))

    return sampleY(t)
  }
}

export const EASES = {
  linear: [0, 0, 1, 1],
  in: [0.42, 0, 1, 1],
  out: [0, 0, 0.58, 1],
  inOut: [0.42, 0, 0.58, 1],
  smooth: [0.25, 0.1, 0.25, 1],
  backOut: [0.34, 1.56, 0.64, 1],
  expoOut: [0.16, 1, 0.3, 1],
  expoIn: [0.7, 0, 0.84, 0],
}

const bezierCache = new Map()

export function ease(kind, x) {
  if (kind === 'hold') return 0
  const pts = Array.isArray(kind) ? kind : EASES[kind ?? 'linear'] ?? EASES.linear
  const key = pts.join(',')
  let fn = bezierCache.get(key)
  if (!fn) {
    fn = cubicBezier(pts[0], pts[1], pts[2], pts[3])
    bezierCache.set(key, fn)
  }

  return fn(x)
}

export function baseValue(p, c, prop) {
  switch (prop) {
    case 'x': return c.x ?? p.width / 2
    case 'y': return c.y ?? p.height / 2
    case 'scale': return c.scale ?? 1
    case 'scaleX': return c.scaleX ?? 1
    case 'scaleY': return c.scaleY ?? 1
    case 'rotation': return c.rotation ?? 0
    case 'opacity': return c.opacity ?? 1
    case 'volume': return c.volume ?? 0
    case 'pan': return c.pan ?? 0
    case 'blur': return c.blurAmount ?? 0
    case 'anchorX': return c.anchorX ?? 0
    case 'anchorY': return c.anchorY ?? 0
    default: {
      // Dotted paths reach nested values and masks or nodes identified by id.
      if (prop.includes('.')) {
        const parts = prop.split('.')
        let v = c
        let start = 0
        let fallback = 0
        if (parts[0] === 'mask' || parts[0] === 'node') {
          const list = parts[0] === 'mask' ? c.masks : c.nodes?.list
          v = list?.find(item => item.id === parts[1])
          start = 2
          if (parts[0] === 'node' && v?.window && parts[2] === 'window' && parts.length === 4) {
            fallback = { x: 0.5, y: 0.5, w: 0.5, h: 0.5, softness: 0.15, rotation: 0 }[parts[3]] ?? 0
          }
        }
        for (let i = start; i < parts.length && v != null; i++) v = v[parts[i]]

        return typeof v === 'number' ? v : fallback
      }

      return c[prop] ?? 0
    }
  }
}

export function sortedKeys(keys) {
  return [...(keys ?? [])].sort((a, b) => a[0] - b[0])
}

/** An animated property's value at clip-local seconds, keyframes first, then its expression. */
export function valueAt(p, c, prop, local) {
  const keyed = keyedValueAt(p, c, prop, local)
  const src = c.expr?.[prop]
  if (!src) return keyed
  try {
    return evalExpr(src, {
      time: local,
      value: keyed,
      fps: p.fps,
      index: 1,
      width: p.width,
      height: p.height,
      seed: hashId(c.id),
      keys: sortedKeys(c.anim?.[prop]),
      valueAtTime: t => keyedValueAt(p, c, prop, t),
      layer: name => layerValues(p, name, local + c.start),
    })
  } catch {
    return keyed
  }
}

function hashId(id) {
  let h = 0
  for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) | 0

  return Math.abs(h % 10000)
}

/** Another layer's transform values at timeline time t, for expressions (`layer("Logo").x`). */
function layerValues(p, name, t) {
  const c = p.tracks.flatMap(tr => tr.clips).find(x => x.label === name || x.id === name || x.title?.text === name)
  if (!c) return {}
  const local = t - c.start
  const out = {}
  for (const prop of ['x', 'y', 'scale', 'scaleX', 'scaleY', 'rotation', 'opacity', 'anchorX', 'anchorY']) out[prop] = keyedValueAt(p, c, prop, local)

  return out
}

function keyedValueAt(p, c, prop, local) {
  const keys = sortedKeys(c.anim?.[prop])
  if (keys.length === 0) return baseValue(p, c, prop)
  if (local <= keys[0][0]) return keys[0][1]
  for (let i = 0; i < keys.length - 1; i++) {
    const a = keys[i]
    const b = keys[i + 1]
    if (local < b[0]) {
      const span = b[0] - a[0]

      return span <= 0 ? b[1] : a[1] + (b[1] - a[1]) * ease(a[2], (local - a[0]) / span)
    }
  }

  return keys[keys.length - 1][1]
}

/** Effective opacity including fades. */
export function opacityAt(p, c, local) {
  let o = valueAt(p, c, 'opacity', local)
  if (c.fadeIn && local < c.fadeIn) o *= Math.max(0, local / c.fadeIn)
  if (c.fadeOut && local > c.dur - c.fadeOut) o *= Math.max(0, (c.dur - local) / c.fadeOut)

  return Math.max(0, Math.min(1, o))
}

/** Linear gain for an audio clip at clip-local seconds (volume dB, fades). */
export function gainAt(p, c, local) {
  // An expression or keyframe can ask for any volume, and 10 ** (dB / 20) of a large one is
  // Infinity, which a mix cannot use. The limits are the ones track and master volume have.
  const db = valueAt(p, c, 'volume', local)
  let g = 10 ** ((typeof db !== 'number' || Number.isNaN(db) ? 0 : Math.max(-120, Math.min(48, db))) / 20)
  if (c.fadeIn && local < c.fadeIn) g *= Math.max(0, local / c.fadeIn)
  if (c.fadeOut && local > c.dur - c.fadeOut) g *= Math.max(0, (c.dur - local) / c.fadeOut)

  return g
}

// ---------------------------------------------------------------- ids

function nextId(p, prefix, reserved = []) {
  let max = 0
  const scan = id => {
    if (typeof id === 'string' && id.startsWith(prefix)) {
      // parseInt, so the linked sound of c1 (c1a) also reserves 1 and a later clip cannot reuse it.
      const n = Number.parseInt(id.slice(prefix.length), 10)
      if (Number.isFinite(n)) max = Math.max(max, n)
    }
  }
  for (const id of reserved) scan(id)
  const tracks = [...(p.__rootTracks ?? p.tracks), ...Object.values(p.comps ?? {}).flatMap(k => k.tracks ?? [])]
  for (const t of tracks) {
    for (const c of t.clips) {
      scan(c.id)
      for (const m of c.masks ?? []) scan(m.id)
      for (const n of c.nodes?.list ?? []) scan(n.id)
    }
  }
  for (const m of [...(p.__rootMarkers ?? p.markers), ...p.markers, ...Object.values(p.comps ?? {}).flatMap(k => k.markers ?? [])]) scan(m.id)
  for (const k of Object.keys(p.comps ?? {})) scan(k)

  return `${prefix}${max + 1}`
}

function sortTrack(track) {
  track.clips.sort((a, b) => a.start - b.start)
}

// A reversed media clip reads source second in + (dur - local) * speed, so its right edge owns `in`.
// A reversed composition still advances in + local * speed and mirrors the result (compTime in
// render-plan.js), so edits keep the forward rule for it.
const backward = c => Boolean(c.reverse) && c.kind !== 'comp'
// A freeze frame shows one source frame (`freeze`) for as long as it lasts, so its length is not
// bounded by its media and edge edits leave its source time alone.
const timed = c => c.in !== undefined && c.freeze === undefined

function sourceLength(p, c) {
  if (c.kind === 'comp') return compDuration(p.comps?.[c.comp])
  if (c.kind !== 'video' && c.kind !== 'audio' || c.freeze !== undefined) return Infinity

  return (c.src && p.assets[c.src]?.duration) || Infinity
}

const UNSAFE_MERGE_KEYS = new Set(['__proto__', 'prototype', 'constructor'])

function sanitizeClone(value) {
  if (Array.isArray(value)) return value.map(sanitizeClone)
  if (value && typeof value === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(value)) {
      if (UNSAFE_MERGE_KEYS.has(k)) continue
      out[k] = sanitizeClone(v)
    }
    return out
  }
  return value
}

function deepMerge(target, set) {
  for (const [key, value] of Object.entries(set)) {
    if (key === 'id' || UNSAFE_MERGE_KEYS.has(key)) continue
    const current = Object.hasOwn(target, key) ? target[key] : undefined
    if (value === null) delete target[key]
    else if (current && typeof current === 'object' && !Array.isArray(current) && value && typeof value === 'object' && !Array.isArray(value)) {
      deepMerge(current, value)
    } else target[key] = sanitizeClone(value)
  }
}

/** What a deepMerge of `set` into `target` changes, one entry per setting: "style.size 52 to 104". */
function settingChanges(target, set, prefix = '') {
  const shown = value => typeof value === 'string' ? (value.length > 24 ? `${value.slice(0, 21)}...` : value) : String(value)
  const plain = value => value === null || ['string', 'number', 'boolean'].includes(typeof value)
  const out = []
  for (const [key, value] of Object.entries(set)) {
    if (key === 'id' || UNSAFE_MERGE_KEYS.has(key)) continue
    const current = target && Object.hasOwn(target, key) ? target[key] : undefined, name = `${prefix}${key}`
    if (value && typeof value === 'object' && !Array.isArray(value) && (current === undefined || current && typeof current === 'object' && !Array.isArray(current))) out.push(...settingChanges(current ?? {}, value, `${name}.`))
    else if (value === null) out.push(current === undefined ? `${name} (unchanged)` : `${name} removed`)
    else if (!plain(value) || current !== undefined && !plain(current)) out.push(name)
    else if (current === value) out.push(`${name} (unchanged)`)
    else out.push(current === undefined ? `${name} set to ${shown(value)}` : `${name} ${shown(current)} to ${shown(value)}`)
  }
  return out
}

// A layer whose parent or explicit track-matte source is deleted already renders without it.
// Its reference must go too: the deleted clip's id is free again, and the next clip made would
// take it and silently hijack the parent or track matte. Orphaned single-member link ids are
// cleared as well so surviving clips are not left with dangling link tags.
function unparentFrom(p, gone) {
  const goneSet = new Set(gone)
  const ids = new Set([...goneSet].map(c => c.id))
  if (!ids.size) return
  const tracks = new Set([...p.tracks, ...(p.__rootTracks ?? []), ...Object.values(p.comps ?? {}).flatMap(k => k.tracks ?? [])])
  for (const t of tracks) for (const c of t.clips) if (ids.has(c.parent)) { delete c.parent; delete c.parentRef }
  // Track mattes and A/V links are scoped to the active timeline/composition, so deleting a clip
  // inside a composition never mutates main-timeline clips that happen to reuse the same id.
  const linkCounts = new Map()
  for (const t of p.tracks) {
    for (const c of t.clips) {
      if (goneSet.has(c)) continue
      if (c.matte?.source && ids.has(c.matte.source)) delete c.matte
      if (c.link) linkCounts.set(c.link, (linkCounts.get(c.link) ?? 0) + 1)
    }
  }
  for (const t of p.tracks) {
    if (t.locked) continue
    for (const c of t.clips) if (!goneSet.has(c) && c.link && linkCounts.get(c.link) === 1) delete c.link
  }
}

const UNSAFE_PROP_PARTS = new Set(['__proto__', 'constructor', 'prototype'])

function checkPropName(prop, where = 'prop') {
  if (typeof prop !== 'string' || !prop.length) throw new Error(`${where} must be a non-empty property name`)
  if (prop.split('.').some(part => !part || UNSAFE_PROP_PARTS.has(part))) throw new Error(`invalid ${where} "${prop}"`)
}

function checkMatteSource(p, clip, source) {
  if (typeof source !== 'string') throw new Error('matte.source must be a clip id')
  if (!source) return
  if (source === clip.id) throw new Error('a clip cannot use itself as a matte')
  const byId = new Map(p.tracks.flatMap(t => t.clips).map(c => [c.id, c]))
  for (let cur = byId.get(source), n = 0; cur; cur = cur.matte?.source ? byId.get(cur.matte.source) : null, n++) {
    if (cur.id === clip.id || n > 64) throw new Error('matte source would make a loop')
  }
}

function uniqueLinkId(p, preferred, ignoreClips = new Set()) {
  const used = new Set()
  const tracks = new Set([...p.tracks, ...(p.__rootTracks ?? []), ...Object.values(p.comps ?? {}).flatMap(k => k.tracks ?? [])])
  for (const t of tracks) for (const c of t.clips) if (c.link && !ignoreClips.has(c)) used.add(c.link)
  if (!used.has(preferred)) return preferred
  let n = 1
  // An insert can allocate both an incoming group and a split tail before
  // either is on a track. Keep their distinct clip IDs in the fallback too.
  while (used.has(`${preferred}_${n}`)) n++
  return `${preferred}_${n}`
}

/**
 * Verifies structural invariants of a project (inspired by NLE document validators):
 * unique track/clip/marker IDs, positive finite durations & speeds, finite non-negative times &
 * fades, finite keyframes, and acyclic compositions, parent chains, matte chains and node graphs.
 */
export function validateProjectInvariants(project) {
  if (!project || typeof project !== 'object' || Array.isArray(project)) throw new Error('Project must be a JSON object.')
  for (const key of ['width', 'height', 'fps', 'sampleRate']) {
    if (project[key] !== undefined && (!Number.isFinite(project[key]) || project[key] <= 0)) throw new Error(`Invalid project ${key}.`)
  }
  const VALID_TRACK_KINDS = new Set(['video', 'audio', 'caption'])
  const clipIds = new Set()
  const checkScope = (tracks, markers, scopeName) => {
    if (!Array.isArray(tracks)) throw new Error(`Invalid tracks in ${scopeName}.`)
    const trackIds = new Set()
    const scopeClips = new Map()
    for (const track of tracks) {
      if (!track || typeof track !== 'object' || Array.isArray(track)) throw new Error(`Invalid track in ${scopeName}.`)
      if (typeof track.id !== 'string' || !track.id) throw new Error(`Track missing id in ${scopeName}.`)
      if (trackIds.has(track.id)) throw new Error(`Duplicate track id ${track.id} in ${scopeName}.`)
      trackIds.add(track.id)
      if (track.kind !== undefined && !VALID_TRACK_KINDS.has(track.kind)) throw new Error(`Invalid track kind "${track.kind}" on ${track.id}.`)
      if (!Array.isArray(track.clips)) throw new Error(`Track ${track.id} clips must be an array.`)
      for (const clip of track.clips) {
        if (!clip || typeof clip !== 'object' || Array.isArray(clip)) throw new Error(`Invalid clip on ${track.id}.`)
        if (typeof clip.id !== 'string' || !clip.id) throw new Error(`Clip missing id on ${track.id}.`)
        if (scopeClips.has(clip.id)) throw new Error(`Duplicate clip id ${clip.id} in ${scopeName}.`)
        clipIds.add(clip.id)
        scopeClips.set(clip.id, clip)
        if (!Number.isFinite(clip.start) || clip.start < 0) throw new Error(`Invalid clip start on ${clip.id}.`)
        if (!Number.isFinite(clip.dur) || clip.dur <= 0) throw new Error(`Invalid clip dur on ${clip.id}.`)
        if (clip.in !== undefined && (!Number.isFinite(clip.in) || clip.in < 0)) throw new Error(`Invalid clip in on ${clip.id}.`)
        if (clip.speed !== undefined && (!Number.isFinite(clip.speed) || clip.speed <= 0)) throw new Error(`Invalid clip speed on ${clip.id}.`)
        for (const f of ['fadeIn', 'fadeOut']) {
          if (clip[f] !== undefined && (!Number.isFinite(clip[f]) || clip[f] < 0)) throw new Error(`Invalid clip ${f} on ${clip.id}.`)
        }
        if (clip.anim && typeof clip.anim === 'object') {
          for (const [prop, keys] of Object.entries(clip.anim)) {
            checkPropName(prop, `${clip.id}.anim`)
            if (!Array.isArray(keys)) throw new Error(`Invalid keyframes on ${clip.id}.${prop}.`)
            for (const k of keys) {
              if (!Array.isArray(k) || !Number.isFinite(k[0]) || !Number.isFinite(k[1])) throw new Error(`Invalid keyframe on ${clip.id}.${prop}.`)
            }
          }
        }
        if (clip.nodes) {
          if (typeof clip.nodes !== 'object' || Array.isArray(clip.nodes) || !Array.isArray(clip.nodes.list) || !Array.isArray(clip.nodes.links)) throw new Error(`Invalid nodes on ${clip.id}.`)
          nodeOrder(clip.nodes)
        }
      }
    }
    for (const clip of scopeClips.values()) {
      if (clip.matte?.source) {
        if (clip.matte.source === clip.id) throw new Error(`Clip ${clip.id} cannot matte itself.`)
        const visited = new Set([clip.id])
        for (let cur = scopeClips.get(clip.matte.source); cur; cur = cur.matte?.source ? scopeClips.get(cur.matte.source) : null) {
          if (visited.has(cur.id)) throw new Error(`Matte cycle detected at ${clip.id}.`)
          visited.add(cur.id)
        }
      }
    }
    if (markers !== undefined) {
      if (!Array.isArray(markers)) throw new Error(`Invalid markers in ${scopeName}.`)
      const markerIds = new Set()
      for (const m of markers) {
        if (!m || typeof m !== 'object' || !Number.isFinite(m.t) || m.t < 0) throw new Error(`Invalid marker in ${scopeName}.`)
        if (typeof m.id === 'string' && m.id) {
          if (markerIds.has(m.id)) throw new Error(`Duplicate marker id ${m.id} in ${scopeName}.`)
          markerIds.add(m.id)
        }
      }
    }
    return scopeClips
  }
  const allById = new Map()
  for (const [id, c] of checkScope(project.tracks ?? [], project.markers, 'main')) allById.set(id, c)
  for (const [compId, comp] of Object.entries(project.comps ?? {})) {
    if (!comp || typeof comp !== 'object' || Array.isArray(comp)) throw new Error(`Invalid composition ${compId}.`)
    for (const key of ['width', 'height', 'fps', 'duration']) {
      if (comp[key] !== undefined && (!Number.isFinite(comp[key]) || comp[key] <= 0)) throw new Error(`Invalid composition ${compId}.${key}.`)
    }
    for (const [id, c] of checkScope(comp.tracks ?? [], comp.markers, `comp ${compId}`)) allById.set(id, c)
    for (const t of comp.tracks ?? []) {
      for (const c of t.clips ?? []) {
        if (c.kind === 'comp' && c.comp && compContains(project, c.comp, compId)) throw new Error(`Circular composition reference involving ${compId}.`)
      }
    }
  }
  for (const clip of allById.values()) {
    if (!clip.parent) continue
    const visited = new Set([clip.id])
    for (let cur = allById.get(clip.parent); cur; cur = cur.parent ? allById.get(cur.parent) : null) {
      if (visited.has(cur.id)) throw new Error(`Parent cycle detected at ${clip.id}.`)
      visited.add(cur.id)
    }
  }
  return true
}

// A deleted mask or node gives up its keyframes and expressions. Its id is free again, and the
// next mask or node added to the clip takes it, so anything left under the old prefix would
// animate the new one.
function dropAnimated(c, prefixes) {
  for (const field of ['anim', 'expr']) {
    if (!c[field]) continue
    for (const prop of Object.keys(c[field])) if (prefixes.some(prefix => prop.startsWith(prefix))) delete c[field][prop]
    if (!Object.keys(c[field]).length) delete c[field]
  }
}

function shiftKeys(c, delta) {
  if (c.words) c.words = c.words.map(w => ({ ...w, t: round(w.t + delta), end: round(w.end + delta) }))
  if (!c.anim) return
  for (const prop of Object.keys(c.anim)) c.anim[prop] = c.anim[prop].map(([t, v, e]) => (e === undefined ? [round(t + delta), v] : [round(t + delta), v, e]))
}

// A freeze frame is a silent still of one frame, so it leaves out the clip's timing, link, edges,
// spoken words and sound settings. It keeps everything that draws the picture.
const FREEZE_DROPS = ['id', 'start', 'dur', 'in', 'speed', 'reverse', 'freeze', 'timeMap', 'link', 'fadeIn', 'fadeOut', 'transitionIn',
  'words', 'volume', 'pan', 'eq', 'fx', 'mute', 'audioDetached', 'audioCleanup', 'role', 'anim', 'expr']

/**
 * The look of clip `c` at clip-local time `local`, for a freeze frame of it. Keyframes and
 * expressions are evaluated there and held as one key each, so the hold does not replay the
 * clip's animation from its own start. A parented hold stays parented: the clip's own time stops,
 * and its parent, another layer, keeps moving it as before.
 */
function freezeLook(p, c, local) {
  const look = structuredClone(c)
  for (const field of FREEZE_DROPS) delete look[field]
  const anim = {}
  for (const prop of new Set([...Object.keys(c.anim ?? {}), ...Object.keys(c.expr ?? {})])) {
    if (prop !== 'volume' && prop !== 'pan') anim[prop] = [[0, valueAt(p, c, prop, local)]]
  }
  if (Object.keys(anim).length) look.anim = anim
  return look
}

// A word stays in a shortened caption when enough of it is left to read as spoken: a frame and a
// half, or at least half of the word when the word is shorter than three frames. A cut that lands
// a frame inside a word (frame snapping makes that common) no longer keeps the whole word, and a
// split through a short word still keeps it on the side that holds most of it.
function boundCaptionWords(c, fps = 30) {
  if (c.kind !== 'caption' || !Array.isArray(c.words)) return
  const ranges = captionWordRanges(c)
  // Times are stored to four decimals, so the comparison allows for that rounding.
  const enough = word => Math.min(c.dur, word.end) - Math.max(0, word.t) >= Math.min(1.5 / fps, (word.end - word.t) / 2) - 2e-4
  const keep = c.words.map((word, index) => ({ word, range: ranges[index] })).filter(({ word }) => word.end > 0 && word.t < c.dur && enough(word))
  const first = keep[0]?.range, last = keep.at(-1)?.range
  c.text = first && last ? String(c.text ?? '').slice(first.start, last.end) : keep.map(({ word }) => word.text).join(' ')
  c.words = keep.map(({ word }) => ({ ...word, t: round(Math.max(0, word.t)), end: round(Math.min(c.dur, word.end)) }))
}

function correctCaptionWords(c, set) {
  if (c.kind !== 'caption' || !Array.isArray(c.words) || !Object.hasOwn(set, 'text') || Object.hasOwn(set, 'words')) return
  const tokens = String(c.text ?? '').trim().match(/\S+/gu) ?? []
  if (tokens.length === c.words.length) c.words = c.words.map((word, index) => ({ ...word, text: tokens[index] }))
  else delete c.words
}

/**
 * Clears [from, to) on a track: trims, splits or removes what is there.
 * `split` is shared by every clearRange of one op: `reserved` holds ids of clips the op is
 * about to add, and `links` gives the tails of one split link group their own shared link.
 *
 * A part of a clip that would be kept but is shorter than half a frame is not kept: no frame can
 * show it and the timeline cannot draw it. A kept part that starts at `to` stores it to 5 decimals,
 * as clip starts are, so a range end such as start + length leaves no float noise in the project.
 */
function clearRange(p, track, from, to, created, split = { reserved: [], links: new Map() }) {
  const tiny = halfFrame(p)
  const out = []
  for (const c of track.clips) {
    const end = clipEnd(c)
    if (end <= from + 1e-9 || c.start >= to - 1e-9) {
      out.push(c)
      continue
    }
    const head = c.start < from ? from - c.start : 0, rest = end > to ? end - to : 0
    const keepHead = head >= tiny && head > 0, keepTail = rest >= tiny && rest > 0
    if (keepHead && keepTail) {
      const tail = structuredClone(c)
      tail.id = nextId(p, 'c', [...split.reserved, ...out.map(x => x.id)])
      split.reserved.push(tail.id)
      if (c.link) {
        if (!split.links.has(c.link)) split.links.set(c.link, uniqueLinkId(p, `L${tail.id}`))
        tail.link = split.links.get(c.link)
      }
      const cut = to - c.start
      tail.start = snapStart(to, p.fps)
      tail.dur = round(Math.max(1e-5, snapEdge(end, p.fps) - tail.start), 5)
      if (timed(c) && backward(c)) c.in = round(c.in + (end - from) * (c.speed ?? 1))
      else if (timed(tail)) tail.in = round((c.in ?? 0) + cut * (c.speed ?? 1))
      shiftKeys(tail, -cut)
      delete tail.fadeIn
      delete tail.transitionIn
      c.dur = round(Math.max(1e-5, snapEdge(from, p.fps) - c.start), 5)
      boundCaptionWords(c, p.fps)
      boundCaptionWords(tail, p.fps)
      delete c.fadeOut
      out.push(c, tail)
      created?.push(tail.id)
      continue
    }
    if (keepHead) {
      if (timed(c) && backward(c)) c.in = round(c.in + (end - from) * (c.speed ?? 1))
      c.dur = round(Math.max(1e-5, snapEdge(from, p.fps) - c.start), 5)
      boundCaptionWords(c, p.fps)
      out.push(c)
      continue
    }
    if (keepTail) {
      // The clip keeps its id, as it does when it starts exactly on the range.
      const cut = to - c.start
      if (timed(c) && !backward(c)) c.in = round((c.in ?? 0) + cut * (c.speed ?? 1))
      shiftKeys(c, -cut)
      c.start = snapStart(to, p.fps)
      c.dur = round(Math.max(1e-5, snapEdge(end, p.fps) - c.start), 5)
      boundCaptionWords(c, p.fps)
      out.push(c)
    }
  }
  unparentFrom(p, track.clips.filter(c => !out.includes(c)))
  track.clips = out
  sortTrack(track)
}

// Clip starts keep 5 decimals (and legacy projects may have 4-decimal edges), so a clip that starts
// within 0.0001 s before a ripple point counts as after it and moves with the ripple.
const AFTER_EPS = 1e-4

function shiftAfter(track, from, delta, except, fps) {
  for (const c of track.clips) if (c !== except && c.start >= from - AFTER_EPS) setClipStart(c, c.start + delta, fps)
}

/**
 * Applies ripple shifts as one edit. Each plan moves the clips on its track that start at or after
 * `from` by `delta`, measured before any clip moves. Unless `unlinked`, a moved clip's linked
 * partners on unlocked tracks that did not move yet move by the same amount, so later picture and
 * sound stay in sync when a clip without sound, or only one side of a link, ripples. That covers
 * partners on a rippled track that start before its `from`, such as the sound of a J cut that
 * leads into the deleted span. A partner never moves before 0, so it can lose sync there.
 */
function rippleTracks(p, plans, unlinked = false) {
  const except = new Set(plans.map(plan => plan.except).filter(Boolean))
  const shift = new Map()
  for (const { track, from, delta, except } of plans) {
    if (!delta) continue
    for (const c of track.clips) if (c !== except && c.start >= from - AFTER_EPS) shift.set(c, (shift.get(c) ?? 0) + delta)
  }
  if (!shift.size) return
  if (!unlinked) {
    const groups = new Map()
    for (const x of allClips(p)) if (x.clip.link) groups.set(x.clip.link, [...(groups.get(x.clip.link) ?? []), x])
    for (const [c, delta] of [...shift]) {
      for (const l of c.link ? groups.get(c.link) ?? [] : []) {
        if (l.clip !== c && !l.track.locked && !except.has(l.clip) && !shift.has(l.clip)) shift.set(l.clip, delta)
      }
    }
  }
  for (const [c, delta] of shift) setClipStart(c, c.start + delta, p.fps)
  for (const t of p.tracks) sortTrack(t)
}

/** Merges [start, end] spans that touch or overlap. */
function mergeSpans(spans) {
  const merged = []
  for (const [s, e] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1)
    if (last && s <= last[1] + 1e-6) last[1] = Math.max(last[1], e)
    else merged.push([s, e])
  }
  return merged
}

const halfFrame = p => p.fps > 0 ? 0.5 / p.fps : 0
// Frame-grid helpers: edges on the grid keep the 5-decimal frame time round(k / fps, 5) so
// repeated edits never accumulate 4-decimal rounding drift, while genuine off-grid edges (such as
// 100 frames at 3x) and legacy 4-decimal clip edges keep 5-decimal precision without introducing
// holes against untouched neighbours. 2e-5 s covers sums/differences of two 5-decimal frame times
// (max 1e-5 s) while staying below legacy 4-decimal offsets (3.3e-5 s and up).
const onFrameGrid = (t, fps, eps = 2e-5) => Number.isFinite(fps) && fps > 0 && Math.abs(t - Math.round(t * fps) / fps) <= eps
const snapEdge = (t, fps, eps = 2e-5) => (onFrameGrid(t, fps, eps) ? snapToFrame(t, fps) : round(t, 5))
const snapStart = (t, fps) => snapEdge(Math.max(0, t), fps)
const spanDur = (start, dur, fps) => {
  const f0 = Math.round(start * fps)
  const frames = Math.max(1, Math.round(dur * fps))
  return round(snapToFrame((f0 + frames) / fps, fps) - start, 5)
}
function setClipStart(clip, nextStart, fps) {
  const frames = onFrameGrid(clip.start, fps) && onFrameGrid(clipEnd(clip), fps)
    ? Math.round(clipEnd(clip) * fps) - Math.round(clip.start * fps)
    : null
  clip.start = snapStart(nextStart, fps)
  if (frames != null && frames >= 1 && onFrameGrid(clip.start, fps)) {
    const startFrame = Math.round(clip.start * fps)
    clip.dur = round(snapToFrame((startFrame + frames) / fps, fps) - clip.start, 5)
  }
}
// A generated clip (color, adjustment) starts at or after 0 and lasts at least one frame.
// null counts as not given: tool calls send it for optional fields.
const creationStart = (start, fps) => {
  if (start != null && !Number.isFinite(start)) throw new Error('start must be a finite time')
  return snapToFrame(Math.max(0, start ?? 0), fps)
}
const creationDur = (start, dur, fallback, fps) => {
  if (dur != null && !Number.isFinite(dur)) throw new Error('dur must be a finite length')
  return spanDur(start, Math.max(1 / fps, dur ?? fallback), fps)
}
/** "a video", "an audio", "an image": a kind with its article, for messages. */
const kindName = kind => `${/^[aeiou]/.test(kind) ? 'an' : 'a'} ${kind}`
/** A number the op cannot work without. A missing one would be saved as NaN. */
const needNumber = (value, message) => {
  if (!Number.isFinite(value)) throw new Error(message)
  return value
}
// The first frame at or after t. A clip can end between frames (100 frames at 3x end a third of
// a frame past frame 33), and the clip placed after it starts on the next frame, not on the one
// the earlier clip still covers. Clip times keep 4 decimals, so a time within 0.0001 s of a frame is on it.
const frameAtOrAfter = (t, fps) => round(Math.max(0, Math.ceil((t - 1e-4) * fps)) / fps, 5)

/**
 * A range edge that falls less than half a frame inside a clip is moved onto that clip's edge.
 * Clip times are rounded to 0.0001 s and range edges to the frame, so a range that starts on a
 * clip's first frame can begin 0.00007 s after the clip starts. Cutting there would leave a part
 * no frame shows, and closing the range would leave a hole of that length beside it.
 */
function rangeOnClipEdges(p, track, from, to) {
  const tiny = halfFrame(p)
  let start = from, end = to
  for (const c of track.clips) {
    const last = clipEnd(c)
    if (c.start < from && last > from && from - c.start < tiny) start = c.start
    if (last > to && c.start < to && last - to < tiny) end = last
  }
  // A range of no length stays one, on the clip edge beside it.
  if (!(to > from)) return start < from ? [start, start] : [end, end]
  return [start, end]
}

// Edge edits (trim, roll, slide) move clip edges by a delta d in timeline seconds. Bounds keep
// every moved clip at least a frame long, inside its media, and off the clips it does not move with.
// A ripple edit moves the clips after it out of the way, so `neighbours: false` leaves out the clips
// around it and keeps only the length and media bounds.
const EDGE_EPS = 1e-3

function edgeBounds(p, track, clip, edge, moving, minDur, neighbours = true) {
  const speed = clip.speed ?? 1
  const len = sourceLength(p, clip)
  let lo = -Infinity, hi = Infinity
  if (edge === 'right') {
    lo = minDur - clip.dur
    if (timed(clip) && backward(clip)) hi = Math.min(hi, clip.in / speed)
    else if (timed(clip) && Number.isFinite(len)) hi = Math.min(hi, (len - clip.in) / speed - clip.dur)
    if (!neighbours) return [lo, hi]
    const next = track.clips.filter(c => c !== clip && !moving.has(c) && c.start >= clipEnd(clip) - EDGE_EPS).reduce((m, c) => Math.min(m, c.start), Infinity)
    hi = Math.min(hi, next - clipEnd(clip))
  } else {
    hi = clip.dur - minDur
    if (timed(clip) && backward(clip)) { if (Number.isFinite(len)) lo = Math.max(lo, -((len - clip.in) / speed - clip.dur)) }
    else if (timed(clip)) lo = Math.max(lo, -clip.in / speed)
    if (!neighbours) return [lo, hi]
    const prev = track.clips.filter(c => c !== clip && !moving.has(c) && clipEnd(c) <= clip.start + EDGE_EPS).reduce((m, c) => Math.max(m, clipEnd(c)), 0)
    lo = Math.max(lo, prev - clip.start)
  }

  return [lo, hi]
}

function moveBounds(track, clip, moving) {
  const prev = track.clips.filter(c => c !== clip && !moving.has(c) && clipEnd(c) <= clip.start + EDGE_EPS).reduce((m, c) => Math.max(m, clipEnd(c)), 0)
  const next = track.clips.filter(c => c !== clip && !moving.has(c) && c.start >= clipEnd(clip) - EDGE_EPS).reduce((m, c) => Math.min(m, c.start), Infinity)

  return [prev - clip.start, next - clipEnd(clip)]
}

function moveEdge(clip, edge, d, fps) {
  // A reversed media clip reads its source from the end, so its right edge owns `in`.
  if (edge === 'right') {
    if (timed(clip) && backward(clip)) clip.in = round(clip.in - d * (clip.speed ?? 1))
    const nextEnd = snapEdge(clipEnd(clip) + d, fps)
    clip.dur = round(Math.max(1e-5, nextEnd - clip.start), 5)
  } else {
    if (timed(clip) && !backward(clip)) clip.in = round(clip.in + d * (clip.speed ?? 1))
    shiftKeys(clip, -d)
    const end = clipEnd(clip)
    clip.start = snapStart(clip.start + d, fps)
    clip.dur = round(Math.max(1e-5, snapEdge(end, fps) - clip.start), 5)
  }
  boundCaptionWords(clip, fps)
}

/** The delta clamped to every [lo, hi]; no change when the bounds leave no room. */
function clampDelta(d, bounds) {
  const lo = Math.max(...bounds.map(b => b[0]))
  const hi = Math.min(...bounds.map(b => b[1]))
  if (lo > hi + 1e-9) return 0

  return Math.max(lo, Math.min(hi, d))
}

function linkedOf(p, c) {
  if (!c.link) return []

  return allClips(p).filter(x => x.clip !== c && x.clip.link === c.link)
}

// Join only removes a cut. Recreate the expected tail with the same local-time
// shift as blade, so a changed grade, gain or animation can never disappear.
function checkJoin(track, a, b) {
  if (track.locked) throw new Error(`track ${track.id} is locked`)
  const index = track.clips.indexOf(a)
  if (index < 0 || !b || track.clips[index + 1] !== b) throw new Error('join needs neighboring clips on the same track')
  if (a === b) throw new Error('join needs two distinct clips')
  if (a.kind !== b.kind) throw new Error('join requires two clips of the same kind and source')
  if (a.kind === 'comp') {
    if (!a.comp || a.comp !== b.comp) throw new Error('join requires two clips referencing the same composition')
  } else if (['video', 'audio', 'image'].includes(a.kind)) {
    if (!a.src || a.src !== b.src) throw new Error('join requires two clips of the same kind and source')
  } else {
    throw new Error(`cannot join ${a.kind} clips`)
  }
  if (a.freeze !== undefined || b.freeze !== undefined) throw new Error('cannot join frozen clips')
  const speed = a.speed ?? 1
  if (Math.abs((b.speed ?? 1) - speed) > 1e-6 || Boolean(a.reverse) !== Boolean(b.reverse)) throw new Error('join requires matching speed and direction')
  const tol = 1e-4
  if (Math.abs(clipEnd(a) - b.start) > tol) throw new Error('clips must be adjacent on the track to join')
  if (a.kind !== 'image') {
    const expectedIn = backward(a)
      ? (b.in ?? 0) + b.dur * speed
      : (a.in ?? 0) + a.dur * speed
    const actualIn = backward(a) ? (a.in ?? 0) : (b.in ?? 0)
    if (Math.abs(expectedIn - actualIn) > tol * speed + 1e-4) throw new Error('clips are not contiguous in their source media')
  }
  if (a.fadeOut || b.fadeIn || b.transitionIn || a.timeMap || b.timeMap || a.expr || b.expr) throw new Error('cannot join across fades, transitions, time maps or expressions')
  const settings = clip => {
    const copy = { ...clip }
    for (const key of ['id', 'start', 'dur', 'in', 'link', 'speed', 'reverse', 'fadeIn', 'fadeOut', 'transitionIn']) delete copy[key]
    return copy
  }
  const expected = settings(a)
  if (expected.anim) expected.anim = { ...expected.anim }
  shiftKeys(expected, a.start - b.start)
  const actual = settings(b)
  const keys = new Set([...Object.keys(expected), ...Object.keys(actual)])
  for (const key of keys) {
    if (JSON.stringify(expected[key]) !== JSON.stringify(actual[key])) throw new Error(`cannot join clips with different ${key} settings`)
  }
}

// Validate every linked pair before changing any track. A missing or ambiguous
// partner requires an explicit unlinked edit.
function planJoin(p, track, a, b, unlinked) {
  checkJoin(track, a, b)
  const pairs = [{ track, a, b }]
  if (!unlinked && (a.link || b.link)) {
    const left = linkedOf(p, a), right = linkedOf(p, b)
    if (!a.link || !b.link || a.link === b.link || left.length !== right.length) throw new Error('join needs matching linked groups')
    const seen = new Set([track])
    for (const partner of left) {
      const matches = right.filter(other => other.track === partner.track)
      if (seen.has(partner.track) || matches.length !== 1) throw new Error('join needs one matching partner per track')
      seen.add(partner.track)
      checkJoin(partner.track, partner.clip, matches[0].clip)
      pairs.push({ track: partner.track, a: partner.clip, b: matches[0].clip })
    }
  }
  const removed = new Set(pairs.map(pair => pair.b.id))
  for (const t of p.tracks) for (const c of t.clips) {
    if (removed.has(c.parent) || removed.has(c.matte?.source)) throw new Error('cannot join a clip used as a parent or matte')
  }
  return pairs
}

export function canJoin(p, track, a, b, unlinked = false) {
  try { planJoin(p, track, a, b, unlinked); return true } catch { return false }
}

function assetKind(p, src) {
  const a = p.assets[src]
  if (!a) return 'video'
  if (!a.hasVideo) return 'audio'
  if (a.duration === undefined || a.still) return 'image'

  return 'video'
}

/** Creates the clip (and its linked audio when the source has sound) for an edit. */
function makeClips(p, op, at, trackId) {
  const minDur = 1 / p.fps
  const kind = op.kind ?? (op.src ? assetKind(p, op.src) : 'video')
  const asset = op.src ? p.assets[op.src] : undefined
  for (const k of ['in', 'out', 'dur']) if (op[k] != null && !Number.isFinite(op[k])) throw new Error(`${k} must be a finite ${k === 'dur' ? 'length' : 'time'}`)
  const inPoint = Math.max(0, op.in ?? 0)
  const available = kind === 'image' ? Infinity : asset?.duration ? (asset.duration - inPoint) / (op.set?.speed ?? 1) : 5
  const requested = op.dur ?? (op.out != null ? op.out - inPoint : kind === 'image' ? 5 : available)
  const dur = Math.max(minDur, Math.min(requested, available))
  const id = nextId(p, 'c')
  const start = snapToFrame(at, p.fps)
  const f0 = Math.round(start * p.fps)
  const maxFrames = Number.isFinite(available) ? Math.max(1, Math.floor(available * p.fps + 1e-4)) : Infinity
  const frames = Math.min(maxFrames, Math.max(1, Math.round(dur * p.fps)))
  const clipDur = round(snapToFrame((f0 + frames) / p.fps, p.fps) - start, 5)
  const clip = { id, kind, src: op.src, start, dur: clipDur, ...(kind === 'video' || kind === 'audio' ? { in: inPoint } : {}), ...structuredClone(op.set ?? {}) }
  const clips = [{ clip, track: trackId }]
  if (kind === 'video' && asset?.hasAudio && op.audio !== false) {
    // The sound goes on the first unlocked audio track with room for it, so it never lands on top of
    // music already there. Insert and overwrite make their own room and keep the first track.
    const open = p.tracks.filter(t => t.kind === 'audio' && !t.locked)
    const room = t => !t.clips.some(c => c.start < clip.start + clip.dur - 1e-6 && clipEnd(c) > clip.start + 1e-6)
    const audioTrack = op.audioTrack ?? ((op.op === 'insert' || op.op === 'overwrite' ? undefined : open.find(room)) ?? open[0])?.id
    if (audioTrack) {
      const link = uniqueLinkId(p, `L${id}`)
      clip.link = link
      clip.audioDetached = true
      clips.push({ clip: { id: `${id}a`, kind: 'audio', src: op.src, start: clip.start, dur: clip.dur, in: inPoint, link, speed: clip.speed }, track: audioTrack })
    }
  }

  return clips
}

// Grade wheels are additive around 0 (render-grade.js): gain multiplies by 1 + gain, so
// DaVinci Resolve's neutral Gain 1.00 is 0 here. The Color page wheels keep a channel mean
// within ±0.8, so a gain mean of 0.95 or more, or any wheel value beyond ±2 (Resolve's Offset
// 25.00), is almost always a value typed in Resolve's units. Ops refuse it and say how to convert.
const GRADE_WHEELS = ['lift', 'gamma', 'gain', 'offset', 'shadowTint', 'highlightTint']

export function checkGradeInput(grade, where = 'grade') {
  if (!grade || typeof grade !== 'object') return
  for (const field of GRADE_WHEELS) {
    const value = grade[field]
    // A plain number for gamma is the v1 format (1 = neutral) and still renders as before.
    if (value == null || (field === 'gamma' && typeof value === 'number')) continue
    const parts = Array.isArray(value) ? value : [value]
    if (parts.some(v => typeof v !== 'number' || !Number.isFinite(v))) throw new Error(`${where}.${field} must be [r, g, b] numbers`)
    if (parts.some(v => Math.abs(v) > 2)) throw new Error(`${where}.${field} is an additive offset with neutral 0 and a useful range of about -1 to 1. Resolve values do not apply directly: Resolve Offset 25 is 0 here.`)
    const mean = parts.reduce((a, b) => a + b, 0) / parts.length
    if (field === 'gain' && mean >= 0.95) throw new Error(`${where}.gain multiplies by 1 + gain, so neutral is 0 (Resolve Gain 1.00 is 0 here, 1.10 is 0.1). Use exposure for changes of a stop or more.`)
  }
}

// ---------------------------------------------------------------- operations

/**
 * Applies ops to a copy of the project, all or nothing.
 * Returns { project, log, created }.
 */
export function applyOps(source, ops) {
  if (!Array.isArray(ops) || ops.some(o => o === null || typeof o !== 'object')) throw new Error('ops must be a list of edit objects')
  const p = migrate(structuredClone(source))
  const log = []
  const created = []
  const clipOf = id => {
    const track = p.tracks.find(t => t.clips.some(c => c.id === id))
    const found = track ? { track, clip: track.clips.find(c => c.id === id) } : null
    if (!found) throw new Error(`no clip ${id}`)
    if (found.track.locked) throw new Error(`track ${found.track.id} is locked`)

    return found
  }
  const withLinked = (id, fn, unlinked = false) => {
    const found = clipOf(id)
    fn(found)
    if (!unlinked) for (const other of linkedOf(p, found.clip)) if (!other.track.locked) fn(other)
  }

  // A batch that slides or rolls each linked clip itself (the native timeline plans one op per
  // linked clip) must not also carry the partners, or they would move twice.
  const explicitSlides = new Set(ops.filter(o => o.op === 'slide').map(o => o.id))
  const explicitRolls = new Set(ops.filter(o => o.op === 'roll').flatMap(o => [o.a, o.b]))
  // Clips a duplicate op already copied as a linked partner in this batch (Command-D with Linked
  // selection sends one duplicate per selected clip).
  const duplicated = new Set()

  for (const op of ops) {
    // Ops act on the main timeline, or on a composition named by `comp` (or the one
    // holding the clip they name). The scope swaps that composition's tracks and markers into p.
    const ownerId = op.id ?? op.ids?.[0] ?? op.a
    const scope = Object.hasOwn(op, 'comp') ? op.comp : (ownerId ? findClip(p, ownerId)?.comp : null) ?? null
    let saved = null
    if (scope) {
      const comp = p.comps[scope]
      if (!comp) throw new Error(`no composition ${scope}`)
      saved = { tracks: p.tracks, markers: p.markers, rootMarkers: p.__rootMarkers, width: p.width, height: p.height, fps: p.fps, comp }
      p.__rootTracks = p.tracks
      p.__rootMarkers = p.__rootMarkers ?? p.markers
      p.markers = comp.markers ?? []
      p.tracks = comp.tracks
      p.width = comp.width ?? p.width
      p.height = comp.height ?? p.height
      p.fps = comp.fps ?? p.fps
    }
    try {
      applyOne(op)
    } catch (error) {
      // In a batch the message alone does not say which op was refused. Hosts add an import op in
      // front for media they probed, so the count covers the ops the caller wrote.
      const written = ops.filter(o => o.op !== 'import')
      if (written.length > 1 && written.includes(op) && error instanceof Error) error.message += ` (op ${written.indexOf(op) + 1} of ${written.length}: ${op.op})`
      throw error
    } finally {
      if (saved) {
        saved.comp.tracks = p.tracks
        // An unmarked legacy composition stays unchanged until it receives a marker.
        if (Object.hasOwn(saved.comp, 'markers') || p.markers.length > 0) saved.comp.markers = p.markers
        p.markers = saved.markers
        p.tracks = saved.tracks
        p.width = saved.width
        p.height = saved.height
        p.fps = saved.fps
        delete p.__rootTracks
        if (saved.rootMarkers === undefined) delete p.__rootMarkers
        else p.__rootMarkers = saved.rootMarkers
      }
    }
  }

  return { project: p, log, created }

  function applyOne(op) {
    const minDur = 1 / p.fps
    checkGradeInput(op.set?.grade, `${op.op}.set.grade`)
    checkGradeInput(op.node?.grade, `${op.op}.node.grade`)
    switch (op.op) {
      case 'import': {
        for (const [path, asset] of Object.entries(op.assets ?? {})) p.assets[path] = asset
        log.push(`imported ${Object.keys(op.assets ?? {}).length} media`)
        break
      }
      case 'add_clip':
      case 'append':
      case 'insert':
      case 'overwrite':
      case 'connect': {
        const track = trackOf(p, op.track ?? p.tracks.find(t => t.kind === (op.kind === 'audio' || assetKind(p, op.src) === 'audio' ? 'audio' : 'video'))?.id)
        const end = track.clips.reduce((e, c) => Math.max(e, clipEnd(c)), 0)
        const given = op.op === 'append' ? null : op.start ?? op.at
        if (given != null && !Number.isFinite(given)) throw new Error('start must be a finite time')
        // A given time goes on the frame grid before anything is cut. The new clip starts on a frame
        // (makeClips snaps it), so an insert or overwrite that cut at a paused playhead between frames
        // would leave the old clips overlapping it on one side and a gap on the other.
        const at = given == null ? frameAtOrAfter(end, p.fps) : snapToFrame(Math.max(0, given), p.fps)
        // A track holds picture or sound, never both. Naming an audio track for a video file with
        // sound means its sound, the way a sound-only source edit sends kind:"audio".
        const kind = op.kind ?? assetKind(p, op.src)
        const soundOnly = track.kind === 'audio' && op.kind == null && kind === 'video' && p.assets[op.src]?.hasAudio
        const want = kind === 'audio' ? 'audio' : 'video'
        if (!soundOnly && track.kind !== want) throw new Error(`cannot put ${kindName(kind)} clip on ${track.kind} track ${track.id}. Use ${kindName(want)} track: ${p.tracks.filter(t => t.kind === want).map(t => t.id).join(', ')}`)
        const made = makeClips(p, soundOnly ? { ...op, kind: 'audio' } : op, at, track.id)
        const dur = made[0].clip.dur
        // Splits must not reuse the ids of the clips this op adds, and split tails form their own link groups.
        const split = { reserved: made.map(m => m.clip.id), links: new Map() }
        for (const { clip, track: tid } of made) {
          const t = trackOf(p, tid)
          if (op.op === 'insert') {
            for (const tt of p.tracks) {
              if (tt.locked) continue
              clearRange(p, tt, at, at, created, split)
              // split anything spanning the insert point, then push later clips
              const spanning = tt.clips.filter(c => c.start < at && clipEnd(c) > at)
              for (const c of spanning) clearRange(p, tt, at, at + 1e-9, created, split)
            }
            if (t === track) for (const tt of p.tracks) if (!tt.locked) shiftAfter(tt, at, dur, undefined, p.fps)
          } else if (op.op === 'overwrite') {
            clearRange(p, t, at, clipEnd(clip), created, split)
          }
          t.clips.push(clip)
          sortTrack(t)
          created.push(clip.id)
        }
        log.push(`${op.op === 'add_clip' ? 'added' : op.op} ${made[0].clip.kind} ${made[0].clip.id} on ${track.id} at ${round(at, 3)}s`)
        break
      }
      case 'add_title': {
        const start = creationStart(op.start, p.fps), dur = creationDur(start, op.dur, 4, p.fps)
        const track = visualCreationTrack(p, op.track, true, { start, dur })
        const id = nextId(p, 'c')
        const clip = {
          id,
          kind: 'title',
          start,
          dur,
          title: { text: op.text ?? 'Title', font: 'Avenir Next', weight: 800, size: 120, color: '#ffffff', align: 'center', shadow: { color: '#00000099', blur: 18, x: 0, y: 6 }, anim: 'rise', ...(op.title ?? {}) },
          ...structuredClone(op.set ?? {}),
        }
        if (op.set?.title) clip.title = { ...clip.title, ...op.set.title }
        track.clips.push(clip)
        sortTrack(track)
        created.push(id)
        log.push(`added title ${id} "${clip.title.text}"`)
        break
      }
      case 'add_color': {
        const start = creationStart(op.start, p.fps), dur = creationDur(start, op.dur, 3, p.fps)
        const track = visualCreationTrack(p, op.track)
        const id = nextId(p, 'c')
        track.clips.push({ id, kind: 'color', color: op.color ?? '#202020', start, dur, ...(op.set ?? {}) })
        sortTrack(track)
        created.push(id)
        log.push(`added color ${id}`)
        break
      }
      case 'adjustment': {
        const start = creationStart(op.start, p.fps), dur = creationDur(start, op.dur, 5, p.fps)
        const track = visualCreationTrack(p, op.track, true, { start, dur })
        const id = nextId(p, 'c')
        track.clips.push({ id, kind: 'adjustment', label: 'Adjustment', start, dur, ...(op.set ?? {}) })
        sortTrack(track)
        created.push(id)
        log.push(`added adjustment layer ${id}`)
        break
      }
      case 'update': {
        const set = op.set ?? {}
        const dotted = Object.keys(set).find(key => key.includes('.'))
        if (dotted) throw new Error(`update.set field "${dotted}" must use nested objects, such as set:{title:{text:"New title"}}`)
        const ids = Array.isArray(op.ids) ? op.ids : [op.id]
        for (const key of ['start', 'dur']) {
          if (!Object.hasOwn(set, key)) continue
          if (!Number.isFinite(set[key])) throw new Error(`update.set.${key} must be a finite number`)
          if (key === 'start' && set.start < 0) throw new Error('update.set.start cannot be before 0')
        }
        if (Object.hasOwn(set, 'speed') && set.speed !== null && (!Number.isFinite(set.speed) || set.speed === 0)) throw new Error('update.set.speed must be a non-zero finite number')
        for (const key of ['in', 'fadeIn', 'fadeOut']) {
          if (Object.hasOwn(set, key) && set[key] !== null && (!Number.isFinite(set[key]) || set[key] < 0)) throw new Error(`update.set.${key} must be a non-negative finite number`)
        }
        if (Object.hasOwn(set, 'expr') && set.expr !== null) {
          if (typeof set.expr !== 'object' || Array.isArray(set.expr)) throw new Error('update.set.expr must be an object')
          for (const [prop, exprText] of Object.entries(set.expr)) {
            checkPropName(prop, 'update.set.expr')
            if (exprText !== null && exprText !== '') {
              const err = checkExpr(exprText)
              if (err) throw new Error(`expression error on ${prop}: ${err}`)
            }
          }
        }
        if (Object.hasOwn(set, 'nodes') && set.nodes !== null && (typeof set.nodes !== 'object' || Array.isArray(set.nodes))) throw new Error('update.set.nodes must be an object or null')
        if (Object.hasOwn(set, 'comp') && set.comp !== null) {
          if (!p.comps?.[set.comp]) throw new Error(`no composition ${set.comp}`)
          const here = p.compId ?? (p.__rootTracks ? Object.keys(p.comps).find(k => p.comps[k].tracks === p.tracks) : null)
          if (here && compContains(p, set.comp, here)) throw new Error('a composition cannot contain itself')
        }
        for (const id of ids) {
          const { clip } = clipOf(id)
          if (Object.hasOwn(set, 'parent') && set.parent !== null) {
            const target = findClip(p, set.parent)
            if (!target) throw new Error(`no clip ${set.parent}`)
            for (let cur = target.clip, n = 0; cur; cur = cur.parent ? findClip(p, cur.parent)?.clip : null, n++) {
              if (cur.id === clip.id || n > 64) throw new Error('parenting would make a loop')
            }
          }
          if (Object.hasOwn(set, 'matte') && set.matte !== null) {
            if (typeof set.matte !== 'object' || Array.isArray(set.matte)) throw new Error('update.set.matte must be an object or null')
            const nextMode = set.matte.mode ?? clip.matte?.mode ?? 'alpha'
            if (!MATTE_MODES.includes(nextMode)) throw new Error(`matte mode must be one of ${MATTE_MODES.join(', ')}`)
            if (set.matte.source !== undefined && set.matte.source !== null) checkMatteSource(p, clip, set.matte.source)
          }
          deepMerge(clip, set)
          if (Object.hasOwn(set, 'nodes') && set.nodes !== null) {
            if (!Array.isArray(clip.nodes?.list) || !Array.isArray(clip.nodes?.links)) throw new Error('nodes must have list and links arrays')
            nodeOrder(clip.nodes)
          }
          correctCaptionWords(clip, set)
          clip.dur = Math.max(minDur, clip.dur)
          if (Object.hasOwn(set, 'dur')) boundCaptionWords(clip, p.fps)
        }
        log.push(`updated ${ids.join(', ')}: ${Object.keys(set).join(', ')}`)
        break
      }
      case 'move': {
        const { track, clip } = clipOf(op.id)
        if (!Number.isFinite(op.start)) throw new Error('move needs a finite start time')
        const movers = [{ track, clip }, ...(op.unlinked ? [] : linkedOf(p, clip).filter(o => !o.track.locked))]
        // The group stops where its earliest clip reaches 0, so the sound of a J cut and its picture
        // move by the same amount and stay in sync.
        const delta = Math.max(snapToFrame(Math.max(0, op.start), p.fps) - clip.start, -Math.min(...movers.map(m => m.clip.start)))
        for (const m of movers) setClipStart(m.clip, m.clip.start + delta, p.fps)
        if (op.track && op.track !== track.id) {
          const target = trackOf(p, op.track)
          if (target.kind !== track.kind) throw new Error(`cannot move ${kindName(track.kind)} clip onto ${target.kind} track ${target.id}`)
          if (target.locked) throw new Error(`track ${target.id} is locked`)
          track.clips = track.clips.filter(c => c !== clip)
          target.clips.push(clip)
          sortTrack(target)
        }
        if (op.overwrite) {
          const split = { reserved: [], links: new Map() }
          for (const m of movers) {
            const t = p.tracks.find(tt => tt.clips.includes(m.clip))
            const others = t.clips.filter(c => c !== m.clip)
            const holder = { ...t, clips: others }
            clearRange(p, holder, m.clip.start, clipEnd(m.clip), created, split)
            t.clips = [...holder.clips, m.clip]
          }
        }
        for (const t of p.tracks) sortTrack(t)
        log.push(`moved ${op.id} to ${round(clip.start, 3)}s${op.track ? ` on ${op.track}` : ''}`)
        break
      }
      case 'trim': {
        // Linked partners move their edge by the same amount, so split edits keep their offset.
        // `unlinked` trims only this clip (Linked selection off): that is how J and L cuts are made.
        const main = clipOf(op.id)
        if (op.edge !== 'left' && op.edge !== 'right') throw new Error('trim needs edge "left" or "right"')
        if (!Number.isFinite(op.to)) throw new Error('trim needs a finite time in to')
        const parts = [main, ...(op.unlinked ? [] : linkedOf(p, main.clip).filter(o => !o.track.locked))]
        const edgeOf = c => (op.edge === 'left' ? c.start : clipEnd(c))
        let delta = snapToFrame(op.to, p.fps) - edgeOf(main.clip)
        // A plain trim stops at the neighbouring clip instead of covering it. A ripple trim moves its
        // neighbours, but every part still stops where the first one runs out of media, so a J or L
        // cut's picture and sound keep the same source offset and later clips move by one amount.
        const moving = new Set(parts.map(x => x.clip))
        delta = clampDelta(delta, parts.map(x => edgeBounds(p, x.track, x.clip, op.edge, moving, minDur, !op.ripple)))
        const plans = []
        const apply = ({ track, clip }, to) => {
          const speed = clip.speed ?? 1
          const end = clipEnd(clip)
          // A reversed media clip reads its source backwards: its left edge is the source out point
          // and its right edge is the source in point.
          if (op.edge === 'left') {
            let start = Math.min(to, end - minDur)
            if (backward(clip)) start = Math.max(start, end - (sourceLength(p, clip) - (clip.in ?? 0)) / speed)
            else if (timed(clip) && clip.in + (start - clip.start) * speed < 0) start = clip.start - clip.in / speed
            if (!op.ripple) start = Math.max(0, start)
            const nextStart = snapEdge(start, p.fps)
            const shift = nextStart - clip.start
            if (timed(clip) && !backward(clip)) clip.in = round(clip.in + shift * speed)
            shiftKeys(clip, -shift)
            const originalStart = clip.start
            if (op.ripple) {
              const nextEnd = snapEdge(originalStart + (end - nextStart), p.fps)
              clip.start = snapStart(originalStart, p.fps)
              clip.dur = round(Math.max(1e-5, nextEnd - clip.start), 5)
              plans.push({ track, from: end, delta: -shift, except: clip })
            } else {
              clip.start = Math.max(0, nextStart)
              clip.dur = round(Math.max(1e-5, snapEdge(end, p.fps) - clip.start), 5)
            }
          } else {
            const maxDur = backward(clip) && timed(clip) ? clip.dur + (clip.in ?? 0) / speed : (sourceLength(p, clip) - (clip.in ?? 0)) / speed
            const rawEnd = Math.max(clip.start + minDur, Math.min(to, clip.start + maxDur))
            const nextEnd = snapEdge(rawEnd, p.fps)
            const nextDur = round(Math.max(1e-5, nextEnd - clip.start), 5)
            const change = nextDur - clip.dur
            if (backward(clip) && timed(clip)) clip.in = round(Math.max(0, clip.in - change * speed))
            clip.dur = nextDur
            if (op.ripple) plans.push({ track, from: end, delta: change, except: clip })
          }
          sortTrack(track)
          boundCaptionWords(clip, p.fps)
        }
        for (const part of parts) apply(part, snapEdge(edgeOf(part.clip) + delta, p.fps))
        if (op.ripple && op.rippleAll && plans.length) {
          const primary = plans[0]
          const covered = new Set(plans.map(pl => pl.track))
          let sharedDelta = primary.delta
          if (sharedDelta < 0) {
            for (const tr of p.tracks) {
              if (tr.locked || covered.has(tr) || tr.kind !== 'video') continue
              const moving = tr.clips.filter(c => c.start >= primary.from - AFTER_EPS)
              if (!moving.length) continue
              const upstream = tr.clips.filter(c => c.start < primary.from - AFTER_EPS)
              const prevEnd = upstream.length ? Math.max(...upstream.map(clipEnd)) : 0
              sharedDelta = Math.max(sharedDelta, prevEnd - moving[0].start, -moving[0].start)
            }
          }
          for (const tr of p.tracks) {
            if (!tr.locked && !covered.has(tr)) plans.push({ track: tr, from: primary.from, delta: sharedDelta })
          }
          for (const m of p.markers) if (m.t >= primary.from - AFTER_EPS) m.t = snapStart(m.t + sharedDelta, p.fps)
          p.markers.sort((a, b) => a.t - b.t)
        }
        rippleTracks(p, plans, op.unlinked)
        log.push(`trimmed ${op.id} ${op.edge} to ${round(op.to, 3)}s${op.ripple ? ' (ripple)' : ''}${op.rippleAll ? ' (all tracks)' : ''}${op.unlinked ? ' (unlinked)' : ''}`)
        break
      }
      case 'roll': {
        // Moves the edit point between two adjacent clips. Linked partners roll with them: a
        // partner pair that meets at a cut rolls that cut; a partner alone moves its own edge.
        // `unlinked` rolls only these two clips, which makes a J or L cut.
        const A = clipOf(op.a)
        const B = clipOf(op.b)
        const edges = [[A, 'right'], [B, 'left']]
        const plannedByBatch = [...linkedOf(p, A.clip), ...linkedOf(p, B.clip)].some(o => explicitRolls.has(o.clip.id))
        if (!op.unlinked && !plannedByBatch) {
          const partnersA = linkedOf(p, A.clip).filter(o => !o.track.locked)
          const partnersB = linkedOf(p, B.clip).filter(o => !o.track.locked)
          for (const pa of partnersA) if (Math.abs(clipEnd(pa.clip) - clipEnd(A.clip)) < EDGE_EPS || partnersB.some(pb => pb.track === pa.track && Math.abs(pb.clip.start - clipEnd(pa.clip)) < EDGE_EPS)) edges.push([pa, 'right'])
          for (const pb of partnersB) if (Math.abs(pb.clip.start - B.clip.start) < EDGE_EPS || partnersA.some(pa => pa.track === pb.track && Math.abs(pb.clip.start - clipEnd(pa.clip)) < EDGE_EPS)) edges.push([pb, 'left'])
        }
        const moving = new Set(edges.map(([x]) => x.clip))
        const d = clampDelta(snapToFrame(needNumber(op.to, 'roll needs a finite time in to'), p.fps) - clipEnd(A.clip), edges.map(([x, edge]) => edgeBounds(p, x.track, x.clip, edge, moving, minDur)))
        for (const [x, edge] of edges) moveEdge(x.clip, edge, d, p.fps)
        log.push(`rolled edit ${op.a}|${op.b} to ${round(clipEnd(A.clip), 3)}s${op.unlinked ? ' (unlinked)' : ''}`)
        break
      }
      case 'slip': {
        needNumber(op.delta, 'slip needs a finite delta in seconds')
        // Linked partners slip by one shared amount. A J or L cut's sound reads more of the media than
        // its picture, so it reaches the start or end of the recording first, and the slip stops there.
        const slipping = []
        withLinked(op.id, ({ clip }) => { if (timed(clip)) slipping.push(clip) }, op.unlinked)
        const room = slipping.map(clip => [-clip.in, Math.max(0, sourceLength(p, clip) - clip.dur * (clip.speed ?? 1)) - clip.in])
        const delta = slipping.length === 1 ? Math.max(room[0][0], Math.min(room[0][1], op.delta)) : clampDelta(op.delta, room)
        for (const clip of slipping) clip.in = round(clip.in + delta)
        log.push(`slipped ${op.id} by ${round(delta, 3)}s`)
        break
      }
      case 'slide': {
        // Moves a clip between its neighbours: the clip before grows or shrinks at its end and the
        // clip after at its start. Linked partners slide with it, and the neighbours' partners follow.
        needNumber(op.delta, 'slide needs a finite delta in seconds')
        const main = clipOf(op.id)
        const unlinked = op.unlinked || linkedOf(p, main.clip).some(o => explicitSlides.has(o.clip.id))
        const sliders = [main, ...(unlinked ? [] : linkedOf(p, main.clip).filter(o => !o.track.locked))]
        const edges = []
        for (const { track, clip } of sliders) {
          const before = track.clips.find(c => c !== clip && Math.abs(clipEnd(c) - clip.start) < EDGE_EPS)
          const after = track.clips.find(c => c !== clip && Math.abs(c.start - clipEnd(clip)) < EDGE_EPS)
          if (before) edges.push([{ track, clip: before }, 'right'])
          if (after) edges.push([{ track, clip: after }, 'left'])
        }
        if (!unlinked) {
          for (const [n, edge] of [...edges]) {
            for (const o of linkedOf(p, n.clip).filter(x => !x.track.locked)) {
              const aligned = edge === 'right' ? Math.abs(clipEnd(o.clip) - clipEnd(n.clip)) < EDGE_EPS : Math.abs(o.clip.start - n.clip.start) < EDGE_EPS
              if (aligned && !edges.some(([e]) => e.clip === o.clip) && !sliders.some(x => x.clip === o.clip)) edges.push([o, edge])
            }
          }
        }
        const moving = new Set([...sliders, ...edges.map(([e]) => e)].map(x => x.clip))
        const bounds = [
          ...sliders.map(x => moveBounds(x.track, x.clip, moving)),
          ...sliders.map(x => [-x.clip.start, Infinity]),
          ...edges.map(([x, edge]) => edgeBounds(p, x.track, x.clip, edge, moving, minDur)),
        ]
        const d = clampDelta(op.delta, bounds)
        for (const { clip } of sliders) setClipStart(clip, clip.start + d, p.fps)
        for (const [x, edge] of edges) moveEdge(x.clip, edge, d, p.fps)
        for (const t of p.tracks) sortTrack(t)
        log.push(`slid ${op.id} by ${round(d, 3)}s`)
        break
      }
      case 'split':
      case 'blade': {
        const at = snapToFrame(needNumber(op.at, `${op.op} needs a finite time in at`), p.fps)
        const targets = op.id
          ? [clipOf(op.id), ...(op.unlinked ? [] : linkedOf(p, clipOf(op.id).clip).filter(o => !o.track.locked))]
          : p.tracks.filter(t => !t.locked && (!op.tracks || op.tracks.includes(t.id))).flatMap(track => track.clips.filter(c => c.start < at - 1e-6 && clipEnd(c) > at + 1e-6).map(clip => ({ track, clip })))
        const newLinks = new Map()
        // Clip times keep 4 decimals and the cut 5, so a cut on a clip's first or last frame can
        // sit a hair inside it. Cutting there would leave a clip with no length.
        const tiny = halfFrame(p)
        let cuts = 0
        for (const { track, clip } of targets) {
          if (!(at - clip.start >= tiny && clipEnd(clip) - at >= tiny)) continue
          cuts++
          const id = nextId(p, 'c')
          const origEnd = clipEnd(clip)
          const head = at - clip.start
          const tail = structuredClone(clip)
          tail.id = id
          tail.start = at
          tail.dur = round(Math.max(1e-5, snapEdge(origEnd, p.fps) - at), 5)
          // A reversed clip plays its source backwards, so its head holds the later footage.
          if (timed(clip) && backward(clip)) clip.in = round(clip.in + tail.dur * (clip.speed ?? 1))
          else if (timed(tail)) tail.in = round((clip.in ?? 0) + head * (clip.speed ?? 1))
          shiftKeys(tail, -head)
          delete tail.fadeIn
          delete tail.transitionIn
          clip.dur = round(Math.max(1e-5, at - clip.start), 5)
          boundCaptionWords(clip, p.fps)
          boundCaptionWords(tail, p.fps)
          delete clip.fadeOut
          if (clip.link) {
            if (!newLinks.has(clip.link)) newLinks.set(clip.link, uniqueLinkId(p, `L${id}`))
            tail.link = newLinks.get(clip.link)
          }
          track.clips.push(tail)
          sortTrack(track)
          created.push(id)
          log.push(`bladed ${clip.id} at ${at}s → ${id}`)
        }
        if (cuts === 0) log.push(`nothing to cut at ${at}s`)
        break
      }
      case 'delete':
      case 'lift':
      case 'ripple_delete': {
        const ids = Array.isArray(op.ids) ? op.ids : [op.id]
        const ripple = op.op === 'ripple_delete' || op.ripple
        const gone = new Set()
        const spans = new Map()
        for (const id of ids) {
          const found = clipOf(id)
          // A locked track keeps its clips even when a linked partner is deleted.
          const members = [found, ...(op.unlinked ? [] : linkedOf(p, found.clip).filter(l => !l.track.locked))]
          for (const m of members) gone.add(m.clip)
          // Every track of a link group closes the picture's span, not each clip's own length, so
          // a J or L cut (sound longer or shorter than its picture) keeps later clips in sync.
          const anchor = members.find(m => m.track.kind === 'video') ?? found
          for (const m of members) spans.set(m.track, [...(spans.get(m.track) ?? []), [anchor.clip.start, clipEnd(anchor.clip)]])
        }
        for (const track of p.tracks) track.clips = track.clips.filter(c => !gone.has(c))
        unparentFrom(p, gone)
        if (ripple) {
          const plans = [...spans].flatMap(([track, list]) => mergeSpans(list).map(([s, e]) => ({ track, from: e, delta: -(e - s) })))
          if (op.rippleAll) {
            const allSpans = mergeSpans([...spans.values()].flat())
            const covered = new Set(spans.keys())
            for (const tr of p.tracks) {
              if (tr.locked || covered.has(tr)) continue
              for (const [s, e] of allSpans) {
                let d = -(e - s)
                if (tr.kind === 'video') {
                  const moving = tr.clips.filter(c => c.start >= e - AFTER_EPS)
                  if (moving.length) {
                    const upstream = tr.clips.filter(c => c.start < e - AFTER_EPS)
                    const prevEnd = upstream.length ? Math.max(...upstream.map(clipEnd)) : 0
                    d = Math.max(d, prevEnd - moving[0].start, -moving[0].start)
                  }
                }
                plans.push({ track: tr, from: e, delta: d })
              }
            }
            for (const m of p.markers) {
              let shift = 0
              for (const [s, e] of allSpans) if (m.t >= e - AFTER_EPS) shift -= (e - s)
              if (shift) m.t = snapStart(m.t + shift, p.fps)
            }
            p.markers.sort((a, b) => a.t - b.t)
          }
          rippleTracks(p, plans, op.unlinked)
        }
        log.push(`${ripple ? 'ripple deleted' : 'deleted'} ${ids.join(', ')}${op.rippleAll ? ' (all tracks)' : ''}`)
        break
      }
      case 'delete_range': {
        if (!Number.isFinite(op.from) || !Number.isFinite(op.to)) throw new Error('delete_range needs finite from and to times')
        const from = snapToFrame(Math.max(0, op.from), p.fps)
        const to = snapToFrame(op.to, p.fps)
        if (!(to > from)) { log.push(`removed empty range at ${round(from, 3)}s`); break }
        const split = { reserved: [], links: new Map() }
        for (const track of p.tracks) {
          if (track.locked || (op.tracks && !op.tracks.includes(track.id))) continue
          const [start, end] = rangeOnClipEdges(p, track, from, to)
          clearRange(p, track, start, end, created, split)
          if (op.ripple !== false) shiftAfter(track, end, -(end - start), undefined, p.fps)
        }
        log.push(`removed ${round(from, 3)}–${round(to, 3)}s${op.ripple !== false ? ' (ripple)' : ''}`)
        break
      }
      case 'duplicate': {
        // The copy brings its linked audio (unless `unlinked`), and copies of one link group share
        // a new link. Without a start it goes right after the clip when every track it needs is
        // free there, else after the last clip on those tracks, so it never covers another clip.
        const { track, clip } = clipOf(op.id)
        if (duplicated.has(clip)) { log.push(`${op.id} was already duplicated with its linked clip`); break }
        const target = op.track ? trackOf(p, op.track) : track
        if (target.kind !== track.kind) throw new Error(`cannot duplicate ${kindName(track.kind)} clip onto ${target.kind} track ${target.id}`)
        const group = [{ track: target, clip }, ...(op.unlinked ? [] : linkedOf(p, clip).filter(o => !o.track.locked))]
        if (op.start != null && !Number.isFinite(op.start)) throw new Error('start must be a finite time')
        let start = op.start == null ? frameAtOrAfter(clipEnd(clip), p.fps) : snapToFrame(op.start, p.fps)
        if (op.start == null) {
          // Each member keeps its own offset and length (a J cut's audio starts before its video).
          const busy = g => { const s = g.clip.start + start - clip.start; return g.track.clips.some(c => c.start < s + g.clip.dur - 1e-6 && clipEnd(c) > s + 1e-6) }
          if (group.some(busy)) start = frameAtOrAfter(Math.max(...group.map(g => Math.max(0, ...g.track.clips.map(clipEnd)) - (g.clip.start - clip.start))), p.fps)
        }
        const delta = start - clip.start
        const link = group.length > 1 ? uniqueLinkId(p, `L${nextId(p, 'c')}`) : null
        const ids = []
        for (const g of group) {
          const copy = structuredClone(g.clip)
          copy.id = nextId(p, 'c')
          if (link) copy.link = link
          else delete copy.link
          setClipStart(copy, g.clip.start + delta, p.fps)
          g.track.clips.push(copy)
          sortTrack(g.track)
          duplicated.add(g.clip)
          created.push(copy.id)
          ids.push(copy.id)
        }
        log.push(`duplicated ${op.id} as ${ids.join(', ')}`)
        break
      }
      case 'paste': {
        const at = op.at ?? 0
        created.push(...pasteClips(p, { ...op, scope: Object.hasOwn(op, 'comp') ? op.comp : null }, nextId))
        log.push(`pasted ${op.clips?.length ?? 0} clips at ${round(at, 3)}s`)
        break
      }
      case 'speed': {
        // A slower clip pushes later clips on its tracks, so it never covers the next one. A faster clip
        // leaves a gap unless `ripple: true`; `ripple: false` keeps later clips and stops at the next clip.
        const before = clipOf(op.id).clip
        if (op.speed != null && !Number.isFinite(op.speed)) throw new Error('speed must be a finite number, such as 0.5 or 2')
        const wasSpeed = before.speed ?? 1, wasReverse = !!before.reverse
        const plans = []
        const members = []
        withLinked(op.id, found => members.push(found))
        const newSpeed = clip => Math.max(0.05, Math.min(20, op.speed ?? clip.speed ?? 1))
        const nextStart = (track, clip, from) => track.clips.filter(c => c !== clip && c.start >= from - EDGE_EPS).reduce((m, c) => Math.min(m, c.start), Infinity)
        // Linked picture and sound play the same moment of the recording. In a J or L cut the sound
        // starts before or ends after the picture, so retiming each clip from its own start would pull
        // them apart. The picture is the anchor: it retimes as a lone clip does, and each partner keeps
        // its lead and tail on the timeline and takes its `in` from the anchor, so it reads the same
        // moment. A partner whose lead or tail would read past its media is shortened instead.
        const media = c => (c.kind === 'video' || c.kind === 'audio' || c.kind === 'multicam') && timed(c)
        const anchor = members.find(m => media(m.clip) && m.clip.kind !== 'audio') ?? members.find(m => media(m.clip))
        const reads = (c, t) => (c.in ?? 0) + (backward(c) ? clipEnd(c) - t : t - c.start) * (c.speed ?? 1)
        const offsets = new Map()
        if (anchor) {
          const turned = c => op.reverse !== undefined ? Boolean(op.reverse) : Boolean(c.reverse)
          for (const m of members) {
            const c = m.clip
            // A partner already out of step in speed or direction cannot share the anchor's timing.
            if (m === anchor || !media(c) || newSpeed(c) !== newSpeed(anchor.clip) || turned(c) !== turned(anchor.clip) || (c.speed ?? 1) !== (anchor.clip.speed ?? 1) || backward(c) !== backward(anchor.clip)) continue
            offsets.set(c, { start: c.start, end: clipEnd(c), lead: reads(c, anchor.clip.start) - reads(anchor.clip, anchor.clip.start) })
          }
        }
        const anchorEnd = anchor ? clipEnd(anchor.clip) : 0
        const retime = ({ track, clip }) => {
          const oldEnd = clipEnd(clip), oldDur = clip.dur, old = clip.speed ?? 1, speed = newSpeed(clip)
          let rawDur = (clip.dur * old) / speed
          clip.speed = speed
          if (op.reverse !== undefined) clip.reverse = op.reverse || undefined
          const len = sourceLength(p, clip)
          if (Number.isFinite(len)) rawDur = Math.min(rawDur, (len - (clip.in ?? 0)) / speed)
          rawDur = Math.max(minDur, rawDur)
          const speedEps = Math.max(2e-5, 6e-6 * (old / speed))
          const scaledEnd = snapEdge(clip.start + rawDur, p.fps, speedEps)
          const scaled = round(Math.max(1e-5, scaledEnd - clip.start), 5)
          if (op.ripple === false) {
            const clampedEnd = snapEdge(Math.max(clip.start + minDur, Math.min(scaledEnd, nextStart(track, clip, oldEnd))), p.fps)
            clip.dur = round(Math.max(1e-5, clampedEnd - clip.start), 5)
            // A reversed clip reads its `in` at its right edge, so a shorter tail moves `in` with it.
            if (timed(clip) && backward(clip) && clip.dur < scaled) clip.in = round(clip.in + (scaled - clip.dur) * speed)
          } else {
            clip.dur = scaled
            if (clip.dur > oldDur || op.ripple === true) plans.push({ track, from: oldEnd, delta: clip.dur - oldDur, except: clip })
          }
          boundCaptionWords(clip, p.fps)
        }
        if (anchor) retime(anchor)
        for (const m of members) {
          if (m === anchor) continue
          const sync = offsets.get(m.clip)
          if (!sync) { retime(m); continue }
          const { track, clip } = m, a = anchor.clip
          clip.speed = newSpeed(clip)
          if (op.reverse !== undefined) clip.reverse = op.reverse || undefined
          // The partner keeps its lead and tail around the anchor's new edges.
          let from = sync.start, to = clipEnd(a) + (sync.end - anchorEnd)
          if (op.ripple === false) to = Math.min(to, nextStart(track, clip, sync.end))
          // The source second the partner reads at time t, in step with the anchor.
          const at = t => reads(a, t) + sync.lead
          const slope = backward(a) ? -a.speed : a.speed
          const len = sourceLength(p, clip)
          for (const bound of [0, len]) {
            if (!Number.isFinite(bound)) continue
            const t = a.start + (bound - at(a.start)) / slope
            // Keep the times whose source second lies between 0 and the media length.
            if ((bound === 0) === (slope > 0)) from = Math.max(from, t)
            else to = Math.min(to, t)
          }
          clip.start = snapStart(from, p.fps)
          const nextEnd = snapEdge(Math.max(from + minDur, to), p.fps)
          clip.dur = round(Math.max(1e-5, nextEnd - clip.start), 5)
          clip.in = round(Math.max(0, at(backward(clip) ? clip.start + clip.dur : clip.start)))
          if (op.ripple !== false && (op.ripple === true || clipEnd(a) > anchorEnd)) plans.push({ track, from: sync.end, delta: clipEnd(a) - anchorEnd, except: clip })
          boundCaptionWords(clip, p.fps)
        }
        rippleTracks(p, plans)
        // A change of direction is named, so a Reverse toggle at the same speed does not read as a retime.
        const now = clipOf(op.id).clip, nowReverse = !!now.reverse
        if (nowReverse === wasReverse) log.push(`retimed ${op.id} to ${op.speed}x`)
        else if ((now.speed ?? 1) !== wasSpeed) log.push(`retimed ${op.id} to ${op.speed}x and ${nowReverse ? 'reversed it' : 'restored forward playback'}`)
        else log.push(nowReverse ? `reversed ${op.id}` : `restored forward playback of ${op.id}`)
        break
      }
      case 'freeze': {
        const { track, clip } = clipOf(op.id)
        if (!Number.isFinite(op.at)) throw new Error('freeze needs a finite time')
        const at = snapToFrame(op.at, p.fps)
        if (clip.kind !== 'video') throw new Error('freeze frames need a video clip')
        const hold = op.dur ?? 2
        if (!Number.isFinite(hold) || hold < minDur) throw new Error('freeze duration must be positive')
        const tiny = halfFrame(p)
        if (at < clip.start - tiny || at > clipEnd(clip) + tiny) throw new Error(`freeze time ${at}s is outside clip ${clip.id}`)
        // The hold shows the clip's last frame when frozen at its very end, not the frame after it.
        const held = sourceTime(p, clip, Math.min(at, clipEnd(clip) - 1 / p.fps))
        // The hold shows the frame the clip shows at the freeze point, look included: crop, transform,
        // opacity, blend, effects, grade, masks and nodes. Taken before the split, which edits the clip.
        const look = freezeLook(p, clip, at - clip.start)
        // A hold on a clip's first or last frame is not a cut (split skips it). It goes before or
        // after the whole clip, at the clip's own edge, so nothing overlaps when that edge is off the frame grid.
        const place = at - clip.start < tiny ? clip.start : clipEnd(clip) - at < tiny ? snapEdge(clipEnd(clip), p.fps) : at
        const holdDur = onFrameGrid(place, p.fps) && onFrameGrid(hold, p.fps) ? spanDur(place, hold, p.fps) : round(hold, 5)
        // Split in place against the active scope so freezing works identically inside nested compositions.
        const logged = log.length
        applyOne({ op: 'split', id: clip.id, at })
        // On a clip's edge there is no cut to report: the hold is the whole edit.
        if (log[logged]?.startsWith('nothing to cut')) log.splice(logged, 1)
        const id = nextId(p, 'c')
        const frame = { ...look, id, kind: 'video', start: place, dur: holdDur, in: held, freeze: held, mute: true, label: 'Freeze' }
        const t2 = trackOf(p, track.id)
        // The hold is an insert: everything from the freeze point on, linked audio included, moves later together.
        // Half a frame early, so a clip that starts on this frame (a freeze on a clip's first frame,
        // which is not split) moves with the rest instead of staying under the hold.
        for (const tt of p.tracks) if (!tt.locked) shiftAfter(tt, Math.min(at, place) - tiny, holdDur, undefined, p.fps)
        t2.clips.push(frame)
        sortTrack(t2)
        created.push(id)
        log.push(`freeze frame ${id} at ${at}s for ${hold}s`)
        break
      }
      case 'detach_audio': {
        const { clip } = clipOf(op.id)
        for (const l of linkedOf(p, clip)) delete l.clip.link
        delete clip.link
        log.push(`unlinked ${op.id}`)
        break
      }
      case 'link': {
        if (!Array.isArray(op.ids) || op.ids.length < 2) throw new Error('link needs ids: the two or more clips to link')
        const targets = op.ids.map(id => clipOf(id))
        const targetClips = new Set(targets.map(x => x.clip))
        if (targetClips.size !== targets.length) throw new Error('link needs distinct clips')
        const link = uniqueLinkId(p, `L${op.ids[0]}`, targetClips)
        const oldLinks = new Set(targets.map(x => x.clip.link).filter(Boolean))
        for (const { clip } of targets) clip.link = link
        // Clean up any 1-member orphaned links left behind on other clips.
        for (const old of oldLinks) {
          if (old === link) continue
          const remaining = allClips(p).filter(x => x.clip.link === old)
          if (remaining.length === 1 && !remaining[0].track.locked) delete remaining[0].clip.link
        }
        log.push(`linked ${op.ids.join(', ')}`)
        break
      }
      case 'join': {
        let first, second
        if (op.ids !== undefined) {
          if (!Array.isArray(op.ids) || op.ids.length !== 2 || op.id != null || op.nextId != null) throw new Error('join needs exactly two selected clips')
          const selected = op.ids.map(clipOf).sort((a, b) => a.clip.start - b.clip.start)
          first = selected[0]
          second = selected[1].clip
        } else {
          first = clipOf(op.id)
          second = op.nextId != null ? clipOf(op.nextId).clip : first.track.clips[first.track.clips.indexOf(first.clip) + 1]
        }
        const pairs = planJoin(p, first.track, first.clip, second, op.unlinked)
        for (const { track, a, b } of pairs) {
          if (timed(a) && backward(a)) a.in = b.in ?? 0
          a.dur = round(snapEdge(clipEnd(b), p.fps) - a.start, 5)
          if (b.fadeOut !== undefined) a.fadeOut = b.fadeOut
          else delete a.fadeOut
          track.clips.splice(track.clips.indexOf(b), 1)
        }
        // References were checked above. Only an unlinked join can leave
        // a lone partner, and it must not touch another composition.
        if (op.unlinked && second.link) {
          const remaining = allClips(p).filter(x => x.clip.link === second.link)
          if (remaining.length === 1 && !remaining[0].track.locked) delete remaining[0].clip.link
        }
        log.push(`joined ${first.clip.id} and ${second.id}`)
        break
      }
      case 'shift_from': {
        const at = snapToFrame(Math.max(0, needNumber(op.at, 'shift_from needs a finite time in at')), p.fps)
        const rawDelta = needNumber(op.delta, 'shift_from needs a finite delta')
        const targetTracks = op.tracks
          ? op.tracks.map(id => trackOf(p, id)).filter(t => !t.locked)
          : p.tracks.filter(t => !t.locked)
        if (!targetTracks.length) throw new Error('shift_from requires at least one unlocked track')
        const movers = new Set()
        for (const t of targetTracks) for (const c of t.clips) if (c.start >= at - AFTER_EPS) movers.add(c)
        if (!op.unlinked) {
          const links = new Set([...movers].map(c => c.link).filter(Boolean))
          for (const t of p.tracks) if (!t.locked) for (const c of t.clips) if (links.has(c.link)) movers.add(c)
        }
        if (!movers.size) { log.push(`nothing to shift at or after ${round(at, 3)}s`); break }
        // A linked partner on an unselected track may have stationary clips
        // on either side. Bound the whole group by its tightest available gap.
        let delta = rawDelta
        for (const t of p.tracks) {
          let prevEnd = 0, nextStart = Infinity
          for (const c of t.clips) {
            if (!movers.has(c)) prevEnd = Math.max(prevEnd, clipEnd(c))
            else if (delta < 0) delta = Math.max(delta, Math.min(0, prevEnd - c.start))
          }
          for (let i = t.clips.length - 1; i >= 0 && delta > 0; i--) {
            const c = t.clips[i]
            if (!movers.has(c)) nextStart = Math.min(nextStart, c.start)
            else delta = Math.min(delta, Math.max(0, nextStart - clipEnd(c)))
          }
        }
        delta = snapEdge(delta, p.fps)
        if (Math.abs(delta) > 1e-6) {
          for (const c of movers) setClipStart(c, c.start + delta, p.fps)
          for (const t of p.tracks) sortTrack(t)
          if (op.shiftMarkers !== false && !op.tracks) {
            for (const m of p.markers) if (m.t >= at - AFTER_EPS) m.t = snapStart(m.t + delta, p.fps)
            p.markers.sort((a, b) => a.t - b.t)
          }
        }
        log.push(`shifted ${movers.size} clip${movers.size === 1 ? '' : 's'} from ${round(at, 3)}s by ${round(delta, 3)}s`)
        break
      }
      case 'close_gap': {
        const at = snapToFrame(Math.max(0, needNumber(op.at, 'close_gap needs a finite time in at')), p.fps)
        if (op.allTracks) {
          const tracks = p.tracks.filter(t => !t.locked)
          if (!tracks.length) throw new Error('no unlocked tracks')
          let prevEnd = 0
          let nextStart = Infinity
          for (const t of tracks) {
            if (t.clips.some(c => c.start <= at - 1e-6 && clipEnd(c) >= at + 1e-6)) throw new Error(`no blank space across all tracks at ${round(at, 3)}s`)
            const prevEnds = t.clips.filter(c => clipEnd(c) <= at + 1e-6).map(clipEnd)
            const next = t.clips.find(c => c.start >= at - 1e-6)
            if (prevEnds.length) prevEnd = Math.max(prevEnd, ...prevEnds)
            if (next) nextStart = Math.min(nextStart, next.start)
          }
          if (!Number.isFinite(nextStart) || !(nextStart - prevEnd > 1e-5)) throw new Error(`no gap to close at ${round(at, 3)}s`)
          const delta = -(nextStart - prevEnd)
          const plans = tracks.map(track => ({ track, from: nextStart, delta }))
          rippleTracks(p, plans, true)
          for (const m of p.markers) if (m.t >= nextStart - AFTER_EPS) m.t = snapStart(m.t + delta, p.fps)
          p.markers.sort((a, b) => a.t - b.t)
          log.push(`closed ${round(-delta, 3)}s gap across all tracks at ${round(at, 3)}s`)
        } else {
          const track = trackOf(p, op.track)
          if (track.locked) throw new Error(`track ${track.id} is locked`)
          if (track.clips.some(c => c.start <= at - 1e-6 && clipEnd(c) >= at + 1e-6)) throw new Error(`no gap on ${track.id} at ${round(at, 3)}s`)
          const prevEnds = track.clips.filter(c => clipEnd(c) <= at + 1e-6).map(clipEnd)
          const next = track.clips.find(c => c.start >= at - 1e-6)
          if (!next) throw new Error(`no gap to close on ${track.id} at ${round(at, 3)}s`)
          const prevEnd = prevEnds.length ? Math.max(...prevEnds) : 0
          const rawDelta = -(next.start - prevEnd)
          if (!(rawDelta < -1e-5)) throw new Error(`no gap to close on ${track.id} at ${round(at, 3)}s`)
          // Clamp so linked partners of moving clips never go past 0 or collide with upstream video clips.
          const moving = new Set(track.clips.filter(c => c.start >= next.start - AFTER_EPS))
          if (!op.unlinked) {
            for (const c of [...moving]) for (const l of linkedOf(p, c)) if (!l.track.locked) moving.add(l.clip)
          }
          let minDelta = rawDelta
          for (const t of p.tracks) {
            for (const c of t.clips) {
              if (!moving.has(c)) continue
              minDelta = Math.max(minDelta, -c.start)
              if (t.kind === 'video') {
                const upEnds = t.clips.filter(o => !moving.has(o) && clipEnd(o) <= c.start + 1e-4).map(clipEnd)
                if (upEnds.length) minDelta = Math.max(minDelta, Math.max(...upEnds) - c.start)
              }
            }
          }
          rippleTracks(p, [{ track, from: next.start, delta: minDelta }], op.unlinked)
          log.push(`closed ${round(-minDelta, 3)}s gap on ${track.id} at ${round(at, 3)}s`)
        }
        break
      }
      case 'transition': {
        const { clip } = clipOf(op.id)
        if (op.type === null || op.type === 'none') delete clip.transitionIn
        else {
          const type = op.type ?? 'crossDissolve'
          if (!TRANSITIONS.includes(type)) throw new Error(`unknown transition ${type}. Use one of: ${TRANSITIONS.join(', ')}, or none to remove it`)
          if (op.dur != null && !Number.isFinite(op.dur)) throw new Error('transition dur must be a finite length in seconds')
          clip.transitionIn = { type, dur: round(Math.max(minDur * 2, op.dur ?? 1)) }
        }
        log.push(op.type === null || op.type === 'none' ? `removed transition on ${op.id}` : `transition ${clip.transitionIn.type} (${clip.transitionIn.dur}s) into ${op.id}`)
        break
      }
      case 'effect': {
        const { clip } = clipOf(op.id)
        clip.effects ??= []
        // remove and index count the clip's own effects from 0. null is not given, as tool calls send it.
        const at = op.remove ?? op.index
        if (at != null && !(Number.isInteger(at) && at >= 0 && at < clip.effects.length)) throw new Error(`${op.id} has no effect ${at}: it has ${clip.effects.length}, counted from 0`)
        if (op.remove != null) clip.effects.splice(op.remove, 1)
        else if (op.index != null) {
          clip.effects[op.index].params = { ...clip.effects[op.index].params, ...(op.params ?? {}) }
          if (op.enabled !== undefined) clip.effects[op.index].enabled = op.enabled
        } else {
          if (op.type == null) throw new Error('effect needs a type to add, or an index or remove for an effect the clip has')
          if (!Object.hasOwn(EFFECTS, op.type)) throw new Error(`unknown effect ${op.type}. Use one of: ${Object.keys(EFFECTS).join(', ')}`)
          clip.effects.push({ type: op.type, enabled: true, params: { ...EFFECTS[op.type], ...(op.params ?? {}) } })
        }
        log.push(`effect ${op.remove != null ? `${op.remove} removed` : op.type ?? op.index} on ${op.id}`)
        break
      }
      case 'keyframe': {
        const ids = Array.isArray(op.ids) ? op.ids : [op.id]
        checkPropName(op.prop, 'keyframe.prop')
        // Without a time every key would compare as "at this time" and be replaced.
        if (!Number.isFinite(op.at)) throw new Error('keyframe needs a finite time in at')
        if (!op.remove && !Number.isFinite(op.value)) throw new Error('keyframe needs a finite numeric value')
        for (const id of ids) {
          const { clip } = clipOf(id)
          const local = round(op.local ? op.at : op.at - clip.start)
          const anim = (clip.anim ??= {})
          const keys = (anim[op.prop] ?? []).filter(k => Math.abs(k[0] - local) > 1e-3)
          if (!op.remove) keys.push(op.ease ? [local, op.value, op.ease] : [local, op.value])
          anim[op.prop] = sortedKeys(keys)
          if (anim[op.prop].length === 0) delete anim[op.prop]
        }
        log.push(`${op.remove ? 'removed' : 'set'} ${op.prop} keyframe on ${ids.join(', ')}`)
        break
      }
      case 'keyframe_ease': {
        checkPropName(op.prop, 'keyframe_ease.prop')
        if (op.t !== undefined && !Number.isFinite(op.t)) throw new Error('keyframe_ease.t must be a finite number')
        if (op.value !== undefined && !Number.isFinite(op.value)) throw new Error('keyframe_ease.value must be a finite number')
        const { clip } = clipOf(op.id)
        const keys = clip.anim?.[op.prop]
        const k = keys?.[op.index]
        if (!k) throw new Error(`no keyframe ${op.index} on ${op.id}.${op.prop}`)
        if (op.ease === 'linear') keys[op.index] = [k[0], k[1]]
        else keys[op.index] = [op.t ?? k[0], op.value ?? k[1], op.ease ?? k[2]]
        if (op.t !== undefined || op.value !== undefined) keys[op.index] = [round(op.t ?? k[0]), op.value ?? k[1], ...(keys[op.index][2] !== undefined ? [keys[op.index][2]] : [])]
        clip.anim[op.prop] = sortedKeys(keys)
        log.push(`keyframe ${op.id}.${op.prop}[${op.index}]`)
        break
      }
      case 'clear_keyframes': {
        const { clip } = clipOf(op.id)
        if (op.prop) delete clip.anim?.[op.prop]
        else delete clip.anim
        log.push(`cleared keyframes on ${op.id}${op.prop ? `.${op.prop}` : ''}`)
        break
      }
      case 'add_track': {
        // A track with no kind, or an unknown one, is a track no view lists. Duplicating a composition
        // adds its caption tracks here.
        if (!['video', 'audio', 'caption'].includes(op.kind)) throw new Error('add_track needs kind "video" or "audio"')
        const prefix = op.kind === 'audio' ? 'A' : 'V'
        let n = 1
        while (p.tracks.some(t => t.id === `${prefix}${n}`)) n++
        const track = { id: `${prefix}${n}`, kind: op.kind, name: op.name ?? `${op.kind === 'audio' ? 'Audio' : 'Video'} ${n}`, clips: [], ...(op.kind === 'audio' ? { volume: 0, pan: 0 } : {}) }
        if (op.kind === 'video') p.tracks.splice(p.tracks.map(t => t.kind).lastIndexOf('video') + 1, 0, track)
        else p.tracks.push(track)
        created.push(track.id)
        log.push(`added track ${track.id}`)
        break
      }
      case 'update_track': {
        const track = trackOf(p, op.id)
        const changes = settingChanges(track, op.set ?? {})
        deepMerge(track, op.set ?? {})
        log.push(`updated track ${op.id}: ${changes.length > 8 ? `${changes.slice(0, 8).join(', ')} and ${changes.length - 8} more` : changes.join(', ')}`)
        break
      }
      case 'delete_track': {
        const track = trackOf(p, op.id)
        // A caption track is made on demand, so the last one can go. Picture and sound keep one each.
        if (['video', 'audio'].includes(track.kind) && p.tracks.filter(t => t.kind === track.kind).length <= 1) throw new Error(`keep at least one ${track.kind} track`)
        p.tracks = p.tracks.filter(t => t !== track)
        unparentFrom(p, track.clips)
        log.push(`deleted track ${op.id}`)
        break
      }
      case 'marker': {
        if (!Number.isFinite(op.t)) throw new Error('marker needs a finite time in t')
        const id = nextId(p, 'm')
        p.markers.push({ id, t: snapToFrame(Math.max(0, op.t), p.fps), label: op.label ?? '', color: op.color ?? MARKER_COLORS[0], note: op.note, kind: op.kind ?? 'marker', ...(op.dur ? { dur: op.dur } : {}) })
        p.markers.sort((a, b) => a.t - b.t)
        created.push(id)
        log.push(`marker ${id} "${op.label ?? ''}" at ${round(op.t, 3)}s`)
        break
      }
      case 'markers': {
        if (op.markers != null && !Array.isArray(op.markers)) throw new Error('markers must be a list of {t, label}')
        for (const [i, m] of (op.markers ?? []).entries()) {
          if (!Number.isFinite(m?.t)) throw new Error(`markers[${i}] needs a finite time in t`)
          const id = nextId(p, 'm')
          p.markers.push({ id, t: snapToFrame(Math.max(0, m.t), p.fps), label: m.label ?? '', color: m.color ?? op.color ?? MARKER_COLORS[3], kind: m.kind ?? 'marker', ...(m.note ? { note: m.note } : {}), ...(m.dur ? { dur: m.dur } : {}) })
          created.push(id)
        }
        p.markers.sort((a, b) => a.t - b.t)
        log.push(`added ${op.markers?.length ?? 0} markers`)
        break
      }
      case 'update_marker': {
        const m = p.markers.find(x => x.id === op.id)
        if (!m) throw new Error(`no marker ${op.id}`)
        // A null time is not given. Merging it would delete the time, and the marker would land on 0.
        const { t, ...rest } = op.set ?? {}
        if (t != null && !Number.isFinite(t)) throw new Error('marker time must be a finite number in set.t')
        deepMerge(m, rest)
        if (t != null) m.t = snapToFrame(Math.max(0, t), p.fps)
        p.markers.sort((a, b) => a.t - b.t)
        log.push(`updated marker ${op.id}`)
        break
      }
      case 'delete_marker': {
        const ids = Array.isArray(op.ids) ? op.ids : [op.id]
        p.markers = p.markers.filter(m => !ids.includes(m.id))
        log.push(`deleted marker ${ids.join(', ')}`)
        break
      }
      case 'close_gaps': {
        const track = trackOf(p, op.track)
        if (track.locked) throw new Error(`track ${track.id} is locked`)
        let cursor = 0
        const touched = new Set()
        for (const clip of track.clips) {
          // A partner on this track is closed up in its own turn, after the clips before it.
          // Carried along here it could land before the cursor, on top of a clip that stops short.
          const partners = linkedOf(p, clip).filter(l => !l.track.locked && l.track !== track)
          // A linked partner that starts first (the sound of a J cut) stops at 0, and the clip stops
          // with it, so the pair stays in sync and a small gap stays before the clip instead.
          // A partner picture also stops where the clip before it on its own video track ends, so
          // closing the gap in front of a sound never stacks its picture on a still or title there.
          // Sounds may overlap on a track (an L cut runs into the next sound), so they do not stop.
          const moving = new Set([clip, ...partners.map(l => l.clip)])
          const room = partners.filter(l => l.track.kind === 'video').map(l => moveBounds(l.track, l.clip, moving)[0])
          const delta = Math.max(cursor - clip.start, -Math.min(clip.start, ...partners.map(l => l.clip.start)), ...room)
          if (delta < 0) {
            for (const l of partners) {
              setClipStart(l.clip, l.clip.start + delta, p.fps)
              touched.add(l.track)
            }
            setClipStart(clip, clip.start + delta, p.fps)
          }
          cursor = Math.max(cursor, clipEnd(clip))
        }
        for (const t of touched) sortTrack(t)
        log.push(`closed gaps on ${op.track}`)
        break
      }
      case 'range': {
        const target = op.comp ? p.comps[op.comp] : p
        if (op.in === null) target.range = null
        else {
          const nextIn = op.in ?? target.range?.in ?? 0
          const nextOut = op.out ?? target.range?.out ?? (op.comp ? compDuration(target) : duration(p))
          if (!Number.isFinite(nextIn) || !Number.isFinite(nextOut) || nextIn < 0 || nextOut < 0) throw new Error('range needs finite non-negative times')
          target.range = { in: snapToFrame(nextIn, p.fps), out: snapToFrame(nextOut, p.fps) }
        }
        log.push(target.range ? `range ${target.range.in}–${target.range.out}s` : 'cleared range')
        break
      }
      case 'project': {
        const set = { ...(op.set ?? {}) }
        for (const k of ['width', 'height', 'fps']) {
          // A project always has a frame size and rate, so null is not given, never "remove it".
          if (set[k] === null) delete set[k]
          else if (Object.hasOwn(set, k) && (!Number.isFinite(set[k]) || set[k] <= 0)) throw new Error(`project.${k} must be a positive finite number`)
        }
        deepMerge(p, set)
        log.push(`project: ${Object.keys(set).join(', ')}`)
        break
      }
      case 'replace': {
        if (!op.project || typeof op.project !== 'object' || Array.isArray(op.project)) throw new Error('replace needs a project: the whole project object')
        const next = migrate(structuredClone(op.project))
        validateProjectInvariants(next)
        Object.keys(p).forEach(k => delete p[k])
        Object.assign(p, next)
        log.push('replaced the project')
        break
      }
      default:
        if (!applyLibraryOp(p, op, { log, created, snapToFrame, round, setClipStart }) && !applyMotionOp(p, op, { log, created, clipOf, minDur })) throw new Error(`unknown op ${op.op}`)
    }
  }
}

// ---------------------------------------------------------------- describing

export function describeClip(p, c) {
  const what = c.kind === 'title' ? `"${c.title?.text ?? ''}"` : c.kind === 'color' ? c.color ?? 'color' : c.kind === 'adjustment' ? 'adjustment' : c.src ?? ''
  const extras = [
    c.speed && c.speed !== 1 ? `${c.speed}x` : '',
    c.transitionIn ? `${c.transitionIn.type} in` : '',
    c.anim ? `keys:${Object.keys(c.anim).join('/')}` : '',
    c.effects?.length ? `fx:${c.effects.map(e => e.type).join('/')}` : '',
    c.grade ? 'graded' : '',
    c.link ? `link:${c.link}` : '',
    c.enabled === false ? 'disabled' : '',
  ].filter(Boolean).join(' ')

  return `${c.id} ${c.kind} ${what} ${timecode(c.start, p.fps)}→${timecode(clipEnd(c), p.fps)} (${round(c.dur, 3)}s${c.in !== undefined ? `, in ${round(c.in, 3)}s` : ''})${extras ? ` ${extras}` : ''}`
}

export function outline(p) {
  const lines = [`${p.name}: ${p.width}x${p.height} @${p.fps}fps, ${duration(p)}s`]
  for (const track of p.tracks) {
    const flags = [track.muted && 'muted', track.hidden && 'hidden', track.locked && 'locked', track.solo && 'solo'].filter(Boolean).join(' ')
    lines.push(`${track.id} (${track.kind}${track.name ? `, ${track.name}` : ''}${flags ? `, ${flags}` : ''}):`)
    for (const c of track.clips) lines.push(`  ${describeClip(p, c)}`)
  }
  if (p.markers.length) lines.push(`markers: ${p.markers.map(m => `${m.id} "${m.label}" @${m.t}s`).join(', ')}`)
  const media = Object.keys(p.assets)
  if (media.length) lines.push(`media: ${media.join(', ')}`)
  for (const item of p.library?.items ?? []) lines.push(`library ${item.id} (${item.category}) "${item.name}": ${describeLibraryItem(item)}${item.description ? `; ${item.description}` : ''}`)

  return lines.join('\n')
}

export const OPS_DOC = [
  'Ops (objects with "op"); times are timeline seconds unless noted; video tracks stack bottom→top in array order.',
  '- library_save {category:title|composition|effect|transition|motion,name,description?,source:{clip?|composition?,type?:composition},index?} captures editable native data and its project media dependencies without editing the source. LUT dependencies use body.resources with type:lut, CUBE size and sourceHash; hosts inspect the actual project files before saving or applying. They never become Media assets. index selects one stack effect. An effect with source.composition saves an overlay; source.type:composition saves a selected comp clip with its wrapper. Save a composition when a layer has parent, matte or layer-expression dependencies.',
  '- library_apply {item:libraryId,id?:targetClip,track?,start?,comp?} places a fresh title/composition/effect overlay at the playhead or adds effects, transition or keyframes to a compatible clip. IDs and internal references are remapped. Motion scales to target duration and refuses property conflicts. Transitions need an adjacent preceding clip and no existing transition. A transition composition creates an editable overlay centered on the selected cut, on a free unlocked video track above the target or a new track. Its half duration must fit on both sides. Existing objects are preserved.',
  '- library_rename {item:libraryId,name,description?}  - library_remove {item:libraryId} removes only the saved item. Every library edit uses the normal atomic undo history.',
  '- library_register {item:{id?,name,description?,category,body}} registers declarative native data, never JavaScript. body.clip is a full native title or comp clip, or body.composition is a root ID; body.comps contains the composition dependency closure and body.assets must match imported project assets. Referenced LUT paths require body.resources entries with {type:lut,size,sourceHash}; hosts verify their actual CUBE files and hashes. JSON-only transfer cannot include these files. Custom transitions and effect overlays use a comp clip or root composition body. Effect overlays place independent editable layers; effect settings apply to a target clip. Target components use body.settings: effect {effects,nodes?,grade?,anim?,dur?}, motion {anim,dur,kind}, transition {transitionIn:{type,dur}}. Effect node animation requires a positive source dur. Prefer creating native objects with normal ops and library_save.',
  '- append|insert|overwrite|connect|add_clip {src, track?, start?, in?, out?|dur?, set?, audio?:false}  insert ripples later clips; overwrite clears the range; video with sound adds a linked audio clip',
  '- add_title {text, track?, start?, dur?, title?:{font,weight,size,color,align,lineHeight,tracking,stroke:{color,width},shadow:{color,blur,x,y},plate,padding,radius,anim:none|fade|rise|drop|pop|slideLeft|slideRight|typewriter|blurIn|tracking}, set?}  title.size is in 1080-high units, so the frame is width*1080/height units wide (607 on 1080x1920); a title breaks only at \\n unless title.box {width, height, wrap:true, autoHeight:true} is set, in the same units. A track shows one clip at a time: omit track and the title gets a free track.',
  '- add_color {color, start, dur, track?}   - adjustment {start, dur, track?} (grade/effects apply to everything below)',
  '- update {id|ids, set}  clip fields: x,y (canvas px of center), scale, scaleX, scaleY, rotation, opacity, blend (normal|add|screen|multiply|overlay|softLight|lighten|darken|difference|colorDodge), crop {l,r,t,b} (0..1), volume (dB), pan (-1..1), eq {low,mid,high} (dB), fadeIn, fadeOut, enabled, label, note, color, mute, role (dialogue|music|effects: the mixing role ducking uses; unset means picture sound is dialogue and audio-only files are music), tag (color label hex or null), fx (audio effect chain, below), title {text, font, weight, size, color, align, lineHeight, tracking, italic, gradient:[startColor,endColor], stroke, shadow, plate, padding, radius, anim},',
  '  Nested fields require nested objects: set:{title:{text:"New title"}}. Dotted update.set keys are rejected. Use keyframe/expression prop for animated property paths.',
  '    grade {exposure, contrast, pivot, saturation, hue, temperature, tint, lift:[r,g,b], gamma:[r,g,b], gain:[r,g,b], offset:[r,g,b], curves:{master|r|g|b:[[x,y],...]}, lut (path to .cube), lutMix, look: none|mono|warm|cool|punch|film|fade|teal-orange|bleach|noir}, key {color, similarity, smoothness, spill}; null deletes a field',
  '    Grade ranges (neutral first): exposure 0 in stops; contrast 1 and saturation 1 multiply; pivot 0.435; hue 0 degrees; temperature 0 and tint 0, each -1..1. lift, gamma, gain, offset, shadowTint and highlightTint are additive per channel with neutral 0, usually within -0.5..0.5: gain multiplies by 1+gain, lift raises blacks, gamma bends mids, offset adds. These are not Resolve units: Resolve Gain 1.00 is 0 here and 1.10 is 0.1, Resolve Offset 25 is 0. Ops refuse a gain mean of 0.95 or more and any wheel value beyond 2.',
  '- move {id, start, track?, overwrite?, unlinked?}  - trim {id, edge:left|right, to, ripple?, rippleAll?, unlinked?}  - roll {a, b, to, unlinked?}  - slip {id, delta, unlinked?}  - slide {id, delta, unlinked?}  - shift_from {at, delta, tracks?, shiftMarkers?, unlinked?} (spacer: shifts clips at or after at)',
  '  Linked video and audio trim, roll and slide together; unlinked:true edits one side only (for a J or L cut, roll the audio edit with unlinked). Edit a linked clip once: a separate call for its partner moves the pair twice. A trim without ripple stops at the neighbouring clip.',
  '- blade|split {at, id?, tracks?}  - join {id, nextId?, unlinked?} or {ids:[a,b], unlinked?} (removes a contiguous cut with matching settings)  - delete|lift {id|ids} (leaves a gap)  - ripple_delete {id|ids, rippleAll?}  - delete_range {from, to, tracks?, ripple?}  - duplicate {id, start?, track?, unlinked?} (copies linked audio too; without start it lands after the clip without covering another)  - paste {at, clips:[{track, clip, offset}]} places copies of clip objects at timeline seconds at',
  '- speed {id, speed, reverse?, ripple?} (a slower clip pushes later clips; ripple:true also closes the gap a faster clip leaves; ripple:false stops at the next clip; speed plays picture and sound faster or slower; to hit a target length, trim or cut unless the user asked for a speed change)  - freeze {id, at, dur?}  - detach_audio {id}  - link {ids}',
  '- transition {id, type: crossDissolve|gammaCross|dipBlack|dipWhite|wipeLeft|wipeRight|wipeUp|wipeDown|slideLeft|slideRight|pushLeft|pushRight|zoomIn|iris|blurDissolve|none, dur}  (into clip id, centered on its start)',
  '- effect {id, type: blur|sharpen|vignette|grain|pixelate|glow|mirror|invert|posterize|chromaticAberration|letterbox, params?} | {id, index, params?, enabled?} | {id, remove: index}',
  '- keyframe {id|ids, prop: x|y|scale|scaleX|scaleY|rotation|opacity|anchorX|anchorY|volume|pan|blur or a dotted path such as fx.0.params.threshold, shape.trim.end, mask.mk1.feather, at, value, ease?: linear|in|out|inOut|smooth|backOut|expoOut|expoIn|hold|[x1,y1,x2,y2], local?, remove?}  - clear_keyframes {id, prop?}; each ease shapes the segment up to the next key, and smooth, in, out and inOut start or end each segment at rest, so a path with many keys stops at every key: for tracked motion omit ease (linear) or apply the tracker\'s ops unchanged',
  '- keyframe_ease {id, prop, index, ease?, t?, value?} changes one existing keyframe (index in time order; t is clip-local seconds)',
  '- add_track {kind, name?}  - update_track {id, set:{name,muted,hidden,locked,solo,volume,pan,fx}}  - delete_track {id}; caption tracks also take set:{burnIn, style:{preset (word: one word at a time; karaoke: the spoken word in highlightColor; both need word timings), font, size (1080-high units), weight, color, highlightColor (preset karaoke only), plate (colour or transparent), padding, radius, align, lineHeight, maxLines (lines of height reserved under a preset, not a limit), y (centre, 0 top to 1 bottom)}}. Captions wrap inside 90% of the frame width on their own. Other style keys draw nothing.',
  'Audio effects: clip, track and master chains are arrays of {type, enabled, params}. eq {bands:[{type: lowshelf|peaking|highshelf|lowpass|highpass|notch, freq, gain, q}]} (up to 6 bands), compressor {threshold, ratio, attack, release, knee, makeup}, gate {threshold, attack, hold, release, range}, deesser {threshold, ratio, range, lo, hi, attack, release}, limiter {ceiling, release, lookahead}, reverb {size, decay, predelay, mix}, delay {time, feedback, mix}, gain {gain}. Set a clip chain with update {id, set:{fx:[...]}}, a track chain with update_track {id, set:{fx:[...]}}, and the master with project {set:{master:{fx, volume, limiter:{enabled, ceiling, release}}}}.',
  '- marker {t, label, color?, note?, kind?: marker|chapter|todo, dur?}  - markers {markers:[{t,label,color?,note?,kind?,dur?}]}  - update_marker {id, set}  - delete_marker {id|ids}; markers belong to comp when specified, otherwise the main timeline',
  '- close_gaps {track}  - close_gap {track?, at, allTracks?}  - range {in, out} | {in:null}  - project {set:{name,width,height,fps,background}}',
  'Compositions (precomps / compound clips): any op takes comp:"k1" to act inside that composition; ops naming a clip act where the clip lives.',
  '- add_comp {name, width?, height?, fps?, duration?}  - update_comp {target, set}  - delete_comp {target}  - comp_clip {target, track, start, dur?}  - precompose {ids, name}',
  'Motion layers: transform adds anchorX/anchorY (offset from layer center, px) and parent (clip id).',
  '- add_shape {shape:{type: rect|ellipse|polygon|star|line|path, width, height, radius, sides, points, innerRadius, path:{closed, vertices:[[x,y]], in, out}, fill:{color}|{gradient:{type,stops,angle}}, stroke:{color,width,dash}, trim:{start,end,offset}}, track, start, dur, set?}',
  '- add_null {track, start, dur, name}  - parent {id, parent|null}',
  '- add_mask {id, mask:{type: rect|ellipse|path, x, y, w, h, path, mode: add|subtract|intersect, inverted, feather, expansion, opacity}}  - update_mask {id, mask, set}  - delete_mask {id, mask}',
  '- matte {id, matte:{mode: alpha|alphaInverted|luma|lumaInverted, source?}|null}  (track matte from the layer above)',
  '- expression {id|ids, prop, expr|null}  e.g. "wiggle(2, 30)", "value + sin(time*3)*50", "loopOut(\"cycle\")", "layer(\"Logo\").x + 200"; animatable dotted props too: shape.width, shape.trim.end, mask.mk1.feather',
  'Node graphs (Resolve-style color/compositing; default graph source→primary→output, primary = the clip grade):',
  '- node_add {id, node:{type: corrector|parallel|layerMixer|key|lut|blur|sharpen|glow, grade?, qualifier?:{hue:[lo,hi], sat, lum, soft, invert}, window?:{type: circle|rect|linear|polygon, x, y, w, h, rotation, softness, invert}}, after?, parallel?}',
  '- node_update {id, node, set}  - node_delete {id, node}  - node_link {id, from, to, input}  - node_unlink {id, to, input}  - nodes_reset {id}',
  '- make_multicam {srcs, offsets?, labels?, track, start}  - multicam_cut {id, at, angle}',
  '- add_caption {text, start, dur, track?}  - captions {items:[{t, end, text, words?:[{t,end,text}]}], track?, replace?, style?, burnIn?}  words are timeline seconds; with words, a cut drops the cut words from the caption text, and without them the text never changes. Use captions for subtitles, not titles: a title keeps its text when a cut shortens it.  (caption tracks draw when burnIn is true)',
].join('\n')

// ---------------------------------------------------------------- v3: compositions, motion, nodes, multicam, captions

const DEFAULT_SHAPE = { type: 'rect', width: 480, height: 270, radius: 24, fill: { color: '#f5b942' } }

/** The graph a clip renders through when it has none: its source, its primary grade, out. */
export function defaultNodes() {
  return {
    list: [
      { id: 'n1', type: 'source', x: 0, y: 0 },
      { id: 'n2', type: 'primary', x: 160, y: 0 },
      { id: 'n3', type: 'output', x: 320, y: 0 },
    ],
    links: [
      { from: 'n1', to: 'n2', input: 0 },
      { from: 'n2', to: 'n3', input: 0 },
    ],
  }
}

/** Node graph layout grid, in graph units (node x, y are the box's top-left). */
export const NODE_COL = 160
export const NODE_ROW = 84

/**
 * Lays the graph out left to right: a node's column is its longest path from a root,
 * the main chain (each node's first input, back from the output) holds row 0, other
 * inputs open rows below. Returns Map id → { x, y }.
 */
export function layoutNodes(graph) {
  const ids = graph.list.map(n => n.id)
  const inputs = id => graph.links.filter(l => l.to === id && ids.includes(l.from)).sort((a, b) => (a.input ?? 0) - (b.input ?? 0)).map(l => l.from)
  // Columns: longest path from any root, over every node (dangling ones too).
  const depth = new Map()
  const visiting = new Set()
  const depthOf = id => {
    if (depth.has(id)) return depth.get(id)
    if (visiting.has(id)) return 0
    visiting.add(id)
    const d = Math.max(-1, ...inputs(id).map(depthOf)) + 1
    visiting.delete(id)
    depth.set(id, d)

    return d
  }
  ids.forEach(depthOf)
  // Rows: walk back from the output; input 0 keeps the row, other inputs open new rows.
  const row = new Map()
  let nextRow = 1
  const assign = (id, r) => {
    if (row.has(id)) return
    row.set(id, r)
    inputs(id).forEach((from, i) => assign(from, i === 0 ? r : nextRow++))
  }
  const out = graph.list.find(n => n.type === 'output')
  if (out) assign(out.id, 0)
  // Unreachable nodes: their own chains, below everything else.
  for (const n of [...graph.list].sort((a, b) => depth.get(b.id) - depth.get(a.id))) if (!row.has(n.id)) assign(n.id, nextRow++)
  // Resolve collisions in a cell by pushing down.
  const taken = new Set()
  const pos = new Map()
  for (const n of [...graph.list].sort((a, b) => depth.get(a.id) - depth.get(b.id) || row.get(a.id) - row.get(b.id))) {
    const col = depth.get(n.id)
    let r = row.get(n.id)
    while (taken.has(`${col}:${r}`)) r++
    taken.add(`${col}:${r}`)
    pos.set(n.id, { x: col * NODE_COL, y: r * NODE_ROW })
  }

  return pos
}

/** Nodes in evaluation order (inputs before the nodes that read them); throws on a cycle. */
export function nodeOrder(graph) {
  const byId = new Map(graph.list.map(n => [n.id, n]))
  const order = []
  const state = new Map()
  const visit = id => {
    if (state.get(id) === 2) return
    if (state.get(id) === 1) throw new Error('the node graph has a loop')
    state.set(id, 1)
    for (const l of graph.links) if (l.to === id && byId.has(l.from)) visit(l.from)
    state.set(id, 2)
    order.push(byId.get(id))
  }
  const out = graph.list.find(n => n.type === 'output')
  if (!out) throw new Error('the node graph has no output')
  visit(out.id)

  return order
}

function nodeIdFor(graph) {
  let max = 0
  for (const n of graph.list) max = Math.max(max, Number(String(n.id).slice(1)) || 0)

  return `n${max + 1}`
}

const SHAPE_DEFAULTS = {
  rect: { width: 480, height: 270, radius: 0 },
  ellipse: { width: 320, height: 320 },
  polygon: { sides: 6, radius: 180 },
  star: { points: 5, radius: 200, innerRadius: 90 },
  line: { width: 600, height: 0 },
  path: { path: { closed: true, vertices: [[-100, -100], [100, -100], [0, 120]] } },
}

function applyMotionOp(p, op, ctx) {
  const { log, created, clipOf, minDur } = ctx
  const timeOf = () => creationStart(op.start, p.fps)
  const videoTrack = dur => visualCreationTrack(p, op.track, true, { start: timeOf(), dur })
  switch (op.op) {
    // compositions (After Effects precomps, Final Cut compound clips)
    case 'add_comp': {
      const id = nextId(p, 'k')
      p.comps[id] = {
        id,
        name: op.name ?? `Comp ${Object.keys(p.comps).length + 1}`,
        width: op.width ?? p.width,
        height: op.height ?? p.height,
        fps: op.fps ?? p.fps,
        ...(op.duration ? { duration: op.duration } : {}),
        background: op.background ?? 'transparent',
        markers: [],
        tracks: [
          { id: 'V1', kind: 'video', name: 'Layer 1', clips: [] },
          { id: 'V2', kind: 'video', name: 'Layer 2', clips: [] },
          { id: 'V3', kind: 'video', name: 'Layer 3', clips: [] },
          { id: 'A1', kind: 'audio', name: 'Audio', volume: 0, pan: 0, clips: [] },
        ],
      }
      created.push(id)
      log.push(`new composition ${id} "${p.comps[id].name}"`)

      return true
    }
    case 'update_comp': {
      const comp = p.comps[op.target]
      if (!comp) throw new Error(`no composition ${op.target}`)
      const { tracks: _t, id: _i, ...set } = op.set ?? {}
      deepMerge(comp, set)
      log.push(`updated composition ${op.target}`)

      return true
    }
    case 'delete_comp': {
      const users = [...(p.__rootTracks ?? p.tracks), ...Object.values(p.comps).flatMap(k => k.tracks)].flatMap(t => t.clips).filter(c => c.kind === 'comp' && c.comp === op.target)
      if (users.length) throw new Error(`composition ${op.target} is used by ${users.map(c => c.id).join(', ')}`)
      const removed = (p.comps[op.target]?.tracks ?? []).flatMap(t => t.clips)
      delete p.comps[op.target]
      unparentFrom(p, removed)
      log.push(`deleted composition ${op.target}`)

      return true
    }
    case 'comp_clip': {
      const comp = p.comps[op.target]
      if (!comp) throw new Error(`no composition ${op.target}`)
      const here = p.compId ?? (p.__rootTracks ? Object.keys(p.comps).find(k => p.comps[k].tracks === p.tracks) : null)
      if (here && compContains(p, op.target, here)) throw new Error('a composition cannot contain itself')
      const start = timeOf()
      const dur = creationDur(start, op.dur, compDuration(comp), p.fps)
      const track = videoTrack(dur)
      const id = nextId(p, 'c')
      track.clips.push({ id, kind: 'comp', comp: op.target, start, dur, in: 0, label: comp.name, ...(op.set ?? {}) })
      sortTrack(track)
      created.push(id)
      log.push(`placed composition ${op.target} as ${id}`)

      return true
    }
    case 'precompose': {
      const uniqueIds = [...new Set(Array.isArray(op.ids) ? op.ids : [])]
      if (!uniqueIds.length) throw new Error('precompose needs at least one clip')
      const picks = uniqueIds.map(id => clipOf(id))
      const t0 = Math.min(...picks.map(x => x.clip.start))
      const t1 = Math.max(...picks.map(x => clipEnd(x.clip)))
      const id = nextId(p, 'k')
      const order = p.tracks.map(t => t.id)
      // The composition clip goes on a host track whose settings then apply to everything in the
      // composition. That is the top picked video track that is shown (a hidden one would hide the
      // shown clips, and a hidden layer has no visible place in the stack). With no video clip it is
      // a picked audio track that leaves sound as it is: not muted, no volume, pan or effects, and
      // heard under any solo.
      const videoTracks = picks.filter(x => x.track.kind === 'video').map(x => x.track).sort((a, b) => order.indexOf(b.id) - order.indexOf(a.id))
      const soloed = p.tracks.some(t => t.kind === 'audio' && t.solo)
      const plainMix = t => !t.muted && !t.volume && !t.pan && !(Array.isArray(t.fx) && t.fx.some(fx => fx && fx.enabled !== false)) && (!soloed || t.solo)
      const host = videoTracks.find(t => !t.hidden) ?? videoTracks[0] ?? picks.map(x => x.track).find(t => t.kind === 'audio' && plainMix(t)) ?? picks[0].track
      // Track volume in dB as the mix applies it: audio-plan.js clamps every bus to -120..48 dB.
      const busDb = v => Number.isFinite(v) ? Math.max(-120, Math.min(48, v)) : 0
      const hostVolume = busDb(host.volume)
      const tracks = []
      for (const { track, clip } of picks) {
        let tt = tracks.find(x => x.id === track.id)
        if (!tt) {
          // Each track inside keeps the settings of the track its clips came from (mute, hide,
          // volume, pan, effects, solo, caption burn-in and style), so the precomposition looks and
          // sounds as before. The host track still applies its own settings to the composition clip,
          // so its copy keeps only its solo, which makes the same tracks heard inside. The other
          // copies take the host's volume off theirs, so it counts once. The edit lock is not a
          // playback setting and stays outside.
          const { clips: _clips, locked: _locked, ...settings } = track
          if (track === host) tt = { id: track.id, kind: track.kind, name: track.name, ...(track.solo ? { solo: true } : {}), clips: [] }
          else {
            tt = { ...sanitizeClone(settings), clips: [] }
            if (hostVolume && track.kind !== 'caption') tt.volume = round(busDb(tt.volume) - hostVolume)
          }
          tracks.push(tt)
        }
        track.clips = track.clips.filter(c => c !== clip)
        const inner = { ...clip }
        setClipStart(inner, clip.start - t0, p.fps)
        tt.clips.push(inner)
      }
      tracks.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))
      for (const tt of tracks) sortTrack(tt)
      const compStart = snapStart(t0, p.fps)
      const compEnd = snapEdge(t1, p.fps)
      const compDur = round(Math.max(1e-5, compEnd - compStart), 5)
      p.comps[id] = { id, name: op.name ?? 'Precomp', width: p.width, height: p.height, fps: p.fps, duration: snapEdge(t1 - t0, p.fps), background: 'transparent', markers: [], tracks }
      const clipId = nextId(p, 'c')
      host.clips.push({ id: clipId, kind: 'comp', comp: id, start: compStart, dur: compDur, in: 0, label: p.comps[id].name })
      sortTrack(host)
      created.push(id, clipId)
      log.push(`precomposed ${uniqueIds.join(', ')} into ${id} (${clipId})`)

      return true
    }
    // motion layers
    case 'add_shape': {
      const dur = op.dur ?? 5
      if (!Number.isFinite(dur) || dur <= 0) throw new Error('shape duration must be a finite positive number')
      const type = op.shape?.type ?? 'rect'
      if (!Object.hasOwn(SHAPE_DEFAULTS, type)) throw new Error(`shape type must be one of ${Object.keys(SHAPE_DEFAULTS).join(', ')}`)
      const start = timeOf()
      const snappedDur = spanDur(start, Math.max(minDur, dur), p.fps)
      const track = videoTrack(snappedDur)
      const id = nextId(p, 'c')
      const shape = { ...structuredClone(DEFAULT_SHAPE), ...SHAPE_DEFAULTS[type], ...structuredClone(op.shape ?? {}), type }
      track.clips.push({ id, kind: 'shape', start, dur: snappedDur, shape, label: op.name ?? `${type[0].toUpperCase()}${type.slice(1)}`, ...structuredClone(op.set ?? {}) })
      sortTrack(track)
      created.push(id)
      log.push(`added ${type} shape ${id}`)

      return true
    }
    case 'add_null': {
      const start = timeOf()
      const dur = creationDur(start, op.dur, 10, p.fps)
      const track = videoTrack(dur)
      const id = nextId(p, 'c')
      track.clips.push({ id, kind: 'null', start, dur, label: op.name ?? 'Null', ...structuredClone(op.set ?? {}) })
      sortTrack(track)
      created.push(id)
      log.push(`added null ${id}`)

      return true
    }
    case 'add_mask': {
      const { clip } = clipOf(op.id)
      clip.masks ??= []
      const id = `mk${clip.masks.reduce((m, x) => Math.max(m, Number(String(x.id).slice(2)) || 0), 0) + 1}`
      clip.masks.push({ id, type: 'rect', mode: 'add', feather: 0, expansion: 0, opacity: 1, inverted: false, ...structuredClone(op.mask ?? {}) })
      created.push(id)
      log.push(`added mask ${id} to ${op.id}`)

      return true
    }
    case 'update_mask': {
      const { clip } = clipOf(op.id)
      const m = clip.masks?.find(x => x.id === op.mask)
      if (!m) throw new Error(`no mask ${op.mask} on ${op.id}`)
      deepMerge(m, op.set ?? {})
      log.push(`updated mask ${op.mask} on ${op.id}`)

      return true
    }
    case 'delete_mask': {
      const { clip } = clipOf(op.id)
      clip.masks = (clip.masks ?? []).filter(x => x.id !== op.mask)
      if (!clip.masks.length) delete clip.masks
      dropAnimated(clip, [`mask.${op.mask}.`])
      log.push(`deleted mask ${op.mask} on ${op.id}`)

      return true
    }
    case 'matte': {
      const { clip } = clipOf(op.id)
      if (op.matte === null) delete clip.matte
      else {
        const mode = op.matte?.mode ?? 'alpha'
        if (!MATTE_MODES.includes(mode)) throw new Error(`matte mode must be one of ${MATTE_MODES.join(', ')}`)
        if (op.matte?.source !== undefined && op.matte.source !== null) checkMatteSource(p, clip, op.matte.source)
        clip.matte = { mode, ...(op.matte?.source ? { source: op.matte.source } : {}) }
      }
      log.push(op.matte === null ? `removed matte on ${op.id}` : `matte ${clip.matte.mode} on ${op.id}`)

      return true
    }
    case 'parent': {
      const { clip } = clipOf(op.id)
      if (op.parent === null) {
        delete clip.parent
        delete clip.parentRef
        log.push(`unparented ${op.id}`)

        return true
      }
      const target = findClip(p, op.parent)
      if (!target) throw new Error(`no clip ${op.parent}`)
      for (let cur = target.clip, n = 0; cur; cur = cur.parent ? findClip(p, cur.parent)?.clip : null, n++) {
        if (cur.id === clip.id || n > 64) throw new Error('parenting would make a loop')
      }
      clip.parent = op.parent
      // Remember the parent's transform now: the child follows the parent's motion
      // relative to this pose, so parenting never makes the child jump.
      const pc = target.clip
      const local = Math.max(0, Math.min(pc.dur, (op.at ?? pc.start) - pc.start))
      clip.parentRef = Object.fromEntries(['x', 'y', 'scale', 'scaleX', 'scaleY', 'rotation', 'anchorX', 'anchorY'].map(k => [k, round(valueAt(p, pc, k, local), 4)]))
      log.push(`parented ${op.id} to ${op.parent}`)

      return true
    }
    case 'expression': {
      const ids = Array.isArray(op.ids) ? op.ids : [op.id]
      for (const id of ids) {
        const { clip } = clipOf(id)
        if (op.expr === null || op.expr === '') {
          delete clip.expr?.[op.prop]
          if (clip.expr && !Object.keys(clip.expr).length) delete clip.expr
        } else {
          const err = checkExpr(op.expr)
          if (err) throw new Error(`expression error: ${err}`)
          ;(clip.expr ??= {})[op.prop] = op.expr
        }
      }
      log.push(op.expr ? `expression on ${ids.join(', ')}.${op.prop}: ${op.expr}` : `removed expression on ${ids.join(', ')}.${op.prop}`)

      return true
    }
    // node graphs (Resolve color nodes, Fusion-style compositing)
    case 'node_add': {
      const { clip } = clipOf(op.id)
      const g = (clip.nodes ??= defaultNodes())
      const type = op.node?.type ?? 'corrector'
      if (!NODE_TYPES.includes(type) || type === 'source' || type === 'output') throw new Error(`node type must be one of ${NODE_TYPES.filter(t => t !== 'source' && t !== 'output').join(', ')}`)
      const id = nodeIdFor(g)
      const node = { ...structuredClone(op.node ?? {}), id, type }
      const out = g.list.find(n => n.type === 'output')
      const afterId = op.after ?? g.links.find(l => l.to === out.id)?.from
      const after = g.list.find(n => n.id === afterId) ?? out
      const placed = Number.isFinite(node.x) && Number.isFinite(node.y)
      if (!placed) { node.x = (after.x ?? 0) + 80; node.y = after.y ?? 0 }
      g.list.push(node)
      if (op.parallel) {
        // Feed the new node from the same input as `after`, unlinked: the caller wires it into a mixer.
        g.links.push({ from: g.links.find(l => l.to === afterId)?.from ?? 'n1', to: id, input: 0 })
      } else {
        // Serial insert: after → node → whatever after fed.
        for (const l of g.links) if (l.from === afterId) l.from = id
        g.links.push({ from: afterId, to: id, input: 0 })
      }
      nodeOrder(g)
      // A node without a position gets the tidy left-to-right layout the Color page uses, so a
      // second corrector never lands on top of the first or of the output.
      if (!placed) for (const [nid, pos] of layoutNodes(g)) Object.assign(g.list.find(n => n.id === nid), pos)
      created.push(id)
      log.push(`added ${type} node ${id} to ${op.id}`)

      return true
    }
    case 'node_update': {
      const { clip } = clipOf(op.id)
      const n = clip.nodes?.list.find(x => x.id === op.node)
      if (!n) throw new Error(`no node ${op.node} on ${op.id}`)
      const { id: _i, type: _t, ...set } = op.set ?? {}
      deepMerge(n, set)
      log.push(`updated node ${op.node} on ${op.id}`)

      return true
    }
    case 'node_delete': {
      const { clip } = clipOf(op.id)
      const g = clip.nodes
      const n = g?.list.find(x => x.id === op.node)
      if (!n) throw new Error(`no node ${op.node} on ${op.id}`)
      if (n.type === 'source' || n.type === 'output') throw new Error('the source and output nodes stay')
      const feed = g.links.find(l => l.to === n.id && l.input === 0)?.from
      g.links = g.links.filter(l => l.to !== n.id)
      for (const l of g.links) if (l.from === n.id) l.from = feed ?? 'n1'
      g.list = g.list.filter(x => x !== n)
      dropAnimated(clip, [`node.${n.id}.`])
      log.push(`deleted node ${op.node} on ${op.id}`)

      return true
    }
    case 'node_link': {
      const { clip } = clipOf(op.id)
      const g = (clip.nodes ??= defaultNodes())
      for (const nid of [op.from, op.to]) if (!g.list.some(x => x.id === nid)) throw new Error(`no node ${nid}`)
      const input = op.input ?? 0
      g.links = g.links.filter(l => !(l.to === op.to && l.input === input))
      g.links.push({ from: op.from, to: op.to, input })
      nodeOrder(g)
      log.push(`linked ${op.from} → ${op.to}[${input}] on ${op.id}`)

      return true
    }
    case 'node_unlink': {
      const { clip } = clipOf(op.id)
      if (clip.nodes) clip.nodes.links = clip.nodes.links.filter(l => !(l.to === op.to && l.input === (op.input ?? 0)))
      log.push(`unlinked ${op.to}[${op.input ?? 0}] on ${op.id}`)

      return true
    }
    case 'nodes_reset': {
      const { clip } = clipOf(op.id)
      delete clip.nodes
      dropAnimated(clip, ['node.'])
      log.push(`reset nodes on ${op.id}`)

      return true
    }
    // multicam (angles synced by offset; cuts choose the angle over time)
    case 'make_multicam': {
      const srcs = op.srcs ?? []
      if (srcs.length < 2) throw new Error('a multicam clip needs at least two angles')
      for (const src of srcs) if (!p.assets[src]) throw new Error(`import ${src} first`)
      const offsets = op.offsets ?? srcs.map(() => 0)
      const angles = srcs.map((src, i) => ({ src, offset: offsets[i] ?? 0, label: op.labels?.[i] ?? `Angle ${i + 1}` }))
      const dur = Math.min(...angles.map(a => (p.assets[a.src].duration ?? 10) - a.offset))
      const start = timeOf()
      const length = creationDur(start, op.dur, dur, p.fps)
      const track = videoTrack(length)
      const id = nextId(p, 'c')
      track.clips.push({ id, kind: 'multicam', angles, cuts: [{ t: 0, angle: 0 }], audioAngle: op.audioAngle ?? 0, start, dur: length, in: 0, label: op.name ?? 'Multicam' })
      sortTrack(track)
      created.push(id)
      log.push(`multicam ${id} with ${angles.length} angles`)

      return true
    }
    case 'multicam_cut': {
      const { clip } = clipOf(op.id)
      if (clip.kind !== 'multicam') throw new Error(`${op.id} is not a multicam clip`)
      // A reversed clip plays its cuts backwards, so a cut here would switch the angles before the
      // playhead. The native Multicam panel refuses these clips too.
      if (clip.reverse) throw new Error(`${op.id} plays in reverse. Turn off Reverse to cut its angles.`)
      needNumber(op.at, 'multicam_cut needs a finite time in at')
      // `at` is a timeline time; `local: true` (the native panel) gives seconds after `in` on the
      // angles' clock, already scaled by speed. Cuts are stored on that clock, which runs at the
      // clip's speed, so a timeline time goes through multicamTime like the renderer's lookup does.
      const t = snapToFrame(op.local ? op.at + (clip.in ?? 0) : multicamTime(clip, op.at - clip.start), p.fps)
      if (!Number.isInteger(op.angle) || op.angle < 0 || op.angle >= clip.angles.length) throw new Error(`angle must be a whole number from 0 to ${clip.angles.length - 1}`)
      clip.cuts = [...clip.cuts.filter(c => Math.abs(c.t - t) > 1e-4), { t, angle: op.angle }].sort((a, b) => a.t - b.t)
      // Drop cuts that switch to the angle already showing.
      clip.cuts = clip.cuts.filter((c, i, all) => i === 0 || c.angle !== all[i - 1].angle)
      log.push(`cut ${op.id} to angle ${op.angle + 1} at ${round(t, 3)}s`)

      return true
    }
    // captions
    case 'add_caption':
    case 'captions': {
      let track = p.tracks.find(t => t.kind === 'caption' && (!op.track || t.id === op.track))
      // A new caption track takes the id the op names, so that id must be free.
      const taken = track ? null : p.tracks.find(t => t.id === op.track)
      if (taken) throw new Error(`${taken.id} is ${taken.kind === 'audio' ? 'an' : 'a'} ${taken.kind} track. Captions go on a caption track: leave track out, or name a new one such as C1`)
      if (!track) {
        track = { id: op.track ?? 'C1', kind: 'caption', name: 'Captions', burnIn: false, style: { font: 'Helvetica Neue', size: 52, color: '#ffffff', plate: '#000000aa', y: 0.88 }, clips: [] }
        p.tracks.push(track)
      }
      if (op.style) deepMerge(track.style, op.style)
      if (op.burnIn !== undefined) track.burnIn = Boolean(op.burnIn)
      const single = op.op === 'add_caption' ? creationStart(op.start, p.fps) : 0
      const items = op.op === 'add_caption' ? [{ t: single, end: single + creationDur(single, op.dur, 2, p.fps), text: op.text ?? '' }] : op.items ?? []
      if (!Array.isArray(items)) throw new Error('items must be a list of {t, end, text}')
      for (const [i, it] of items.entries()) {
        if (!Number.isFinite(it?.t)) throw new Error(`items[${i}] needs a finite time in t`)
        if (it.end != null && !Number.isFinite(it.end)) throw new Error(`items[${i}].end must be a finite time`)
      }
      if (op.replace) track.clips = []
      for (const given of items) {
        // A caption that starts before 0 keeps its end and starts at 0.
        const it = given.t < 0 ? { ...given, t: 0, end: given.end ?? given.t + 2 } : given
        const id = nextId(p, 'c')
        const start = snapToFrame(it.t, p.fps)
        const dur = it.end != null
          ? round(snapToFrame(Math.max(Math.round(start * p.fps) + 1, Math.round(it.end * p.fps)) / p.fps, p.fps) - start, 5)
          : spanDur(start, 2, p.fps)
        const words = Array.isArray(it.words) ? it.words.map(w => ({ ...structuredClone(w), t: round(w.t - start), end: round(w.end - start) })) : undefined
        track.clips.push({ id, kind: 'caption', text: String(it.text ?? ''), start, dur, ...(words ? { words } : {}), ...(it.source ? { source: structuredClone(it.source) } : {}), ...(it.style ? { style: structuredClone(it.style) } : {}) })
        created.push(id)
      }
      sortTrack(track)
      log.push(`${items.length} caption${items.length === 1 ? '' : 's'} on ${track.id}`)

      return true
    }
  }

  return false
}
