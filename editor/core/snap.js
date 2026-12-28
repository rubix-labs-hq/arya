// Indexed O(log N) timeline snap and edit-point navigation model.
// Inspired by NLE reference-counted snap models: builds a sorted point list once per project
// snapshot and excludes moving clips together with all of their linked partners during drags.

import { clipEnd, duration } from './project.js'

const SNAP_EPS = 1e-5
const QUANT = 1e5
const keyOf = t => Math.round(t * QUANT)

/**
 * Expands a set of moving clip ids to include all linked partners on unlocked tracks,
 * so dragging or trimming a clip never snaps to its own linked partner's prior edge.
 */
export function expandedExcludeIds(project, excludeIds = [], linked = true) {
  const out = new Set(excludeIds)
  if (!linked || !out.size || !project?.tracks) return out
  const links = new Set()
  for (const t of project.tracks) {
    for (const c of t.clips ?? []) if (out.has(c.id) && c.link) links.add(c.link)
  }
  if (!links.size) return out
  for (const t of project.tracks) {
    if (t.locked) continue
    for (const c of t.clips ?? []) if (c.link && links.has(c.link)) out.add(c.id)
  }
  return out
}

/**
 * Builds a sorted, reference-counted snap index for a project view.
 * Each point tracks how many non-clip anchors (markers, range, 0, end, playhead) plus which
 * clip ids contributed it, enabling O(log N) lookups with dynamic clip exclusion.
 */
export function buildSnapIndex(project, { playhead = null, includeKeyframes = true, includeTransitions = true } = {}) {
  const buckets = new Map()
  const addAnchor = t => {
    if (!Number.isFinite(t) || t < 0) return
    const k = keyOf(t)
    let b = buckets.get(k)
    if (!b) { b = { t: k / QUANT, anchors: 0, clips: new Set() }; buckets.set(k, b) }
    b.anchors++
  }
  const addClipPoint = (t, clipId) => {
    if (!Number.isFinite(t) || t < 0) return
    const k = keyOf(t)
    let b = buckets.get(k)
    if (!b) { b = { t: k / QUANT, anchors: 0, clips: new Set() }; buckets.set(k, b) }
    b.clips.add(clipId)
  }

  addAnchor(0)
  if (playhead !== null) addAnchor(playhead)
  if (project) {
    addAnchor(duration(project))
    if (project.range) {
      addAnchor(project.range.in)
      addAnchor(project.range.out)
    }
    for (const m of project.markers ?? []) {
      addAnchor(m.t)
      if (m.dur > 0) addAnchor(m.t + m.dur)
    }
    for (const tr of project.tracks ?? []) {
      for (const c of tr.clips ?? []) {
        addClipPoint(c.start, c.id)
        addClipPoint(clipEnd(c), c.id)
        if (includeTransitions && c.transitionIn?.dur > 0) {
          addClipPoint(Math.max(0, c.start - c.transitionIn.dur / 2), c.id)
          addClipPoint(c.start + c.transitionIn.dur / 2, c.id)
        }
        if (includeKeyframes && c.anim) {
          for (const keys of Object.values(c.anim)) {
            if (!Array.isArray(keys)) continue
            for (const k of keys) {
              if (Number.isFinite(k?.[0])) addClipPoint(c.start + k[0], c.id)
            }
          }
        }
      }
    }
  }

  const points = [...buckets.values()].sort((a, b) => a.t - b.t)
  return { points }
}

function isActive(point, exclude) {
  if (point.anchors > 0) return true
  if (!exclude || !exclude.size) return point.clips.size > 0
  for (const id of point.clips) if (!exclude.has(id)) return true
  return false
}

function lowerBound(points, target) {
  let lo = 0, hi = points.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (points[mid].t < target) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * Returns the closest active snap point within `threshold` seconds of `target`, or null.
 */
export function closestSnap(index, target, threshold, exclude = null) {
  const points = index?.points
  if (!points?.length || !Number.isFinite(target) || !(threshold > 0)) return null
  const idx = lowerBound(points, target)
  let best = null
  let bestDist = threshold
  for (let i = idx; i < points.length; i++) {
    const d = points[i].t - target
    if (d > bestDist) break
    if (isActive(points[i], exclude)) { best = points[i].t; bestDist = d; break }
  }
  for (let i = idx - 1; i >= 0; i--) {
    const d = target - points[i].t
    if (d > bestDist) break
    if (isActive(points[i], exclude)) { best = points[i].t; bestDist = d; break }
  }
  return best
}

/** Returns the next active snap point strictly after `t + eps`, or undefined. */
export function nextSnap(index, t, eps = 1e-3, exclude = null) {
  const points = index?.points
  if (!points?.length || !Number.isFinite(t)) return undefined
  for (let i = lowerBound(points, t + eps); i < points.length; i++) {
    if (points[i].t > t + eps && isActive(points[i], exclude)) return points[i].t
  }
  return undefined
}

/** Returns the previous active snap point strictly before `t - eps`, or undefined. */
export function prevSnap(index, t, eps = 1e-3, exclude = null) {
  const points = index?.points
  if (!points?.length || !Number.isFinite(t)) return undefined
  for (let i = lowerBound(points, t - eps) - 1; i >= 0; i--) {
    if (points[i].t < t - eps && isActive(points[i], exclude)) return points[i].t
  }
  return undefined
}
