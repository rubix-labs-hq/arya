// Timeline and caption files in the hosted editor. The formats live in core/interchange.js and
// core/edl.js. This module turns stored copies (media/<id>-<name>) into names another editor can
// relink, and finds the project's own media again when a timeline comes back.

import { toEDL } from '../../core/edl.js'
import { captionItems, fromFCPXML, fromOTIO, parseSRT, parseVTT, toFCPXML, toOTIO, toSRT, toVTT } from '../../core/interchange.js'
import { compView, projectFileReferences, RETAINED_ORIGINALS } from '../../core/project.js'
import { admitBackupProject, MAX_CLIPS } from './project-admission.js'

export const FORMATS = ['fcpxml', 'otio', 'edl', 'srt', 'vtt']
export const MAX_INTERCHANGE_BYTES = 64 * 1024 * 1024
const MEDIA_KEYS = new Set(['src', 'proxy', 'lut'])
// These formats name media by absolute path, and the browser has no folder to give.
const ROOT = '/Arya'

const basename = value => String(value ?? '').split(/[\\/]/).filter(Boolean).pop() ?? ''
const sameName = value => basename(value).normalize('NFC').toLowerCase()

/** The project with every media path given by `rename`; `null` drops the reference, and so does `skip(key)`. */
function withMedia(project, rename, skip = () => false) {
  const visit = value => {
    if (Array.isArray(value)) return value.map(visit)
    if (!value || typeof value !== 'object') return value
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      if (skip(key)) continue
      const path = MEDIA_KEYS.has(key) && typeof item === 'string' && item ? rename(item, key) : undefined
      if (path === null) continue
      out[key] = path ?? visit(item)
    }
    return out
  }
  const { assets = {}, ...rest } = project, renamed = {}
  for (const [src, asset] of Object.entries(assets)) renamed[rename(src, 'src') ?? src] = visit(asset)
  return { ...visit(rest), assets: renamed }
}

const originalName = (src, asset) => basename(asset?.originalPath) || asset?.name || basename(src)

/** The name each file had when it was added, so another editor can find the original. */
function originalNames(assets) {
  const entries = Object.entries(assets).map(([src, asset]) => [src, originalName(src, asset)])
  const names = new Map(), real = new Set(entries.map(([, name]) => sameName(name))), taken = new Set()
  for (const [src, name] of entries) {
    const dot = name.lastIndexOf('.'), stem = dot > 0 ? name.slice(0, dot) : name, extension = dot > 0 ? name.slice(dot) : ''
    let free = name
    // A numbered name must not be another file's real one.
    for (let n = 2; taken.has(sameName(free)) || free !== name && real.has(sameName(free)); n++) free = `${stem}-${n}${extension}`
    taken.add(sameName(free)); names.set(src, `media/${free}`)
  }
  return names
}

/** Writes the open timeline (or a composition) as text. Returns { name, text, warnings }. */
export function exportInterchange(current, { format, track, comp } = {}) {
  if (!FORMATS.includes(format)) throw new Error('Choose FCPXML, OpenTimelineIO, EDL, SRT or WebVTT.')
  if (comp && !Object.hasOwn(current.comps ?? {}, comp)) throw new Error('This composition is no longer in the project.')
  const names = originalNames(current.assets), project = withMedia(current, src => names.get(src))
  // Which stored copy each file is, so this browser finds it again whatever the file is called.
  for (const [src, name] of names) project.assets[name].browserCopy = src
  const view = comp ? { ...compView(project, comp), name: project.comps[comp].name } : project
  const warnings = []
  let text
  if (format === 'fcpxml') text = toFCPXML(view, ROOT, { warnings })
  else if (format === 'otio') text = `${JSON.stringify(toOTIO(view, ROOT, { warnings }), null, 4)}\n`
  else if (format === 'edl') text = toEDL(view, ROOT, { warnings, track })
  else {
    if (!captionItems(view, track).length) throw new Error('There are no captions to export. Add one in the Captions tab first.')
    text = format === 'srt' ? toSRT(view, track) : toVTT(view, track)
  }
  const stem = String(view.name ?? '').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^[.-]+|-+$/g, '').slice(0, 120) || 'arya'
  return { name: `${stem}.${format}`, text, warnings }
}

/**
 * Finds each incoming file among the project's own media: by the stored copy an export from this
 * browser names, or by a file name that only one file has on both sides and whose length agrees.
 * Anything else is missing, because the wrong footage is worse than a file to relink.
 */
