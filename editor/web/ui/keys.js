// Keyboard: Final Cut Pro and DaVinci Resolve defaults where they agree, Resolve
// conventions for delete (Delete lifts, Shift-Delete ripples).

import { magneticOps, primaryTrack } from './magnetic.js'
import { applyOps, clipEnd, compView, duration, snapToFrame, sourceTime } from '/core/project.js'
import { player } from './engine-host.js'
import { api, edit, set, store, time, toast, viewProject } from './store.js'
import { copySelection } from './timeline.js'
import { sourcePlacementPlan } from './source-media.js'

export const SHORTCUTS = [
  ['Space', 'Play / pause'], ['J K L', 'Shuttle reverse / stop / forward (tap again to go faster)'], ['← →', 'Previous / next frame (⇧ one second)'],
  ['↑ ↓', 'Previous / next edit point'], ['Home / End', 'Start / end'], ['I / O', 'Mark in / out'], ['X', 'Mark the clip under the playhead'],
  ['⌥X', 'Clear in and out'], ['A', 'Select tool'], ['B', 'Blade tool'], ['T', 'Trim tool (ripple edges, roll edit points, slip bodies; ⌥ slides)'],
  ['Y', 'Slip tool'], ['U', 'Slide tool'], ['H', 'Hand tool'], ['S', 'Skimming on / off'], ['N', 'Snapping on / off'], ['⌘B', 'Blade at playhead (selected clips, or every track)'],
  ['⌫', 'Delete (ripple on magnetic V1)'], ['⇧⌫', 'Ripple delete'], ['M', 'Add marker'], ['⌥[ / ⌥]', 'Trim start / end to playhead'],
  [', .', 'Nudge selection one frame (⇧ ten)'], ['V', 'Enable / disable clip'], ['⌘T', 'Add cross dissolve'], ['⌥F', 'Freeze frame'],
  ['F', 'Match frame (open the source at this frame)'], ['E W D Q', 'Append / insert / overwrite / connect the source clip'],
  ['⌘C ⌘X ⌘V', 'Copy / cut / paste at playhead'], ['⌘D', 'Duplicate'], ['⌘A', 'Select all'], ['⌘Z ⇧⌘Z', 'Undo / redo'],
  ['⌘= ⌘-', 'Zoom timeline'], ['⇧Z', 'Zoom to fit'], ['⌘L', 'Loop playback'], ['⇧1 … ⇧6', 'Media, Edit, Motion, Color, Audio, Deliver pages'],
  ['Motion: F9 / P S R T A U / Q G Y', 'Easy ease · reveal properties · shape, pen and anchor tools'],
  ['⌘E', 'Export'], ['⌘,', 'Settings'], ['F6 / ⇧F6', 'Next / previous panel'], ['/', 'Ask Arya'], ['⌥-click', 'Reference anything to the assistant'], ['?', 'This list'],
]

// F6 and Shift+F6 walk the editor's regions in document order: top bar, media, viewer, inspector,
// timeline and the assistant on the Edit page, and top bar, page and assistant elsewhere.
export const LANDMARKS = '.topbar, .main > .page [role="region"][aria-label], .main > .page:not(:has([role="region"][aria-label])), #editor-assistant'
const LANDMARK_FOCUS = 'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])'

// From no region the first step lands on the first one, and a step back on the last.
export function landmarkStep(count, current, back = false) {
  if (!(count > 0)) return -1
  if (current < 0) return back ? count - 1 : 0
  return (current + (back ? -1 : 1) + count) % count
}

// Laid out and not under visibility: hidden, as the body of the minimized phone assistant is.
const landmarkShown = (el, doc) => el.getClientRects().length > 0 && (doc.defaultView ?? globalThis).getComputedStyle?.(el)?.visibility !== 'hidden'

