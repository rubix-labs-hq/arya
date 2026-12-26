// Project-open dependency auditor (inspired by NLE document checkers):
// checks missing media (distinguishing offline originals that still have playable proxies),
// missing .cube LUTs, unverified title/caption fonts, VFR media warnings, and structural invariants.

import { BUNDLED_FONTS, SYSTEM_FONTS } from './fonts.js'
import { validateProjectInvariants } from './project.js'

const KNOWN_FONTS = new Set([...BUNDLED_FONTS, ...SYSTEM_FONTS].map(f => f.toLowerCase()))

function collectLutsAndFonts(project) {
  const luts = new Map()
  const fonts = new Map()
  const addLut = (lut, clipId) => {
    if (typeof lut !== 'string' || !lut.trim()) return
    const list = luts.get(lut) ?? []
    list.push(clipId)
    luts.set(lut, list)
  }
  const addFont = (font, ownerId) => {
    if (typeof font !== 'string' || !font.trim()) return
    const key = font.trim()
    const list = fonts.get(key) ?? []
    list.push(ownerId)
    fonts.set(key, list)
  }
  const visitTracks = tracks => {
    for (const track of tracks ?? []) {
      if (track.kind === 'caption' && track.style?.font) addFont(track.style.font, track.id)
      for (const clip of track.clips ?? []) {
        if (clip.grade?.lut) addLut(clip.grade.lut, clip.id)
        for (const node of clip.nodes?.list ?? []) {
          if (node?.lut) addLut(node.lut, clip.id)
          if (node?.grade?.lut) addLut(node.grade.lut, clip.id)
        }
        if (clip.title?.font) addFont(clip.title.font, clip.id)
      }
    }
  }
  visitTracks(project?.tracks)
  for (const comp of Object.values(project?.comps ?? {})) visitTracks(comp?.tracks)
  return { luts, fonts }
}

/**
 * Audits a project's external dependencies and structural invariants.
 * `exists(relPath)` returns whether a project-relative path exists on disk.
 */
export function checkProjectDependencies(project, { exists = () => true, knownFonts = KNOWN_FONTS } = {}) {
  const missingMedia = []
  const missingProxies = []
  const vfrMedia = []
  const missingLuts = []
  const unknownFonts = []
  const invariantErrors = []

  try { validateProjectInvariants(project) }
  catch (error) { invariantErrors.push(error.message) }

  for (const [src, asset] of Object.entries(project?.assets ?? {})) {
    const originalPresent = Boolean(exists(src))
    const proxyPresent = typeof asset?.proxy === 'string' && Boolean(asset.proxy) && Boolean(exists(asset.proxy))
    if (!originalPresent) {
      missingMedia.push({
        src,
        status: proxyPresent ? 'missing-original-has-proxy' : 'missing',
        proxy: asset?.proxy ?? null,
        size: asset?.size ?? null,
        partialSHA256: asset?.partialSHA256 ?? null,
      })
    } else if (typeof asset?.proxy === 'string' && asset.proxy && !proxyPresent) {
      missingProxies.push({ src, proxy: asset.proxy })
    }
    if (asset?.vfr) vfrMedia.push({ src, fps: asset.fps ?? null })
  }

  const { luts, fonts } = collectLutsAndFonts(project)
  for (const [lut, clips] of luts) {
    if (!exists(lut)) missingLuts.push({ path: lut, clips: [...new Set(clips)] })
  }
  for (const [font, owners] of fonts) {
    if (!knownFonts.has(font.toLowerCase())) unknownFonts.push({ font, owners: [...new Set(owners)] })
  }

  const ok = !missingMedia.length && !missingLuts.length && !invariantErrors.length
  return { ok, missingMedia, missingProxies, vfrMedia, missingLuts, unknownFonts, invariantErrors }
}
