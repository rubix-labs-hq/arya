// Editor state: one observable store, synced with the server over SSE.
// Edits apply locally at once (optimistic) and the server's answer replaces them.

import { useEffect, useReducer } from 'preact/hooks'
import { applyOps, compView } from '/core/project.js'
import { proposalOps } from '/core/proposal-ops.js'
import { api, host } from '../host.js'
import { changeReceipt } from './change-receipt.js'

const listeners = new Set()

export const store = {
  project: null,
  version: 0,
  root: '',
  page: 'edit',
  tool: 'select', // select | blade | trim | slip | slide | hand | range
  snapping: true,
  linked: true,
  skimming: true,
  magnetic: true,
  selection: [], // clip ids
  selMarker: null,
  selTrack: null,
  zoom: 80, // px per second
  scroll: 0, // seconds at the left edge
  trackHeight: {},
  refs: [],
  chat: [],
  chatHistory: null,
  claude: { state: 'idle', text: '' },
  activity: [],
  receipts: [],
  history: null, // { undo, redo } depth from the server; null when the host does not report it
  session: null, // { id, startedAt } of the server this editor is connected to
  jobs: [],
  toasts: [],
  playing: false,
  rate: 0,
  loop: false,
  connected: false,
  inspectorTab: 'video',
  browserTab: 'media',
  chatOpen: host.kind !== 'browser-local' && globalThis.innerWidth >= 1200,
  viewerScale: 'fit',
  previewQuality: 'half',
  overlays: { safe: false, grid: false },
  source: null, // { src, in, out, t }
  viewerMode: 'timeline',
  caps: {},
  androidApp: globalThis.document?.documentElement?.dataset?.app === 'android',
  settingsOpen: false,
  whatsNewOpen: false,
  settingsOtherWays: false, // the assistant panel's "Other ways to connect" opens that Settings section expanded
  chatCollapsed: false, // the phone sheet reduced to a one-line bar; kept in memory only
  sideTab: 'assistant', // between 901 and 1439px the assistant takes the inspector's column and this picks which one shows
  assistantStatus: null,
  assistantStatusError: '',
  assistantReview: null, // { proposal, change } from the server: the pending preview and the latest assistant change
  previewShown: null, // { id, base, version, root }: the proposal the viewer draws ("Show in viewer"); see previewProject()
  assistantPreview: (() => { try { return globalThis.localStorage?.getItem('arya.assistant.preview') !== 'off' } catch { return true } })(), // preview assistant edits before they apply
  clipboard: null,
  highlight: new Map(), // clip id → time it was last touched by Claude
  scopes: { kind: 'waveform' },
  colorClip: null,
  openComp: null, // composition shown in the viewer and timeline (null = main timeline)
}

// One view object per project and composition. The viewer restarts playback when this
// object changes, so a fresh copy on every store update would restart it forever.
let cachedView = { project: null, comp: null, view: null }
/** The timeline being edited: the main one, or the open composition as a project-shaped view. */
export function viewProject() {
  const p = store.project
  if (!p || !store.openComp || !p.comps?.[store.openComp]) return p
  if (cachedView.project !== p || cachedView.comp !== store.openComp) cachedView = { project: p, comp: store.openComp, view: compView(p, store.openComp) }

  return cachedView.view
}

// "Show in viewer" on a preview card: the viewer and playback draw the project with the
// pending proposal applied. set({ previewShown: { id } }) shows one and { previewShown: null }
// stops; set() records the project it was shown over and forgets it once it no longer applies,
// so store.previewShown is set exactly while a preview is drawn. The previewed project lives in
// memory, is never saved and is never edited.
let cachedPreview = { base: null, id: null, project: null }
let cachedDrawn = { project: null, comp: null, view: null }

/** The project with the shown proposal applied, or null when nothing is shown or it no longer applies. */
export function previewProject() {
  const shown = store.previewShown, proposal = store.assistantReview?.proposal
  // Apply, Discard, any version change and a new proposal (a new id) all end the preview here.
  if (!shown || !proposal || proposal.id !== shown.id || proposal.stale || proposal.baseVersion !== store.version || shown.version !== store.version || shown.root !== store.root || !proposal.ops?.length) return null
  if (cachedPreview.base !== shown.base || cachedPreview.id !== shown.id) {
    let project = null
    try { project = applyOps(shown.base, proposalOps(shown.base, proposal)).project } catch { /* The card says why it cannot apply. */ }
    cachedPreview = { base: shown.base, id: shown.id, project }
  }
  return cachedPreview.project
}

