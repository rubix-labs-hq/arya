import { h } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import htm from 'htm'
import { hasPendingEdits, historyDepth, set, store, toast, useStore } from '../ui/store.js'
import { player } from '../ui/engine-host.js'
import { host } from '../host.js'
import { applePlatform } from '../ui/assistant-activity.js'
import { formatFileSize } from './delivery-preview.js'
import { importedMediaNavigation } from './import-result.js'
import { openSample, restoreBackup, writeBackup } from './backup.js'
import { useHostedUpdateCheck } from '../ui/whats-new.js'

const html = htm.bind(h)
export function BrowserWorkspace() {
  const state = useStore(), backend = host.browser
  const android = state.androidApp === true || globalThis.document?.documentElement?.dataset?.app === 'android'
  const platform = applePlatform()
  const [open, setOpen] = useState(false), [projects, setProjects] = useState([]), [storage, setStorage] = useState(null)
  const [busy, setBusy] = useState(''), [error, setError] = useState(backend.startupError ?? ''), [name, setName] = useState('Untitled'), [format, setFormat] = useState('landscape')
  const [staged, setStaged] = useState([])
  const [cancellable, setCancellable] = useState(false), [temporary, setTemporary] = useState([])
  const [importState, setImportState] = useState(backend.importState), [copies, setCopies] = useState([])
  const [missingMedia, setMissingMedia] = useState(backend.missingMedia ?? [])
  const [relinkPath, setRelinkPath] = useState('')
  const controller = useRef(null), input = useRef(null), relinkInput = useRef(null), dialog = useRef(null), trigger = useRef(null), openRef = useRef(false)
  openRef.current = open
  const refresh = async (full = openRef.current) => {
    setMissingMedia([...(backend.missingMedia ?? [])])
    const status = await backend.request('/api/browser/storage')
    setStorage(status)
    if (!full) return
    const [list, pending] = await Promise.all([backend.request('/api/browser/projects'), backend.request('/api/browser/copies')])
    setProjects(list.projects); setCopies(pending.files ?? pending.paths.map(path => ({ path })))
    setTemporary(backend.record ? await backend.storage.temporaryBackups(backend.record.id) : [])
    setStaged(await backend.storage.stagedRestores())
  }
  useEffect(() => {
    refresh(false).catch(error => setError(error.message))
    return backend.events({
      import: value => { setImportState(value); refresh(openRef.current).catch(error => setError(error.message)) },
      project: () => refresh(openRef.current).catch(error => setError(error.message)),
    })
  }, [])
  useEffect(() => {
    if (!open) return
    refresh(true).catch(error => setError(error.message))
    const previous = document.activeElement; dialog.current?.querySelector('button')?.focus()
    return () => { if (previous?.isConnected) previous.focus() }
  }, [open])
  const apply = result => {
    player.pause()
    set({ project: result.project, version: result.version, history: historyDepth(result.history), root: result.root, selection: [], selMarker: null, selTrack: null, source: null, mediaReveal: null, openComp: null, viewerMode: 'timeline', jobs: result.jobs ?? [], stills: [], wipe: null, refs: [], receipts: [], highlight: new Map(), deliverRange: null })
    player.seek(0)
  }
  const run = async (label, operation, canCancel = false) => {
    if (busy || hasPendingEdits()) return
    const abort = controller.current = new AbortController()
    setBusy(label); setCancellable(canCancel); setError('')
    try { await operation(abort.signal, phase => { setCancellable(phase.cancellable); setBusy(phase.label) }); await refresh() }
    catch (error) { setError(abort.signal.aborted ? 'Cancelled. The existing project and originals are preserved.' : error.message) }
    finally { if (controller.current === abort) { controller.current = null; setBusy(''); setCancellable(false); refresh().catch(() => {}) } }
  }
  const trap = event => {
    event.stopPropagation()
    if (event.key === 'Escape' && !busy) { event.preventDefault(); setOpen(false); return }
    if (event.key !== 'Tab') return
    const controls = [...dialog.current.querySelectorAll('button:not(:disabled),input:not(:disabled),select:not(:disabled),textarea:not(:disabled),a[href],summary,[tabindex="0"]')].filter(element => element.getClientRects().length)
    if (!controls.length) { event.preventDefault(); dialog.current.focus(); return }
    if (event.shiftKey && document.activeElement === controls[0]) { event.preventDefault(); controls.at(-1).focus() }
    else if (!event.shiftKey && document.activeElement === controls.at(-1)) { event.preventDefault(); controls[0].focus() }
  }
  const discardable = copies.filter(row => row.retained === false)
  const importing = ['copying', 'registering', 'committing'].includes(importState.state)
  const blocked = !!busy || hasPendingEdits() || importing || state.jobs.some(job => ['running', 'queued', 'cancelling', 'committing'].includes(job.state))
  const importedNavigation = !blocked && importedMediaNavigation(importState, backend, state)
  const revealImported = () => {
    if (busy || hasPendingEdits()) return
    const patch = importedMediaNavigation(importState, backend, store)
    if (!patch) return toast('These imported files are no longer available in the current project.', 'error')
    set(patch)
  }
  const sample = () => run('Opening Afterglow', (signal, phase) => backend.queue(async () => {
    apply(await openSample(backend, signal, phase))
    set({ page: 'edit', chatOpen: false })
    setOpen(false)
  }))
  const [dismissed, dismiss] = useState(null)
  const availableUpdate = useHostedUpdateCheck()
  const guiding = state.project && state.root === backend.sampleRoot && state.root !== dismissed
  const saveLabel = hasPendingEdits() ? 'Saving edit or waiting for recovery' : state.project ? `Saved on this browser · revision ${backend.record?.version ?? state.version}` : 'Projects stay on this browser'
  const lowStorage = Boolean(storage?.quota > 0 && (storage.usage ?? 0) / storage.quota >= 0.8)
  const idle = !busy && !importing && !hasPendingEdits() && !lowStorage && !missingMedia.length && !importedNavigation && !importState.error && (open || !error)
  return html`<div class="browser-workspace" role="region" aria-label="Browser project storage" data-idle=${idle ? 'true' : undefined}>
    <button type="button" class="ghost" ref=${trigger} aria-haspopup="dialog" aria-expanded=${open} onClick=${() => setOpen(true)}>Projects & backups</button>
    ${guiding && state.page !== 'deliver' ? html`<button type="button" class="primary sample-export" onClick=${() => { player.pause(); set({ page: 'deliver' }) }}>Export video</button>` : null}
    ${guiding ? html`<div class="sample-guide"><span>${state.page === 'deliver' ? 'Select Render, then Download in Saved exports.' : 'Afterglow · Press play, then select a clip to edit it.'}</span><button type="button" class="ghost" aria-label="Dismiss editing tip" onClick=${() => dismiss(state.root)}>×</button></div>` : null}
    <span class="browser-save-state" role="status" aria-live="polite">${busy || (importing ? `${importState.state === 'committing' ? 'Saving imported media' : importState.state === 'copying' ? 'Copying' : 'Adding media'} ${importState.name ?? ''} ${Math.round((importState.progress ?? 0) * 100)}%` : saveLabel)}</span>
    ${lowStorage ? html`<span class="browser-storage-warn" role="status">Browser storage ${Math.round(((storage.usage ?? 0) / storage.quota) * 100)}% full. Download a backup.</span>` : null}
    ${missingMedia.length ? html`<button type="button" class="ghost browser-storage-warn" onClick=${() => setOpen(true)}>${missingMedia.length} offline media ${missingMedia.length === 1 ? 'file' : 'files'} · Recover</button>` : null}
    ${importing && importState.state !== 'committing' ? html`<button type="button" class="ghost" onClick=${() => backend.request('/api/browser/import/cancel')}>Cancel import</button>` : null}
    ${importedNavigation ? html`<button type="button" class="ghost" onClick=${revealImported}>View imported media</button>` : null}
    ${importState.error ? html`<span role="alert">${importState.error}</span>` : null}
    ${!open && error ? html`<span role="alert" class="settings-error">${error}</span>` : null}
    ${availableUpdate ? html`<button type="button" class="ghost" disabled=${blocked} title=${availableUpdate.headline || `Arya ${availableUpdate.version} is available`} onClick=${() => globalThis.location?.reload?.()}>Update to ${availableUpdate.version} · Reload</button>` : null}
    ${android ? null : html`<a class="ghost browser-download-cta" href=${platform === 'ios' ? '/ios/' : '/download/'} target="_blank" rel="noopener noreferrer">${platform === 'ios' ? 'Get Arya for iPhone & iPad' : platform === 'mac' ? 'Get Arya for Mac' : 'Get Arya for Mac & iOS'}</a>`}
    ${open ? html`<div class="modal-back" onClick=${event => { if (event.target === event.currentTarget && !busy) setOpen(false) }}><section class="modal browser-project-dialog" ref=${dialog} role="dialog" aria-modal="true" aria-labelledby="browser-project-title" tabIndex="-1" onKeyDown=${trap}>
      <header class="row gap"><div><h2 id="browser-project-title">Your browser projects</h2><p class="dialog-subtitle">Saved on this device, not uploaded.</p></div><span class="grow"></span><button type="button" class="ghost" disabled=${!!busy} onClick=${() => setOpen(false)}>Close</button></header>
      <p>Your footage is copied to storage on this device. Arya does not upload it. Reopen projects here, and download a complete backup before clearing website data or changing browsers.</p>
      ${storage ? html`<p class="hint">${storage.warning}${storage.quota ? ` ${Math.round((storage.usage ?? 0) / 1024 / 1024)} MB used of approximately ${Math.round(storage.quota / 1024 / 1024)} MB.` : ''}</p>` : null}
      ${error ? html`<p role="alert" class="settings-error">${error}</p>` : null}
      ${missingMedia.length ? html`<h3>Offline media recovery</h3><p role="alert">Some stored media files are missing or unreadable. Relink the original files below, remove affected clips from the timeline, or download a .arya backup of the intact media.</p><input type="file" accept="video/*,audio/*,image/*" hidden ref=${relinkInput} onChange=${event => { const file = event.target.files?.[0]; event.target.value = ''; const targetPath = relinkPath; if (file && targetPath) return run('Relinking media', async () => { const result = await backend.relink(targetPath, file); apply(result); toast(`Relinked ${file.name}`) }) }} />${missingMedia.map(item => html`<div class="row gap wrap"><span><b>${item.name}</b> <small class="muted">${item.reason}</small></span><button type="button" class="ghost" disabled=${blocked} onClick=${() => { setRelinkPath(item.path); relinkInput.current?.click() }}>Relink file…</button></div>`)}<div class="row gap wrap"><button type="button" class="ghost" disabled=${blocked || !state.project} onClick=${() => run('Preparing intact media backup', signal => backend.queue(async () => { const backup = await writeBackup(backend, signal, { omitMissing: true }); backend.download(backup.file, backup.name, backup.dispose, { projectID: backup.projectID, key: backup.key }); toast(`Intact media backup offered for download (${backup.omittedMissing?.length ?? 0} missing ${(backup.omittedMissing?.length ?? 0) === 1 ? 'file' : 'files'} omitted).`) }), true)}>Download backup of intact media</button></div>` : null}
      <div class="row gap wrap"><button class="ghost" disabled=${blocked || !state.project} onClick=${() => run('Preparing complete backup', signal => backend.queue(async () => { const backup = await writeBackup(backend, signal); backend.download(backup.file, backup.name, backup.dispose, { projectID: backup.projectID, key: backup.key }); toast('Project backup offered for download. Keep the .arya file with your originals.') }), true)}>Download project and media backup</button>
      <button class="ghost" disabled=${blocked} onClick=${() => input.current?.click()}>Open .arya backup</button>
      <input type="file" accept=".arya" hidden ref=${input} onChange=${event => { const file = event.target.files?.[0]; event.target.value = ''; if (file) return run('Reopening backup', (signal, phase) => backend.queue(async () => { apply(await restoreBackup(backend, file, signal, phase)); setOpen(false) }), true) }} />
      <button class="ghost" disabled=${!!busy} onClick=${() => run('Requesting browser storage', async () => { const status = await backend.request('/api/browser/persist'); setStorage(status) })}>Keep storage if browser allows</button></div>
      ${busy ? html`<p role="status">${busy}. Keep this tab open.</p>${cancellable ? html`<button class="ghost" onClick=${() => controller.current?.abort()}>Cancel</button>` : html`<span class="hint">Saving has started. Keep this tab open.</span>`}` : null}
      ${temporary.length ? html`<h3>Temporary backup files</h3><p>These are download preparation files. Your project media and saved exports are separate. Keep this tab open while the .arya file downloads. Release its temporary file only after the download has finished saving. Files left by interrupted tabs can also be released here.</p>${temporary.map(row => html`<button class="ghost" disabled=${blocked} onClick=${() => run('Releasing temporary backup', () => backend.queue(async () => { const context = backend.context(); await backend.releaseTemporaryBackup(context.id, row.key, true); backend.assert(context) }))}>${backend.temporaryConsumers.has(`${backend.record?.id}:${row.key}`) ? 'I saved the backup · Release temporary' : 'Release interrupted temporary backup'} · ${formatFileSize(row.size)}</button>`)}` : null}
      ${staged.length ? html`<h3>Interrupted backup restores</h3><p>These copies belong to backup restores that have not become saved projects. Your current project and original backups are separate. Release only these staged copies when you no longer need that restore attempt.</p>${staged.map(row => html`<button class="ghost" disabled=${blocked} onClick=${() => run('Releasing interrupted restore copies', () => backend.queue(() => backend.storage.clearStagedRestore(row.id, row.files)))}>Release ${row.files.length} interrupted restore copies · ${formatFileSize(row.bytes)}</button>`)}` : null}
      <button type="button" class="ghost" disabled=${blocked} onClick=${sample}>Open a fresh copy of Afterglow</button>
      <h3>New project</h3><form class="browser-new-project" onSubmit=${event => { event.preventDefault(); return run('Creating project', async () => { const result = await backend.request('/api/new', { name, ...({ landscape: { width: 1920, height: 1080 }, vertical: { width: 1080, height: 1920 }, uhd: { width: 3840, height: 2160 }, vertical4k: { width: 2160, height: 3840 } }[format]) }); apply(result); setOpen(false) }) }}>
      <label>Name<input required maxLength="120" value=${name} disabled=${blocked} onInput=${event => setName(event.target.value)} /></label>
      <label>Format<select value=${format} disabled=${blocked} onChange=${event => setFormat(event.target.value)}><option value="landscape">16:9 · 1920×1080</option><option value="vertical">9:16 · 1080×1920</option><option value="uhd">4K UHD 16:9 · 3840×2160</option><option value="vertical4k">4K vertical 9:16 · 2160×3840</option></select></label><button type="submit" class="primary" disabled=${blocked}>Create project</button></form>
      <h3>Saved projects</h3>${projects.length ? html`<div class="browser-project-list" tabIndex="0" role="region" aria-label="Saved projects">${projects.sort((a, b) => b.updated - a.updated).map(project => html`<button class="ghost" disabled=${blocked || `browser:${project.id}` === state.root} onClick=${() => run('Opening project', async () => { apply(await backend.request('/api/browser/open', { id: project.id })); setOpen(false) })}><span>${project.name}</span><small>${`browser:${project.id}` === state.root ? 'Open' : new Date(project.updated).toLocaleString()}</small></button>`)}</div>` : html`<p>No saved projects yet.</p>`}
      ${copies.length ? html`<h3>Copied files awaiting import</h3><p>${copies.length} completed ${copies.length === 1 ? 'copy is' : 'copies are'} still here. Retry probes and registration without copying your originals again. If this browser cannot read a file, discard its copy to free browser storage. Your originals are not touched.</p><div class="row gap wrap"><button disabled=${blocked} onClick=${() => run('Retrying copied files', async () => { const result = await backend.request('/api/import', { paths: copies.map(row => row.path) }); if (result.failures?.length) throw new Error(result.failures.map(item => `${item.name}: ${item.error}`).join('\n')); toast(`Added ${Object.keys(result.assets).length} files to Media`) })}>Retry adding copied files</button>
      ${discardable.length ? html`<button class="ghost" disabled=${blocked} onClick=${() => run('Discarding copies', async () => { let discarded = 0, bytes = 0; for (let index = 0; index < discardable.length; index += 1000) { const result = await backend.request('/api/browser/copies/discard', { paths: discardable.slice(index, index + 1000).map(row => row.path) }); discarded += result.discarded; bytes += result.bytes } toast(`Discarded ${discarded} ${discarded === 1 ? 'copy' : 'copies'} · ${formatFileSize(bytes)} freed`) })}>Discard ${discardable.length} unused ${discardable.length === 1 ? 'copy' : 'copies'} · ${formatFileSize(discardable.reduce((total, row) => total + (row.size ?? 0), 0))}</button>` : null}</div>
      ${copies.length > discardable.length ? html`<p class="hint">${copies.length - discardable.length} ${copies.length - discardable.length === 1 ? 'copy stays' : 'copies stay'} because Undo or Redo can still use ${copies.length - discardable.length === 1 ? 'it' : 'them'}.</p>` : null}` : null}
      <p class="hint">${android ? 'Manual editing, GPU preview, browser-compatible exports and project backups work on this device after their capability checks.' : html`Subscription agents, cloud generation, Figma sign-in, transcription and server analysis need a supported native or local connection. Manual editing, GPU preview, browser-compatible exports and project backups work on this browser after their capability checks. <a class="settings-link" href=${platform === 'ios' ? '/ios/' : '/download/'} target="_blank" rel="noopener noreferrer">${platform === 'ios' ? 'Get Arya for iPhone & iPad' : 'Download Arya for Mac, iPhone or iPad'}</a>.`}</p>
    </section></div>` : null}
  </div>`
}
