import { exportFileName } from '../../core/processing-export.js'

/**
 * The range Render uses. An explicit choice is kept for its project and timeline across visits to
 * Deliver. With none, a timeline that has In and Out renders that range; setting them while Deliver
 * is open counts too. A kept In → Out choice falls back to the whole timeline once the range is cleared.
 */
export function deliverRangeMode(kept, { root, comp = null, range = null } = {}) {
  const own = kept && kept.root === root && (kept.comp ?? null) === (comp ?? null) ? kept.mode : null
  return range && own !== 'all' ? 'range' : 'all'
}

/**
 * The file name Deliver promises, as the host will write it. The editor server trims dashes and dots
 * at either end (exportFileName). The Mac app's Web Editor does not trim yet, so it gets the untrimmed
 * name that ReelBackend startExport writes.
 */
export function deliverOutputName(name, hostKind) {
  if (hostKind !== 'native') return exportFileName(name)
  return String(name ?? '').replace(/[^\w.-]+/g, '-') || 'reel'
}

const sameScope = (a, b) => a.root === b.root && a.version === b.version && a.project === b.project && a.comp === b.comp

export function createDeliverRequest({ getScope, start, changed, started }) {
  let active = true, pending = null, state = { phase: 'idle' }
  const visible = () => {
    if (state.scope && !sameScope(state.scope, getScope())) return { phase: state.phase === 'pending' ? 'stale-pending' : 'idle' }
    return state
  }
  const notify = () => { if (active) changed(visible()) }
  return {
    state: visible,
    dispose() { active = false },
    async run(spec, project) {
      if (!active || pending) return
      const scope = { ...getScope() }, token = {}
      const isCurrent = () => active && sameScope(scope, getScope())
      const assertCurrent = () => { if (!isCurrent()) throw new Error('The project changed. Start the render again from its current timeline.') }
      pending = token
      state = { phase: 'pending', scope }
      notify()
      try {
        await start(structuredClone(spec), structuredClone(project), { isCurrent, assertCurrent })
        if (isCurrent()) started()
        state = { phase: 'idle' }
      } catch (error) {
        state = isCurrent() ? { phase: 'failed', scope, error: error?.message || 'Render could not start. Try again.' } : { phase: 'idle' }
      } finally {
        if (pending === token) pending = null
        notify()
      }
    },
  }
}

/**
 * The hosted editor encodes with this browser's WebCodecs. Without an H.264 or HEVC video encoder
 * plus AAC, Deliver can offer only WAV, so say why before someone edits a video they cannot export,
 * and how to move the project. Browser projects live in this browser's storage, so the way out is a
 * backup. Null while caps are loading or when a video preset is available.
 */
export function browserExportNotice(caps, { android = false } = {}) {
  const presets = caps?.presets
  if (!Array.isArray(presets) || presets.some(preset => /^(h264|hevc)/.test(preset))) return null
  if (android) {
    return 'This device cannot encode MP4 video, so this app can export audio only here. To export video, download a project and media backup from Projects & backups and open it on a device that can encode H.264 video with AAC audio.'
  }
  return 'This browser cannot encode MP4 video, so the browser editor can export audio only here. To export video, download a project and media backup from Projects & backups and open it in a browser that can encode H.264 video with AAC audio. Arya for Mac, iPhone or iPad also exports video, but it cannot open browser backups, so a project started there begins again from your original media.'
}