/** True while the viewer shows a preview; editing is off until it ends. */
export function previewing() { return previewProject() != null }

/** What the viewer and playback draw: the previewed project while one is shown, else the timeline being edited. */
export function drawnProject() {
  const p = previewProject()
  if (!p) return viewProject()
  const comp = store.openComp && p.comps?.[store.openComp] ? store.openComp : null
  if (cachedDrawn.project !== p || cachedDrawn.comp !== comp) cachedDrawn = { project: p, comp, view: comp ? compView(p, comp) : p }
  return cachedDrawn.view
}

const PREVIEW_LOCKED = 'Editing is off while the viewer shows the assistant preview. Apply or discard it, or choose Back to project.'

/** Refuses a change while a preview is shown, and puts back any local copy a control already drew. */
export function refusePreviewEdit() {
  if (!previewing()) return false
  const base = store.previewShown.base
  if (store.project !== base) set({ project: base })
  toast(PREVIEW_LOCKED, 'error')
  return true
}

/** Ops from the UI act inside the open composition unless they name a clip (which scopes itself). */
function scoped(ops) {
  if (!store.openComp) return ops

  const markerOps = ['marker', 'markers', 'update_marker', 'delete_marker']
  return ops.map(op => (Object.hasOwn(op, 'comp') || !markerOps.includes(op.op) && ((op.id && !['update_track', 'delete_track'].includes(op.op)) || op.ids || op.a || op.target || ['import', 'project', 'add_comp', 'replace'].includes(op.op)) ? op : { ...op, comp: store.openComp }))
}

// History metadata is display-only. It cannot restore a run, route or sharing grant.
/** The server's undo and redo depth, or null when the host does not report one. */
export function historyDepth(value) {
  return Number.isSafeInteger(value?.undo) && value.undo >= 0 && Number.isSafeInteger(value?.redo) && value.redo >= 0 ? { undo: value.undo, redo: value.redo } : null
}

export function chatHistoryStatus(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return { restored: Number.isSafeInteger(value.restored) && value.restored >= 0 && value.restored <= 200 ? value.restored : null,
    warning: typeof value.warning === 'string' && value.warning.trim() ? value.warning.slice(0, 500) : null,
    savingAvailable: typeof value.savingAvailable === 'boolean' ? value.savingAvailable : null }
}

/**
 * The breadcrumb parents that still hold in `project`: each composition and the one it was opened
 * from must exist, and that one must still contain it. A dropped entry reads as opened from Main.
 */
export function compParentsIn(project, parents) {
  const comps = project?.comps ?? {}
  const contains = (parent, id) => (comps[parent]?.tracks ?? []).some(track => (track.clips ?? []).some(clip => clip.kind === 'comp' && clip.comp === id))
  return Object.fromEntries(Object.entries(parents ?? {}).filter(([id, parent]) => Object.hasOwn(comps, id) && (parent == null || Object.hasOwn(comps, parent) && contains(parent, id))))
}

/**
 * Names each receipt for the assistant change whose versions hold it, once and only within the
 * server session that made it, so a card keeps its title after later changes.
 */
export function stampedReceipts(receipts, changes, session) {
  if (!Array.isArray(changes) || !changes.length) return receipts
  let stamped = false
  const next = receipts.map(receipt => {
    if (receipt.changeId != null || (receipt.session ?? null) !== (session ?? null)) return receipt
    const change = changes.find(item => receipt.version > item.beforeVersion && receipt.version <= item.afterVersion)
    if (!change) return receipt
    stamped = true
    return { ...receipt, changeId: change.id, changeKind: change.kind, changeLabel: change.label }
  })
  return stamped ? next : receipts
}

export function set(patch) {
  let next = typeof patch === 'function' ? patch(store) : patch
  if (Object.hasOwn(next, 'root') && next.root !== store.root) {
    next = { refs: store.refs.filter(ref => ref.kind !== 'editor_target'), assistantContextRequest: null, ...next }
  }
  // Showing a preview starts from the saved project; while an edit is still saving there is none.
  if (next.previewShown && !next.previewShown.base) next = { ...next, previewShown: pending > 0 ? null : { id: next.previewShown.id, base: store.project, version: store.version, root: store.root } }
  const changedComp = Object.hasOwn(next, 'openComp') && next.openComp !== store.openComp
  const changedProject = Object.hasOwn(next, 'project') && next.project !== store.project
  Object.assign(store, next, changedComp ? { selMarker: null } : {})
  // Opening or calling the assistant brings its tab forward again.
  if (next.chatOpen === true && !Object.hasOwn(next, 'sideTab')) store.sideTab = 'assistant'
  // Undo, Redo or another edit can remove the open composition. The editor then returns to Main.
  if (changedProject && store.compParents) store.compParents = compParentsIn(store.project, store.compParents)
  if (changedProject && store.openComp != null && !Object.hasOwn(store.project?.comps ?? {}, store.openComp)) Object.assign(store, { openComp: null, selection: [], selMarker: null })
  // A shown preview that ended (applied, discarded, replaced or out of date) is forgotten for good.
  if (store.previewShown && !previewProject()) store.previewShown = null
  for (const l of listeners) l()
}