/** Moves focus to the next region, or the previous one. Returns the region, or null when focus did not move there. */
export function cycleLandmark(back = false, doc = globalThis.document) {
  // An open dialog keeps focus: its own Tab order is the way around it.
  if ([...doc.querySelectorAll('[aria-modal="true"]')].some(el => el.getClientRects().length)) return null
  const shown = [...doc.querySelectorAll(LANDMARKS)].filter(el => el.getClientRects().length)
  // A labelled section inside a panel is part of that panel's stop, not a stop of its own.
  const regions = shown.filter(el => !shown.some(other => other !== el && other.contains(el)))
  const next = regions[landmarkStep(regions.length, regions.findIndex(el => el.contains(doc.activeElement)), back)]
  if (!next) return null
  // The assistant's stop is its text box. Minimized, that is hidden, and the stop is the first control still shown: Expand assistant.
  const field = next.id === 'editor-assistant' ? next.querySelector('textarea:not(:disabled)') : null
  const inside = (field && landmarkShown(field, doc) ? field : null) ?? [...next.querySelectorAll(LANDMARK_FOCUS)].find(el => landmarkShown(el, doc))
  if (!inside && !next.hasAttribute('tabindex')) next.setAttribute('tabindex', '-1')
  const target = inside ?? next
  target.focus()
  return doc.activeElement === target ? next : null
}

/**
 * F6 for the whole document. A key an input method is composing with belongs to it, and the key
 * is taken from the browser only once focus has moved. Returns whether it was.
 */
export function landmarkKey(e, doc = globalThis.document) {
  if (e.key !== 'F6' || e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey || store.settingsOpen || store.showKeys || store.assistantSharingReviewOpen) return false
  if (!cycleLandmark(e.shiftKey, doc)) return false
  e.preventDefault()
  return true
}

function sel() {
  return store.selection.filter(id => !id.startsWith('tr:'))
}

// Linked selection also picks up partners on locked tracks. The core rejects an edit that names
// a locked clip, so one locked partner would cancel the whole edit.
function editable(p) {
  const locked = new Set(p.tracks.filter(t => t.locked).flatMap(t => t.clips.map(c => c.id)))
  return sel().filter(id => !locked.has(id))
}

const unlinked = () => (store.linked ? {} : { unlinked: true })

function unlockedUnderPlayhead(p) {
  return p.tracks.filter(t => !t.locked).flatMap(t => t.clips.filter(c => c.start < time.t && clipEnd(c) > time.t)).map(c => c.id)
}

// The clip showing at the playhead, so a clip counts from its first frame (where the playhead
// rests at 00:00 and after a jump to a cut). A blade needs the strict test above: it cannot cut there.
function clipsUnderPlayhead(p) {
  return p.tracks.flatMap(t => t.clips.filter(c => c.start <= time.t && clipEnd(c) > time.t))
}

// An open menu owns the keyboard like a dialog does: M or ⌘B on a focused menu item must not edit the timeline under it.
const COMMAND_INPUTS = 'input, textarea, select, [contenteditable], [role="dialog"], [role="alertdialog"], dialog, [role="menu"]'