function matchMedia(incoming, held, warnings, uuid) {
  const byName = new Map(), asked = new Map(), paths = new Map(), missing = []
  const add = (map, key, src) => map.set(key, [...map.get(key) ?? [], src])
  for (const [src, asset] of Object.entries(held)) for (const key of new Set([sameName(asset.originalPath), sameName(asset.name)])) if (key) add(byName, key, src)
  for (const src of Object.keys(incoming)) add(asked, sameName(src), src)
  for (const [src, asset] of Object.entries(incoming)) {
    if (Object.hasOwn(held, asset.browserCopy ?? '')) { paths.set(src, asset.browserCopy); continue }
    const name = basename(src), found = byName.get(sameName(src)) ?? []
    if (found.length === 1 && asked.get(sameName(src)).length === 1) {
      const lengths = [asset.duration, held[found[0]].duration]
      if (!lengths.every(Number.isFinite) || Math.abs(lengths[0] - lengths[1]) <= 1) { paths.set(src, found[0]); continue }
      warnings.push(`${name} in Media has a different length from the one in this timeline. Relink it to choose the right file.`)
    } else if (found.length) warnings.push(`More than one file is named ${name}. Relink it to choose the right one.`)
    const path = `media/${uuid()}-${name.replace(/[\u0000-\u001f/\\]/g, '_').slice(0, 180) || 'media'}`
    paths.set(src, path); missing.push(path)
  }
  return { paths, missing }
}

/**
 * Reads a chosen file. Captions come back as { captions }. A timeline comes back as { project,
 * missing, warnings }: media the current project holds is matched by file name, and anything else
 * is listed as missing so it can be relinked.
 */
export function readInterchange(name, text, current, uuid = () => crypto.randomUUID()) {
  if (typeof text !== 'string' || text.length > MAX_INTERCHANGE_BYTES) throw new Error('Choose a timeline or caption file of at most 64 MB.')
  if (/\.(srt|vtt)$/i.test(name)) {
    const captions = /\.vtt$/i.test(name) ? parseVTT(text) : parseSRT(text)
    if (!captions.length) throw new Error(`No captions found in ${name}.`)
    const clips = [current, ...Object.values(current.comps ?? {})].flatMap(scope => scope.tracks).reduce((count, track) => count + track.clips.length, 0)
    if (clips + captions.length > MAX_CLIPS) throw new Error(`${name} has ${captions.length} captions. A browser project holds up to ${MAX_CLIPS} clips and captions, and this one has ${clips}. Split the file and import a part of it.`)
    return { captions }
  }
  const warnings = []
  let incoming
  if (/\.otio$/i.test(name)) incoming = fromOTIO(text, ROOT, { warnings })
  else if (/\.(fcpxml|xml)$/i.test(name)) {
    if (!/<fcpxml[\s>]/.test(text)) throw new Error(`${name} is not FCPXML. Final Cut Pro 7 and Premiere XML are not supported.`)
    incoming = fromFCPXML(text, ROOT, { warnings })
  } else throw new Error(`${name}: Arya reads .fcpxml, .otio, .srt and .vtt.`)

  // A file from another folder can list one source twice, by path and in Arya's own metadata.
  const used = new Set(projectFileReferences({ ...incoming, assets: {} }, { rendered: true }))
  incoming.assets = Object.fromEntries(Object.entries(incoming.assets).filter(([src]) => used.has(src)))
  const { paths, missing } = matchMedia(incoming.assets, current.assets ?? {}, warnings, uuid)

  let luts = 0, originals = 0
  const project = withMedia(incoming, (src, key) => {
    if (key === 'lut') { luts++; return null }
    return key === 'proxy' ? null : paths.get(src)
  }, key => RETAINED_ORIGINALS.has(key) && ++originals)
  if (luts) warnings.push('LUT files are not part of a timeline file. The clips that used one keep the rest of their grade.')
  if (originals) warnings.push('Clips with a rendered effect, such as optical flow or denoise, keep the rendered file. Undoing that effect needs the original project.')
  if (/^rec2020-/.test(project.colorSpace)) {
    project.colorSpace = 'rec709'
    warnings.push('This is an HDR timeline. The browser editor works in SDR, so its colors will look different here.')
  }
  for (const [src, path] of paths) {
    if (Object.hasOwn(current.assets ?? {}, path)) project.assets[path] = current.assets[path]
    else {
      const { browserCopy, ...asset } = project.assets[path]
      project.assets[path] = { ...asset, name: basename(src), originalPath: basename(src) }
    }
  }
  // Media this timeline does not use stays, and so do saved library items and node presets, which
  // timeline files do not carry.
  project.assets = { ...current.assets, ...project.assets }
  if (current.library?.items?.length && !project.library?.items?.length) project.library = current.library
  if (current.nodePresets && !Object.keys(project.nodePresets ?? {}).length) project.nodePresets = current.nodePresets
  // As plain JSON: the importers leave some absent fields as undefined.
  const plain = JSON.parse(JSON.stringify(project))
  // A project this editor could not back up again must not replace one that it can.
  try { admitBackupProject(structuredClone(plain), Object.keys(plain.assets)) }
  catch (error) { throw new Error(`${name} cannot be opened here. ${error.message.replace(/^Backup project: /, 'Reason: ')}.`) }
  return { project: plain, missing, warnings }
}