export function subscribe(fn) {
  listeners.add(fn)

  return () => listeners.delete(fn)
}

/** Re-renders the component on any store change. */
export function useStore() {
  const [, force] = useReducer(x => x + 1, 0)
  useEffect(() => subscribe(force), [])

  return store
}

// A separate, high-frequency channel for the playhead.
const timeListeners = new Set()
export const time = { t: 0 }
export function setTime(t) {
  time.t = t
  for (const l of timeListeners) l(t)
}
export function useTime() {
  const [, force] = useReducer(x => x + 1, 0)
  useEffect(() => {
    let raf = 0
    const fn = () => {
      if (!raf) raf = requestAnimationFrame(() => ((raf = 0), force()))
    }
    timeListeners.add(fn)

    return () => {
      timeListeners.delete(fn)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [])

  return time.t
}
export function onTime(fn) {
  timeListeners.add(fn)

  return () => timeListeners.delete(fn)
}

export function toast(text, kind = 'info') {
  const id = Math.random().toString(36).slice(2)
  set(s => ({ toasts: [...s.toasts, { id, text, kind }] }))
  setTimeout(() => set(s => ({ toasts: s.toasts.filter(x => x.id !== id) })), kind === 'error' ? 6000 : 3000)
}

export { api }

let pending = 0
let editRecovery = null
const currentEditRecovery = () => editRecovery?.root === store.root ? editRecovery : null

export function hasPendingEdits() { return pending > 0 || Boolean(currentEditRecovery()) }

export function editRecoveryStatus() {
  const recovery = currentEditRecovery()
  return recovery ? { reason: recovery.reason, retrying: recovery.retrying, canRetry: pending === 0 && !recovery.retrying } : null
}

export async function retryEditRecovery() {
  const recovery = currentEditRecovery()
  if (!recovery || recovery.retrying || pending > 0) return false
  const source = { root: store.root, version: store.version, project: store.project }
  recovery.retrying = true
  set({})
  try {
    const res = await api('/api/project')
    if (currentEditRecovery() !== recovery || store.root !== source.root || store.version !== source.version || store.project !== source.project) throw new Error('The project changed during sync. Retry for the current project.')
    if (!Number.isSafeInteger(res?.version) || res.version < source.version || !Array.isArray(res?.project?.tracks)) throw new Error('The project sync response could not be verified. Retry before saving a component.')
    editRecovery = null
    set({ project: res.project, version: res.version })
    return true
  } catch (error) {
    if (currentEditRecovery() === recovery) recovery.reason = `Project sync failed. ${String(error.message ?? error).slice(0, 500)}`
    return false
  } finally {
    recovery.retrying = false
    set({})
  }
}

/** Applies ops now and on the server. Returns the server's log and created ids. */
export async function edit(ops, summary, options = {}) {
  if (!store.project) return null
  if (store.previewShown) { refusePreviewEdit(); return null }
  const expectedVersion = options?.expectedVersion
  if (expectedVersion !== undefined && (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0 || expectedVersion !== store.version || pending > 0)) {
    toast('This form is out of date. Wait for pending edits, then reopen it before applying changes.', 'error')
    return null
  }
  if (!Array.isArray(ops)) ops = [ops]
  ops = scoped(ops)
  try {
    const local = applyOps(store.project, ops)
    set({ project: local.project })
  } catch (error) {
    toast(error.message, 'error')

    return null
  }
  pending++
  const editRoot = store.root
  try {
    const res = await api('/api/ops', { ops, summary, who: 'you', returnProject: true, ...(expectedVersion === undefined ? {} : { expectedVersion }) })
    if (res.version >= store.version) set({ project: res.project, version: res.version })

    return res
  } catch (error) {
    toast(error.message, 'error')
    try {
      const res = await api('/api/project')
      set({ project: res.project, version: res.version })
    } catch (recoveryError) {
      editRecovery = { root: editRoot, retrying: false, reason: `Project sync failed. ${String(recoveryError.message ?? recoveryError).slice(0, 500)}` }
      throw recoveryError
    }

    return null
  } finally {
    pending--
    set({})
  }
}

export function connect(onProject) {
  return host.events({
    // The local server says how deep the undo history is and which server session this is.
    hello: d => set({ connected: true, ...(historyDepth(d?.history) ? { history: historyDepth(d.history) } : {}), ...(d?.session?.id ? { session: d.session } : {}) }),
    error: () => set({ connected: false }),
    project: d => {
      const switched = host.kind === 'browser-local' && d.root && d.root !== store.root
      if (!switched && d.version < store.version) return
      // An event without a depth (the hosted editor) clears a stale one, so Undo and Redo stay enabled.
      const history = historyDepth(d.history)
      if (!switched && d.who === 'you' && pending > 0) {
        set({ version: d.version, history })

        return
      }
      const highlight = switched ? new Map() : new Map(store.highlight)
      const made = switched ? null : changeReceipt(store.project, d.project, { version: d.version, who: d.who, at: d.at })
      // The plain sentences the server returns with an assistant edit travel with its receipt.
      const notes = Array.isArray(d.notes) ? d.notes.filter(note => typeof note === 'string' && note.trim()).slice(0, 10).map(note => note.slice(0, 700)) : []
      // The server session tags the receipt, because versions start again with each one.
      const receipt = made && { ...made, ...(notes.length ? { notes } : {}), session: store.session?.id ?? null }
      let receipts = switched ? [] : store.receipts
      if (receipt) {
        receipts = [...receipts, { ...receipt, displayBytes: JSON.stringify(receipt).length }].slice(-30)
        let bytes = receipts.reduce((sum, item) => sum + (item.displayBytes ?? 0), 0)
        while (receipts.length > 1 && bytes > 4 * 1024 * 1024) bytes -= receipts.shift().displayBytes ?? 0
      }
      if (!switched && d.who !== 'you' && store.project && d.project) {
        // Include changed layers in nested compositions.
        if (receipt) for (const clip of receipt.clips) if (clip.status !== 'deleted') highlight.set(clip.id, performance.now())
      }
      set({ ...(switched ? { root: d.root, source: null, selection: [], selMarker: null, selTrack: null, openComp: null, viewerMode: 'timeline', jobs: d.jobs ?? [], stills: [], wipe: null, refs: [], deliverRange: null } : {}), project: d.project, version: d.version, highlight, receipts, history })
      onProject?.(d)
    },
    activity: a => set(s => ({ activity: [...s.activity, a].slice(-60) })),
    chat: c => set({ chat: c }),
    chatHistory: value => set({ chatHistory: chatHistoryStatus(value) }),
    claude: c => set({ claude: c }),
    assistantReview: value => set(s => ({ assistantReview: value, receipts: stampedReceipts(s.receipts, value?.changes, s.session?.id) })),
    // The assistant shows the user a moment or layers; engine-host seeks on seekRequest.
    uiShow: value => set({
      ...(value.comp !== undefined ? { openComp: value.comp } : {}),
      ...(Array.isArray(value.ids) ? { selection: value.ids } : {}),
      ...(value.page ? { page: value.page } : {}),
      ...(Number.isFinite(value.at) ? { seekRequest: { at: value.at, id: value.id } } : {}),
    }),
    job: job => set(s => ({ jobs: [...s.jobs.filter(j => j.id !== job.id), job].slice(-30) })),
    media: () => set(s => ({ project: { ...s.project } })),
  })
}

export function selectedClips() {
  const p = viewProject()
  if (!p) return []
  const ids = new Set(store.selection)

  return p.tracks.flatMap(t => t.clips.filter(c => ids.has(c.id)).map(c => ({ track: t, clip: c })))
}

export function addRef(ref) {
  const captured = ref.kind === 'marker' ? { ...ref, comp: Object.hasOwn(ref, 'comp') ? ref.comp : store.openComp ?? null, context: ref.context ?? { projectRoot: store.root, projectVersion: store.version } } : ref
  set(s => ({ refs: [...s.refs.filter(r => !(r.kind === captured.kind && r.id === captured.id && (r.kind !== 'marker' || r.comp === captured.comp))), captured].slice(-16), chatOpen: true, chatCollapsed: false }))
  toast(`${ref.label} added to the Assistant context`)
}