// A focused button, link or tab keeps the keys that operate it, and Delete and Backspace never
// remove clips from there. Every other shortcut still works after a click, so the person never has
// to click the timeline before typing a shortcut. viewer.js applies the same rule to Source keys.
const FOCUSABLE_CONTROLS = 'button, summary, a[href], [role="button"], [role="tab"]'
const CONTROL_KEYS = new Set([' ', 'Enter', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Backspace', 'Delete'])

export function runEditorCommand(command) {
  if (store.settingsOpen || document.activeElement?.closest?.(COMMAND_INPUTS)) return 'input'
  if (['copy', 'cut', 'paste'].includes(command) && window.getSelection?.()?.toString()) return 'input'
  const p = viewProject()
  if (!p) return 'unavailable'
  switch (command) {
    case 'playPause': player.toggle(); break
    case 'previousFrame': player.step(-1); break
    case 'nextFrame': player.step(1); break
    case 'split': {
      const selected = sel()
      const ids = editable(p).filter(id => {
        const c = p.tracks.flatMap(t => t.clips).find(clip => clip.id === id)
        return c && c.start < time.t && clipEnd(c) > time.t
      })
      if (ids.length) edit(ids.map(id => ({ op: 'blade', at: time.t, id, ...unlinked() })))
      else if (!selected.length) edit([{ op: 'blade', at: time.t }])
      else toast('Place the playhead inside a selected clip on an unlocked track before splitting.')
      break
    }
    case 'delete':
    case 'rippleDelete': {
      const ids = editable(p)
      const transition = store.selection.find(id => id.startsWith('tr:'))
      if (transition) edit({ op: 'transition', id: transition.slice(3), type: 'none' })
      else if (store.selMarker) {
        edit({ op: 'delete_marker', id: store.selMarker })
        set({ selMarker: null })
      } else if (ids.length) {
        const magnetic = store.magnetic && primaryTrack(p)?.clips.some(c => ids.includes(c.id))
        const op = { op: command === 'rippleDelete' ? 'ripple_delete' : 'lift', ids, ...unlinked() }
        if (magnetic) edit(magneticOps(p, [op], { linked: store.linked, applyOps, project: store.project }))
        else edit(op)
        set({ selection: [] })
      } else if (sel().length) toast('The selected clips are on locked tracks.')
      else if (p.range) edit({ op: 'delete_range', from: p.range.in, to: p.range.out, ripple: command === 'rippleDelete' })
      break
    }
    case 'duplicate':
      if (editable(p).length) edit(editable(p).map(id => ({ op: 'duplicate', id, ...unlinked() })))
      else if (sel().length) toast('The selected clips are on locked tracks.')
      break
    case 'export': set({ page: 'deliver' }); break
    case 'copy': copySelection(p); break
    case 'cut': {
      // Copy only what is removed, so Paste never brings back a locked clip that stayed put.
      const ids = editable(p)
      if (ids.length) {
        copySelection(p, ids)
        edit({ op: 'ripple_delete', ids, ...unlinked() })
        set({ selection: [] })
      } else if (sel().length) toast('The selected clips are on locked tracks.')
      break
    }
    case 'paste':
      if (store.clipboard) edit({ op: 'paste', at: time.t, clips: store.clipboard })
      break
    case 'matchFrame': {
      const c = sel().length ? p.tracks.flatMap(t => t.clips).find(cc => cc.id === sel()[0]) : clipsUnderPlayhead(p).filter(cc => cc.kind === 'video').at(-1)
      if (c?.src) set({ source: { src: c.src, in: c.in, out: (c.in ?? 0) + c.dur * (c.speed ?? 1), t: sourceTime(p, c, time.t) }, viewerMode: 'source' })
      break
    }
    default: return 'unavailable'
  }
  return 'handled'
}

/**
 * Undo or Redo through the server. With nothing to move it says so and sends nothing; a reply that
 * moved nothing says so too, so a no-op never reads as success. The reply's depth keeps the
 * buttons honest. A host that does not report a depth leaves both enabled.
 */
export function moveHistory(direction) {
  const nothing = direction === 'undo' ? 'Nothing to undo.' : 'Nothing to redo.'
  // A shown assistant preview keeps the project as it is; it ends on Apply, Discard or Back to project.
  if (store.previewShown) { toast('Undo and Redo are off while the viewer shows the assistant preview. Apply or discard it, or choose Back to project.', 'error'); return Promise.resolve(null) }
  if (store.history?.[direction] === 0) { toast(nothing); return Promise.resolve(null) }
  return Promise.resolve().then(() => api(`/api/${direction}`, {})).then(r => {
    const history = r?.history, counted = Number.isSafeInteger(history?.undo) && Number.isSafeInteger(history?.redo)
    set({ project: r.project, version: r.version, ...(counted ? { history: { undo: history.undo, redo: history.redo } } : {}) })
    if (r?.moved === false) toast(nothing)
    return r
  }, error => { toast(error.message, 'error'); return null })
}

export function installKeys() {
  window.addEventListener('keydown', e => {
    if (e.defaultPrevented) return
    if ((e.metaKey || e.ctrlKey) && e.key === ',') { e.preventDefault(); set({ settingsOpen: !store.settingsOpen, settingsOtherWays: false }); return }
    if (store.settingsOpen || store.assistantSharingReviewOpen) return
    if (store.showKeys) {
      if (e.key === 'Escape' || e.key === '?') { e.preventDefault(); set({ showKeys: false }) }
      return
    }
    if (e.target.closest?.(COMMAND_INPUTS)) return
    if (CONTROL_KEYS.has(e.key) && e.target.closest?.(FOCUSABLE_CONTROLS)) return
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(e.key)) {
      const target = e.target.closest?.('[tabindex]') ?? e.target
      if (target instanceof Element && !target.closest('.tl-canvas, .node-panel, [role="separator"]')) {
        const style = getComputedStyle(target)
        if ([style.overflowX, style.overflowY].some(value => value === 'auto' || value === 'scroll')) return
      }
    }
    const p = viewProject()
    if (!p) return
    const k = e.key
    const cmd = e.metaKey || e.ctrlKey
    const lower = k.length === 1 ? k.toLowerCase() : k
    let handled = true
    const fps = p.fps

    if (e.shiftKey && !cmd && /^Digit[1-6]$/.test(e.code)) {
      set({ page: ['media', 'edit', 'motion', 'color', 'audio', 'deliver'][Number(e.code.slice(5)) - 1] })
      e.preventDefault()

      return
    }

    if (cmd) {
      switch (lower) {
        case 'z':
          moveHistory(e.shiftKey ? 'redo' : 'undo')
          break
        case 'b': {
          runEditorCommand('split')
          break
        }
        case 'c':
          handled = runEditorCommand('copy') === 'handled'
          break
        case 'x':
          handled = runEditorCommand('cut') === 'handled'
          break
        case 'v':
          handled = runEditorCommand('paste') === 'handled'
          break
        case 'd':
          runEditorCommand('duplicate')
          break
        case 'a':
          set({ selection: p.tracks.flatMap(t => t.clips.map(c => c.id)) })
          break
        case 't': {
          const nearCut = () => p.tracks.filter(t => !t.locked).flatMap(t => t.clips.filter(c => Math.abs(c.start - time.t) < 0.5 && c.start > 0)).map(c => c.id)
          const targets = sel().length ? editable(p) : unlockedUnderPlayhead(p).length ? unlockedUnderPlayhead(p) : nearCut()
          if (targets.length) edit(targets.map(id => ({ op: 'transition', id, type: 'crossDissolve', dur: 1 })))
          else if (sel().length) toast('The selected clips are on locked tracks.')
          else toast('Select a clip or park the playhead on a cut')
          break
        }
        case '=':
        case '+':
          set({ zoom: Math.min(2400, store.zoom * 1.5) })
          break
        case '-':
          set({ zoom: Math.max(0.5, store.zoom / 1.5) })
          break
        case 'l':
          set({ loop: !store.loop })
          break
        case 'e':
          runEditorCommand('export')
          break
        case 's':
          toast('Arya saves every edit as you make it')
          break
        default:
          handled = false
      }
    } else {
      if (k === '/' && store.caps?.host === 'browser-local') return
      switch (lower) {
        case ' ':
          runEditorCommand('playPause')
          break
        case 'j':
          player.shuttle(-1)
          break
        case 'k':
          player.shuttle(0)
          break
        case 'l':
          player.shuttle(1)
          break
        case 'ArrowLeft':
          e.shiftKey ? player.seek(Math.max(0, time.t - 1)) : player.step(-1)
          break
        case 'ArrowRight':
          e.shiftKey ? player.seek(time.t + 1) : player.step(1)
          break
        case 'ArrowUp':
        case 'ArrowDown': {
          const pts = [0, duration(p), ...(p.range ? [p.range.in, p.range.out] : []), ...p.markers.map(m => m.t), ...p.tracks.flatMap(t => t.clips.flatMap(c => [c.start, clipEnd(c)]))].sort((a, b) => a - b)
          const target = k === 'ArrowUp' ? pts.filter(x => x < time.t - 1e-3).at(-1) : pts.find(x => x > time.t + 1e-3)
          if (target !== undefined) player.seek(target)
          break
        }
        case 'Home':
          player.seek(0)
          break
        case 'End':
          player.seek(duration(p))
          break
        case 'i':
          edit({ op: 'range', in: time.t, out: Math.max(time.t + 1 / fps, p.range?.out ?? duration(p)) })
          break
        case 'o':
          // An out point on the first frame leaves no room for a range, so it does nothing.
          if (time.t >= 1 / fps - 1e-6) edit({ op: 'range', in: Math.max(0, Math.min(p.range?.in ?? 0, time.t - 1 / fps)), out: time.t })
          break
        case 'x':
          if (e.altKey) edit({ op: 'range', in: null })
          else {
            const c = clipsUnderPlayhead(p).filter(cc => cc.kind !== 'audio').at(-1) ?? clipsUnderPlayhead(p)[0]
            if (c) edit({ op: 'range', in: c.start, out: clipEnd(c) })
          }
          break
        case '≈': // ⌥X on a US Mac keyboard
          edit({ op: 'range', in: null })
          break
        case 'a':
          set({ tool: 'select' })
          break
        case 'b':
          set({ tool: 'blade' })
          break
        case 't':
          set({ tool: 'trim' })
          break
        case 'y':
          set({ tool: 'slip' })
          break
        case 'u':
          set({ tool: 'slide' })
          break
        case 'h':
          set({ tool: 'hand' })
          break
        case 's':
          set({ skimming: !store.skimming })
          break
        case 'n':
          set({ snapping: !store.snapping })
          toast(`Snapping ${store.snapping ? 'on' : 'off'}`)
          break
        case 'm':
          edit({ op: 'marker', t: time.t, label: '' })
          break
        case 'Backspace':
        case 'Delete': {
          runEditorCommand(e.shiftKey ? 'rippleDelete' : 'delete')
          break
        }
        case '[':
        case ']':
        case '“':
        case '‘': {
          if (!e.altKey && !e.shiftKey) {
            handled = false
            break
          }
          const right = k === ']' || k === '‘'
          const seen = new Set()
          const all = p.tracks.flatMap(t => t.clips)
          // The core trims linked partners, so send one trim per link group.
          const ids = (sel().length ? editable(p) : unlockedUnderPlayhead(p)).filter(id => {
            const link = all.find(c => c.id === id)?.link
            if (!link || !store.linked) return true
            if (seen.has(link)) return false
            seen.add(link)
            return true
          })
          if (ids.length) {
            const primary = store.magnetic && primaryTrack(p)
            const ops = ids.map(id => ({ op: 'trim', id, edge: right ? 'right' : 'left', to: time.t,
              ripple: e.altKey || Boolean(primary?.clips?.some(c => c.id === id)), ...unlinked() }))
            edit(primary && ops.some(op => primary.clips.some(c => c.id === op.id))
              ? magneticOps(p, ops, { linked: store.linked, applyOps, project: store.project }) : ops)
          }
          else if (sel().length) toast('The selected clips are on locked tracks.')
          break
        }
        case ',':
        case '.':
        case '<':
        case '>': {
          const all = p.tracks.flatMap(t => t.clips)
          const starts = editable(p).map(id => all.find(c => c.id === id)?.start ?? 0)
          // One shared delta, stopped at zero by the earliest clip that moves, keeps the spacing
          // between clips. With Linked selection on that includes unlocked partners left out of
          // the selection, such as the audio of a J cut.
          const lockedIds = new Set(p.tracks.filter(t => t.locked).flatMap(t => t.clips.map(c => c.id)))
          const links = new Set(store.linked ? editable(p).map(id => all.find(c => c.id === id)?.link).filter(Boolean) : [])
          const moving = all.filter(c => !lockedIds.has(c.id) && (editable(p).includes(c.id) || links.has(c.link)))
          const d = Math.max(((k === ',' || k === '<') ? -1 : 1) * (e.shiftKey ? 10 : 1) / fps, -Math.min(...moving.map(c => c.start)))
          // With Linked selection on, each link group moves once and brings its unlocked partners,
          // even one left out of the selection; off, each selected clip moves alone.
          const seen = new Set()
          const movers = editable(p).map((id, i) => ({ id, start: starts[i], link: all.find(c => c.id === id)?.link }))
            .filter(m => !store.linked || !m.link || (!seen.has(m.link) && seen.add(m.link)))
          // A clip already at zero simply stays put; only an all-locked selection is explained.
          if (!movers.length) { if (sel().length) toast('The selected clips are on locked tracks.') }
          else if (d !== 0) edit(movers.map(m => ({ op: 'move', id: m.id, start: m.start + d, ...unlinked() })))
          break
        }
        case 'v':
          if (editable(p).length) {
            const first = p.tracks.flatMap(t => t.clips).find(c => c.id === editable(p)[0])
            edit({ op: 'update', ids: editable(p), set: { enabled: first?.enabled === false ? null : false } })
          } else if (sel().length) toast('The selected clips are on locked tracks.')
          break
        case 'ƒ': // ⌥F
        case 'f': {
          if (e.altKey || k === 'ƒ') {
            const unlocked = p.tracks.filter(t => !t.locked).flatMap(t => t.clips)
            const c = sel().length ? unlocked.find(cc => editable(p).includes(cc.id) && cc.kind === 'video') : clipsUnderPlayhead(p).filter(cc => cc.kind === 'video' && unlocked.includes(cc)).at(-1)
            if (c) edit({ op: 'freeze', id: c.id, at: time.t, dur: 2 })
            else if (sel().length) toast('Select a video clip on an unlocked track to freeze a frame.')
          } else handled = runEditorCommand('matchFrame') === 'handled'
          break
        }
        case 'e':
        case 'w':
        case 'd':
        case 'q': {
          const sourceContext = { root: store.root, version: store.version, project: store.project, composition: store.openComp ?? null, source: store.source }
          if (!sourceContext.source?.src) {
            toast('Pick a clip in the media browser first')
            break
          }
          const how = { e: 'append', w: 'insert', d: 'overwrite', q: 'connect' }[lower]
          const source = { ...sourceContext.source }
          try {
            const view = compView(sourceContext.project, sourceContext.composition)
            const op = { ...sourcePlacementPlan(view, source, how, time.t), comp: sourceContext.composition }
            if (sourceContext.root !== store.root || sourceContext.version !== store.version || sourceContext.project !== store.project || sourceContext.composition !== (store.openComp ?? null) || sourceContext.source !== store.source || source.src !== store.source?.src || source.in !== store.source?.in || source.out !== store.source?.out || source.audio !== store.source?.audio) throw new Error('The project or source changed. Open the source again before placing it.')
            edit(op, `${how} ${source.src.split('/').pop()}`, { expectedVersion: sourceContext.version })
          } catch (error) { toast(error.message, 'error') }
          break
        }
        case 'z':
          if (e.shiftKey) set({ zoom: Math.max(0.5, (document.querySelector('.tl-canvas')?.clientWidth ?? 1000) / Math.max(1, duration(p) * 1.05)), scroll: 0 })
          else handled = false
          break
        case 'Escape':
          set({ selection: [], selMarker: null })
          break
        case '/':
          set({ chatOpen: true, chatCollapsed: false })
          setTimeout(() => document.querySelector('.chat textarea')?.focus(), 30)
          break
        case '?':
          set({ showKeys: !store.showKeys })
          break
        default:
          handled = false
      }
    }
    if (handled) e.preventDefault()
  })
  // On capture, so the way between panels also works from a field that keeps its own keys.
  globalThis.document?.addEventListener?.('keydown', e => { landmarkKey(e) }, true)
}

export { snapToFrame }
