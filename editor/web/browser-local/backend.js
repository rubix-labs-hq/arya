import { syncRequest } from '../../core/multicam-sync.js'
import { exportInterchange, readInterchange } from './interchange.js'

const copy = value => structuredClone(value)
const unsupported = 'This feature needs the Arya Mac app or the local editor. Hosted browser projects stay on your device; no agent or cloud service is connected.'
const unsupportedAndroid = 'Not available on this device. Projects stay on this device; no agent or cloud service is connected.'
const safeName = value => String(value ?? 'Untitled').replace(/[\u0000-\u001f/\\]/g, '_').slice(0, 180) || 'Untitled'
const active = job => ['queued', 'running', 'cancelling', 'committing'].includes(job.state)
const MAX_PEAKS_DURATION = 900
const statePathCache = new WeakMap()

/** Collects media paths referenced anywhere in a project snapshot without serializing JSON. */
function statePaths(state) {
  if (!state || typeof state !== 'object') return new Set()
  const cached = statePathCache.get(state)
  if (cached) return cached
  const paths = new Set()
  const visit = value => {
    if (!value || typeof value !== 'object') return
    if (Array.isArray(value)) { for (const item of value) visit(item); return }
    for (const [key, item] of Object.entries(value)) {
      if (typeof item === 'string') {
        if (key === 'src' || key === 'proxy' || key === 'lut' || item.startsWith('media/')) paths.add(item)
      } else if (item && typeof item === 'object') {
        if (key === 'assets') for (const assetKey of Object.keys(item)) paths.add(assetKey)
        visit(item)
      }
    }
  }
  visit(state)
  statePathCache.set(state, paths)
  return paths
}

/** Browser-local API. Storage and media adapters are injected for actual browser and admission tests. */
export class BrowserBackend {
  constructor({ storage, media, core, validateExportSpec, uuid = () => crypto.randomUUID(), urls = URL, android = false }) {
    Object.assign(this, { storage, media, core, validateExportSpec, uuid, urls, android: Boolean(android) })
    this.listeners = new Set(); this.files = new Map(); this.resources = new Map(); this.urlFiles = new Map()
    this.temporaryConsumers = new Map(); this.jobs = new Map(); this.serial = Promise.resolve(); this.generation = 0; this.record = null
    this.missingMedia = []; this.quarantinedFiles = []
    this.importController = null; this.importState = { state: 'idle' }
  }
  unsupportedMessage() { return this.android ? unsupportedAndroid : unsupported }
  syncMissingMedia() {
    const assets = this.record?.project?.assets ?? {}
    const previous = new Map((this.missingMedia ?? []).map(item => [item.path, item]))
    this.missingMedia = Object.keys(assets)
      .filter(path => !this.files.has(path))
      .map(path => previous.get(path) ?? { path, name: assets[path]?.name ?? path, reason: 'Saved media is missing from browser storage.' })
  }
  async initialize() {
    this.codecCaps = await this.media.capabilities()
    const id = await this.storage.current()
    if (id) { try { await this.openProject(id) } catch (error) { this.startupError = error.message } }
    return this
  }
  context() { return { id: this.record?.id, generation: this.generation } }
  assert(context) {
    if (context.id !== this.record?.id || context.generation !== this.generation) throw new Error('The project changed. Retry in the current project.')
  }
  events(handlers) {
    this.listeners.add(handlers)
    queueMicrotask(() => { if (this.listeners.has(handlers)) handlers.hello?.({ role: 'ui', host: 'browser-local' }) })
    return () => this.listeners.delete(handlers)
  }
  emit(name, value) { for (const handlers of this.listeners) handlers[name]?.(copy(value)) }
  queue(operation) { const result = this.serial.then(operation); this.serial = result.catch(() => {}); return result }
  root() { return this.record ? `browser:${this.record.id}` : 'browser:no-project' }
  snapshot() { return { project: copy(this.record?.project ?? null), version: this.record?.version ?? 0, root: this.root(), chat: [], activity: [], jobs: [...this.jobs.values()].map(job => this.publicJob(job)), claude: { state: 'unavailable', reason: this.unsupportedMessage() }, ...(this.record ? { history: { undo: this.record.past?.length ?? 0, redo: this.record.future?.length ?? 0 } } : {}), ...(this.missingMedia?.length ? { missingMedia: copy(this.missingMedia) } : {}) } }
  async refreshSnapshot(context) {
    this.assert(context)
    if (!this.record) return this.snapshot()
    const record = await this.storage.project(this.record.id)
    this.assert(context)
    if (!record) throw new Error('This saved project was removed from browser storage. Preserve its originals and backup.')
    if (record.version !== this.record.version) {
      const hydrated = await this.hydrate(record); this.assert(context)
      this.files = hydrated.files; this.missingMedia = hydrated.missing; this.quarantinedFiles = hydrated.quarantined
      this.record = copy(record); this.registerURLs(); this.emit('project', this.snapshot())
    }
    return this.snapshot()
  }
  async hydrate(record) {
    const files = await this.storage.files(record.id), loaded = new Map()
    const assets = record.project?.assets ?? {}
    const missing = [], quarantined = []
    for (const file of files) {
      try {
        loaded.set(file.path, { ...file, file: await this.storage.read(file) })
      } catch (error) {
        const entry = { path: file.path, name: file.name ?? assets[file.path]?.name ?? file.path, reason: error?.message || 'Stored media could not be read.' }
        if (Object.hasOwn(assets, file.path)) missing.push(entry)
        else quarantined.push(entry)
      }
    }
    for (const path of Object.keys(assets)) {
      if (!loaded.has(path) && !missing.some(item => item.path === path)) {
        missing.push({ path, name: assets[path]?.name ?? path, reason: 'Saved media is missing from browser storage.' })
      }
    }
    return { files: loaded, missing, quarantined }
  }
  revokeResources() {
    for (const resource of this.resources.values()) if (resource?.url) this.urls.revokeObjectURL(resource.url)
    this.resources.clear(); this.urlFiles.clear()
  }
  resetImportResult() { this.importState = { state: 'idle' }; this.emit('import', this.importState) }
  async openProject(id) {
    if ([...this.jobs.values()].some(active) || this.importController) throw new Error('Cancel or finish the current import or export before opening another project.')
    const record = await this.storage.project(id)
    if (!record) throw new Error('This saved project is no longer available in this browser.')
    const hydrated = await this.hydrate(record)
    await this.storage.select(id)
    this.revokeResources(); this.record = copy(record); this.files = hydrated.files; this.missingMedia = hydrated.missing; this.quarantinedFiles = hydrated.quarantined; this.generation++
    this.jobs.clear(); this.resetImportResult(); this.registerURLs(); this.emit('project', this.snapshot()); return this.snapshot()
  }
  async newProject(options = {}) {
    if ([...this.jobs.values()].some(active) || this.importController) throw new Error('Cancel or finish the current import or export before creating another project.')
    const width = options.width ?? 1920, height = options.height ?? 1080, fps = options.fps ?? 30
    if (![width, height].every(v => Number.isSafeInteger(v) && v >= 2 && v <= 8192) || !Number.isFinite(fps) || fps <= 0 || fps > 120) throw new Error('Choose project dimensions up to 8192 pixels and a frame rate up to 120 fps.')
    const project = this.core.migrate(this.core.newProject(safeName(options.name), { width, height, fps }))
    const record = { id: this.uuid(), version: 1, project, updated: Date.now(), past: [], future: [], deliveries: [] }
    await this.storage.commit(record, null); await this.storage.select(record.id)
    this.revokeResources(); this.files.clear(); this.missingMedia = []; this.quarantinedFiles = []; this.record = record; this.generation++; this.jobs.clear(); this.resetImportResult()
    this.emit('project', this.snapshot()); return this.snapshot()
  }
  registerURLs() {
    for (const [path, record] of this.files) {
      const key = `media:${path}`
      if (!this.resources.has(key)) {
        const url = this.urls.createObjectURL(record.file)
        this.resources.set(key, { url }); this.urlFiles.set(url, record.file)
      }
    }
  }
  url(path) {
    const url = new URL(path, 'https://arya.invalid')
    if (url.pathname === '/media') {
      const revision = url.searchParams.get('sourceRevision')
      if (revision && ![...this.jobs.values()].some(job => job.sourceCohortID === revision && active(job) && job.sourceCohort.some(source => source.path === url.searchParams.get('path')))) throw new Error('The export source receipt is unavailable.')
      const src = url.searchParams.get('path'), resource = this.resources.get(`media:${src}`)
      if (!resource) throw new Error('This project media is unavailable. Reopen the saved project.')
      return resource.url
    }
    return path
  }
  fileForURL(url) { return this.urlFiles.get(url) ?? null }
  file(path) {
    const record = this.files.get(path)
    if (!record) throw new Error('Choose a file copied into the current project.')
    return record.file
  }
  async resource(path, options) {
    options?.signal?.throwIfAborted()
    const url = new URL(path, 'https://arya.invalid')
    if (url.pathname !== '/media') throw new Error('The hosted editor only reads its own project media.')
    return new Response(this.file(url.searchParams.get('path')))
  }
  async commit(project, context, { history = true, created = [] } = {}) {
    this.assert(context)
    const previous = this.record, record = { ...copy(previous), project: copy(project), version: previous.version + 1, updated: Date.now() }
    if (history) { record.past = [...record.past, previous.project].slice(-50); record.future = [] }
    await this.storage.commit(record, previous.version)
    this.assert(context); this.record = record; this.syncMissingMedia()
    const receipt = { ...this.snapshot(), created }; this.emit('project', receipt); return receipt
  }
  /** Relinks an offline project asset by copying a replacement file to its existing media path. */
  async relink(path, file) {
    const context = this.context()
    return this.queue(async () => {
      this.assert(context)
      if (!this.record || !Object.hasOwn(this.record.project.assets, path)) throw new Error('Choose a missing media file from the current project.')
      if ([...this.jobs.values()].some(active) || this.importController) throw new Error('Finish or cancel the current import or export before relinking media.')
      const metadata = await this.media.probe(file, { android: this.android })
      this.assert(context)
      const copied = await this.storage.copy(this.record.id, file, { path, current: () => context.id === this.record?.id && context.generation === this.generation })
      this.assert(context)
      const storedFile = await this.storage.read(copied)
      this.assert(context)
      for (const prefix of ['media:', 'strip:', 'peaks:']) {
        const key = `${prefix}${path}`, resource = this.resources.get(key)
        if (resource) {
          this.resources.delete(key)
          if (resource.url) { this.urlFiles.delete(resource.url); this.urls.revokeObjectURL(resource.url) }
        }
      }
      this.files.set(path, { ...copied, file: storedFile })
      this.registerURLs()
      const project = copy(this.record.project)
      project.assets[path] = { ...project.assets[path], ...metadata, name: copied.name, originalPath: copied.originalPath, size: copied.size }
      return this.commit(project, context)
    })
  }
  async upload(file) {
    const context = this.context()
    return this.queue(async () => {
      this.assert(context)
      if (!this.record) await this.newProject({ name: 'Untitled' })
      const owned = this.context(), controller = this.importController = new AbortController()
      this.importState = { state: 'copying', name: file.name, progress: 0 }; this.emit('import', this.importState)
      try {
        const record = await this.storage.copy(this.record.id, file, { signal: controller.signal, current: () => owned.id === this.record?.id && owned.generation === this.generation,
          progress: (bytes, total) => { this.importState = { state: 'copying', name: file.name, progress: total ? bytes / total : 0 }; this.emit('import', this.importState) } })
        this.assert(owned)
        this.files.set(record.path, { ...record, file: await this.storage.read(record) }); this.registerURLs(); controller.signal.throwIfAborted()
        this.importState = { state: 'copied', name: file.name, path: record.path, progress: 1 }; this.emit('import', this.importState)
        return { path: record.path }
      } catch (error) { this.importState = { state: controller.signal.aborted ? 'cancelled' : 'failed', error: error.message }; this.emit('import', this.importState); throw error }
      finally { if (this.importController === controller) this.importController = null }
    })
  }
  async importPaths(paths, context) {
    this.assert(context)
    if (!this.record) throw new Error('Create a project before importing media.')
    if (!Array.isArray(paths) || paths.length > 1000) throw new Error('Choose at most 1000 media files at a time.')
    const controller = this.importController = new AbortController(), assets = {}, failures = [], requestID = this.uuid()
    this.importState = { state: 'registering', progress: 0 }; this.emit('import', this.importState)
    try {
      for (const [index, path] of [...new Set(paths)].entries()) {
        this.assert(context); controller.signal.throwIfAborted()
        if (this.record.project.assets[path]) { assets[path] = this.record.project.assets[path]; continue }
        try {
          const item = this.files.get(path)
          if (!item) throw new Error('This file was not copied into the current project.')
          const metadata = await this.media.probe(item.file, { android: this.android })
          this.assert(context); controller.signal.throwIfAborted()
          assets[path] = { ...metadata, name: item.name, originalPath: item.originalPath, size: item.size }
        } catch (error) {
          if (controller.signal.aborted) throw error
          failures.push({ stage: 'identity', name: this.files.get(path)?.name ?? path, error: error.message })
        }
        this.importState = { state: 'registering', progress: (index + 1) / paths.length }; this.emit('import', this.importState)
      }
      this.assert(context); controller.signal.throwIfAborted()
      if (Object.keys(assets).length) {
        const result = this.core.applyOps(this.record.project, [{ op: 'import', assets }])
        this.importState = { state: 'committing', progress: 1 }; this.emit('import', this.importState)
        await this.commit(result.project, context)
      }
      this.importState = { state: failures.length ? 'partial' : Object.keys(assets).length ? 'done' : 'failed', count: Object.keys(assets).length, failures, requestID, projectID: context.id, generation: context.generation, version: this.record.version,
        registered: Object.entries(assets).map(([path, asset]) => ({ path, assetJSON: JSON.stringify(asset) })) }
      this.emit('import', this.importState)
      return { assets, failures, version: this.record.version, project: copy(this.record.project) }
    } catch (error) { this.importState = { state: controller.signal.aborted ? 'cancelled' : 'failed', error: error.message }; this.emit('import', this.importState); throw error }
    finally { if (this.importController === controller) this.importController = null }
  }
  /** Completed copies outside the project. Copies an Undo or Redo state still uses are kept for it. */
  copies() {
    const rows = [...this.files.values()].filter(row => !this.record?.project.assets[row.path])
    if (!rows.length) return []
    const states = this.record ? [this.record.project, ...(this.record.past ?? []), ...(this.record.future ?? [])] : []
    const retained = new Set()
    for (const state of states) {
      const paths = statePaths(state)
      for (const row of rows) if (paths.has(row.path)) retained.add(row.path)
      if (retained.size === rows.length) break
    }
    return rows.map(row => ({ path: row.path, name: row.name, size: row.size, retained: retained.has(row.path) }))
  }
  async discardCopies(paths, context) {
    this.assert(context)
    if (!this.record) throw new Error('Open a project before discarding copies.')
    if (this.importController || [...this.jobs.values()].some(active)) throw new Error('Finish or cancel the current import or export before discarding copies.')
    if (!Array.isArray(paths) || !paths.length || paths.length > 1000) throw new Error('Choose copied files from the current project.')
    const unused = new Map(this.copies().filter(row => !row.retained).map(row => [row.path, row]))
    const rows = [...new Set(paths)].map(path => {
      if (!unused.has(path)) throw new Error('A chosen copy is in the project or its Undo history, or is no longer here. Nothing was discarded.')
      const { file, ...row } = this.files.get(path); return row
    })
    const previous = this.record, record = { ...copy(previous), version: previous.version + 1, updated: Date.now() }
    await this.storage.discardCopies(record, rows)
    this.assert(context); this.record = record
    for (const row of rows) {
      this.files.delete(row.path)
      for (const prefix of ['media:', 'strip:', 'peaks:']) {
        const key = `${prefix}${row.path}`, resource = this.resources.get(key)
        if (resource) {
          this.resources.delete(key)
          if (resource.url) { this.urlFiles.delete(resource.url); this.urls.revokeObjectURL(resource.url) }
        }
      }
    }
    this.emit('project', this.snapshot())
    return { discarded: rows.length, bytes: rows.reduce((total, row) => total + (row.size ?? 0), 0) }
  }
  async audioBuffer(src, from, duration, context, signal, sourceRevision) {
    if (sourceRevision && ![...this.jobs.values()].some(job => job.sourceCohortID === sourceRevision && active(job))) throw new Error('The export source receipt is no longer active.')
    return this.media.audioBuffer(this.file(src), from, duration, context, signal)
  }
  async prepareSourceAudio(src, from, duration, signal) {
    const context = this.context(), key = `audio:${src}:${from}:${duration}`
    if (this.resources.has(key)) return this.resources.get(key).url
    const bufferFactory = typeof AudioBuffer === 'function'
      ? { createBuffer: (numberOfChannels, length, sampleRate) => new AudioBuffer({ numberOfChannels, length, sampleRate }) }
      : null
    const buffer = await this.media.audioBuffer(this.file(src), from, duration, bufferFactory, signal)
    signal?.throwIfAborted(); this.assert(context)
    if (this.resources.has(key)) return this.resources.get(key).url
    const url = this.urls.createObjectURL(this.media.wav(buffer))
    this.resources.set(key, { url }); return url
  }
  assistantStatus() {
    const reason = this.unsupportedMessage()
    return { provider: 'claude-code', configured: false, mode: 'manual', reason, loading: false, providers: ['claude-code', 'codex', 'antigravity', 'gemini-cli', 'custom'].map(id => ({ id, installed: false, authenticated: false, available: false, reason })), catalogs: [], usage: null }
  }
  caps() {
    const reason = this.unsupportedMessage()
    const codec = this.codecCaps ?? {}, presets = ['audio-wav', ...(codec.aac ? ['audio-m4a'] : []), ...(codec.h264 ? ['h264-high', 'h264-web'] : []), ...(codec.hevc ? ['hevc'] : [])]
    return { host: 'browser-local', presets, chrome: false, whisper: false, export: { renderer: 'webcodecs', presets, still: false }, analysis: { transcript: false, scenes: false, silence: false, beats: false, loudness: false, opticalFlow: false }, processing: { audioClean: false, multicamSync: true, deshake: false }, transcription: { available: false, reason }, shorts: { available: false, reason }, figma: { available: false, reason }, assistant: { available: false, reason }, music: { available: false, reason }, interchange: { available: true }, color: { gpu: codec.gpu }, video: { videoDenoise: false, reason } }
  }
  publicJob(job) { const { writer, writes, acceptedProject, ...publicValue } = job; return copy(publicValue) }
  job(id) { const job = this.jobs.get(id); if (!job || job.projectID !== this.record?.id) throw new Error('This export belongs to another project.'); return job }
  async export(spec) {
    if (!this.record || spec.expectedProject !== JSON.stringify(this.record.project)) throw new Error('The project changed before export. Retry from its current timeline.')
    if ([...this.jobs.values()].some(active)) throw new Error('Finish or cancel the current export before rendering another.')
    if (!this.caps().presets.includes(spec.preset)) throw new Error('This browser cannot encode that preset. Choose an available preset.')
    const context = this.context(), original = copy(this.record.project), project = spec.comp ? this.core.compView(original, spec.comp) : original
    const validated = this.validateExportSpec(spec, { ...project, duration: this.core.duration(project) })
    // The timeline length keeps 4 decimals but clip ends and In/Out keep 5, so an Out on the last
    // frame can sit up to 0.00005 s past it.
    if (validated.range.out > this.core.duration(project) + 1e-4 || validated.range.out - validated.range.in > 300) throw new Error(this.android ? 'Export a valid timeline range of at most five minutes on this device.' : 'Export a valid timeline range of at most five minutes in the browser editor.')
    delete validated.expectedProject
    const id = this.uuid(), extension = spec.preset === 'audio-wav' ? 'wav' : spec.preset === 'audio-m4a' ? 'm4a' : 'mp4'
    const output = `renders/${safeName(spec.name || project.name)}-${id.slice(0, 8)}.${extension}`
    // The export reads only the Media the timeline and its compositions use, so a file no clip uses,
    // or an original kept only to undo processing, does not block it when its copy is gone. A missing
    // file that a clip uses is still refused. Every source stays a file in Media, as before.
    const used = new Set(this.core.projectFileReferences(original, { rendered: true }))
    const sourceCohort = Object.keys(original.assets).filter(path => used.has(path)).map(path => {
      const item = this.files.get(path)
      if (!item) throw new Error(`Export source is missing: ${path}`)
      return { path, size: item.size, modified: item.modified }
    })
    const writer = await this.storage.writer(this.record.id, `export-${id}`)
    try { this.assert(context) } catch (error) { await writer.dispose(); throw error }
    const job = { id, kind: 'export', state: 'running', projectID: this.record.id, sourceCohortID: id, sourceCohort, acceptedProject: copy(project),
      spec: validated, output, created: Date.now(), progress: 0, writer, writes: Promise.resolve(), bytes: 0 }
    this.jobs.set(id, job); this.emit('job', this.publicJob(job))
    return { ...this.publicJob(job), acceptedProject: copy(project) }
  }
  async save(bytes, target) {
    if (!(bytes instanceof Uint8Array) || !target.job) throw new Error('Choose an active export job before saving bytes.')
    const job = this.job(target.job)
    if (job.cancelled) return { cancelled: true }
    if (job.state !== 'running' || !Number.isSafeInteger(target.position) || target.position < 0) throw new Error('This export write is no longer active.')
    const data = bytes.slice(), write = job.writes.then(async () => {
      if (job.cancelled) return { cancelled: true }
      await job.writer.write(data, target.position); job.bytes = Math.max(job.bytes, target.position + data.byteLength)
      return { written: data.byteLength }
    })
    job.writes = write; return write
  }
  async finish(body) {
    const job = this.job(body.id)
    if (!active(job)) return this.publicJob(job)
    if (body.drained !== true) throw new Error('The renderer must drain pending source and write work before finishing.')
    await job.writes.catch(error => { body.error ??= error.message })
    try {
      if (body.error || job.cancelled) {
        // Disposal below handles abort, even if the output stream is already closed or errored.
        job.state = job.cancelled ? 'cancelled' : 'failed'; job.error = job.cancelled ? 'Cancelled' : body.error
      } else {
        await job.writer.close()
        const file = await job.writer.file()
        if (job.cancelled) { job.state = 'cancelled'; job.error = 'Cancelled'; return this.publicJob(job) }
        if (!file.size || file.size !== job.bytes) throw new Error('The completed export file does not match its writes.')
        const previous = this.record, row = { id: job.id, output: job.output, key: `export-${job.id}`, size: file.size, preset: job.spec.preset, provenance: 'completed', available: true, completed: Date.now() }
        const record = { ...copy(previous), deliveries: [...previous.deliveries, row], version: previous.version + 1, updated: Date.now() }
        // Admission is synchronous. Cancellation is no longer accepted once this commit starts.
        job.state = 'committing'; this.emit('job', this.publicJob(job))
        await this.storage.commit(record, previous.version); this.record = record
        job.state = 'done'; job.progress = 1; this.emit('project', this.snapshot())
      }
    } catch (error) { job.state = 'failed'; job.error = error.message; throw error }
    finally {
      try { if (job.state === 'done') await job.writer.release(); else await job.writer.dispose() }
      finally { job.finished = Date.now(); this.emit('job', this.publicJob(job)); delete job.writer }
    }
    return this.publicJob(job)
  }
  async openDeliveryPreview(id, root) {
    const context = this.context()
    if (root !== this.root()) throw new Error('The project changed. Refresh its saved exports.')
    const row = this.record?.deliveries.find(row => row.id === id)
    if (!row || row.provenance !== 'completed') throw new Error('Choose a completed saved export.')
    const file = await this.storage.outputFile(context.id, row.key)
    this.assert(context)
    if (!file.size || file.size !== row.size) throw new Error('This saved output changed or is missing.')
    const previewID = this.uuid(), url = this.urls.createObjectURL(file)
    this.resources.set(`delivery:${previewID}`, { url }); this.urlFiles.set(url, file)
    return { previewID, root, id, url, name: row.output.split('/').pop(), bytes: file.size, preset: row.preset,
      completed: row.completed, audioOnly: row.preset.startsWith('audio') }
  }
  releaseDeliveryPreview(previewID) {
    const key = `delivery:${previewID}`, resource = this.resources.get(key)
    if (!resource) return
    this.resources.delete(key); this.urlFiles.delete(resource.url); this.urls.revokeObjectURL(resource.url)
  }
  async downloadDelivery(id, root) {
    if (root !== this.root()) throw new Error('The project changed. Refresh its saved exports.')
    const record = this.record.deliveries.find(row => row.id === id)
    if (!record) throw new Error('This completed export is unavailable.')
    const file = await this.storage.outputFile(this.record.id, record.key)
    if (file.size !== record.size || !file.size) throw new Error('This saved export changed or is missing.')
    this.download(file, record.output.split('/').pop()); return { offered: true }
  }
  /** Offers the open timeline or its captions as a download. Nothing is stored in the project. */
  exportInterchange(body) {
    if (!this.record) throw new Error('Create a project first.')
    const { name, text, warnings } = exportInterchange(this.record.project, body)
    this.download(new Blob([text]), name)
    return { path: name, downloaded: true, warnings }
  }
  /** Previews a chosen timeline or caption file. With `apply`, a timeline replaces the project in one undoable step. */
  async importInterchange({ name, text, apply, expectedVersion }, context) {
    if (!this.record) throw new Error('Create a project first.')
    if (expectedVersion !== undefined && expectedVersion !== this.record.version) throw new Error('The project changed. Preview the import again before applying it.')
    const read = readInterchange(String(name ?? ''), text, this.record.project, this.uuid)
    if (read.captions || !apply) return { ...read, version: this.record.version }
    const { project } = this.core.applyOps(this.record.project, [{ op: 'replace', project: read.project }])
    return { ...await this.commit(project, context), applied: true, missing: read.missing, warnings: read.warnings }
  }
  async syncAngles(body, context) {
    const request = syncRequest(body), signals = []
    for (const src of request.srcs) {
      signals.push(await this.media.monoSignal(this.file(src), request.rate, request.maxSeconds)); this.assert(context)
    }
    // Warnings name files as Media shows them, not by their stored copy.
    const srcs = request.srcs.map(src => this.record.project.assets[src]?.name ?? src)
    const result = await this.media.alignSignals(signals, { ...request, srcs })
    this.assert(context); return result
  }
  download(file, name, release, identity) {
    // A blob with no type makes Chrome on Android save `Untitled.arya` as `Untitled.arya.txt`; a binary type keeps the name.
    const typed = file.type ? file : new Blob([file], { type: 'application/octet-stream' })
    const url = this.urls.createObjectURL(typed), element = document.createElement('a')
    try { element.href = url; element.download = name; document.body.appendChild(element); element.click() }
    catch (error) { this.urls.revokeObjectURL(url); if (release) Promise.resolve(release()).catch(() => {}); throw error }
    finally { element.remove() }
    if (release && identity) this.temporaryConsumers.set(`${identity.projectID}:${identity.key}`, { url, release })
    else setTimeout(() => this.urls.revokeObjectURL(url), 60_000)
  }
  async releaseTemporaryBackup(projectID, key, savedAcknowledgment) {
    const consumer = this.temporaryConsumers.get(`${projectID}:${key}`)
    if (consumer) {
      if (savedAcknowledgment !== true) throw new Error('Confirm that the backup download has finished saving before releasing it.')
      this.urls.revokeObjectURL(consumer.url)
      await consumer.release(); this.temporaryConsumers.delete(`${projectID}:${key}`)
    } else await this.storage.clearTemporaryBackup(projectID, key)
    return { released: true }
  }
  async request(path, body) {
    const url = new URL(path, 'https://arya.invalid'), route = url.pathname
    if (route === '/api/project') { const context = this.context(); return this.queue(() => this.refreshSnapshot(context)) }
    if (route === '/api/caps') return this.caps()
    if (route === '/api/assistant/status') return this.assistantStatus()
    if (route === '/api/luts') return { luts: [] }
    if (route === '/api/ui-state') { this.uiState = copy(body ?? {}); return { accepted: true, host: 'browser-local' } }
    if (route === '/api/video/caps') return this.caps().video
    if (route === '/api/browser/projects') return { projects: (await this.storage.list()).map(({ id, project, updated }) => ({ id, name: project.name, updated })) }
    if (route === '/api/browser/storage') return this.storage.status()
    if (route === '/api/browser/persist') return this.storage.requestPersistence()
    if (route === '/api/browser/import/cancel') { if (this.importState.state === 'committing') return { cancelled: false, reason: 'Imported media is being saved. Cancellation is no longer available.' }; this.importController?.abort(new Error('Import cancelled. Completed copies remain available to retry.')); return { cancelled: !!this.importController } }
    if (route === '/api/browser/copies') { const files = this.copies(); return { paths: files.map(row => row.path), files } }
    if (route === '/api/export/progress') {
      const job = this.job(body?.id)
      if (Number.isFinite(body.progress)) job.progress = Math.max(job.progress, Math.min(1, Math.max(0, body.progress)))
      this.emit('job', this.publicJob(job)); return { state: job.state, queued: job.state === 'queued', cancelled: !!job.cancelled }
    }
    if (route === '/api/jobs/cancel') { const job = this.job(body?.id); if (job.state === 'committing') return { cancelled: false, reason: 'The completed file is being saved. Cancellation is no longer available.' }; if (active(job)) { job.cancelled = true; job.state = 'cancelling'; this.emit('job', this.publicJob(job)) } return { cancelled: !!job.cancelled } }
    if (route === '/api/export/finish') return this.queue(() => this.finish({ ...body }))
    if (route === '/api/deliveries') {
      const context = this.context(), rows = []
      for (const row of this.record?.deliveries ?? []) {
        try {
          const file = await this.storage.outputFile(this.record.id, row.key), available = file.size === row.size
          rows.push({ ...row, available, ...(available ? {} : { problem: 'This saved export changed in browser storage. Render it again.' }) })
        }
        catch { rows.push({ ...row, available: false, problem: 'The saved output is missing from this browser.' }) }
      }
      this.assert(context); return { root: this.root(), deliveries: rows, warnings: [], actions: ['preview', 'download'] }
    }
    if (route === '/api/deliveries/access' && body?.action === 'preview') return this.openDeliveryPreview(body.id, body.root)
    if (route === '/api/deliveries/access' && body?.action === 'download') return this.downloadDelivery(body.id, body.root)
    if (route === '/api/strip') {
      const context = this.context(), src = url.searchParams.get('src'), asset = this.record?.project.assets[src], key = `strip:${src}`
      if (!asset?.hasVideo) throw new Error('Choose a picture source.')
      if (!this.resources.has(key)) {
        const value = await this.media.strip(this.file(src), asset)
        this.assert(context)
        if (this.resources.has(key)) return { ...this.resources.get(key), blob: undefined }
        const image = this.urls.createObjectURL(value.blob)
        this.resources.set(key, { ...value, blob: undefined, url: image })
      }
      const { blob, ...value } = this.resources.get(key); return value
    }
    if (route === '/api/peaks') {
      const context = this.context(), src = url.searchParams.get('src'), key = `peaks:${src}`
      if (this.resources.has(key)) return copy(this.resources.get(key).value)
      const asset = this.record?.project.assets[src]
      if (asset && (!Number.isFinite(asset.duration) || asset.duration <= 0 || asset.duration > MAX_PEAKS_DURATION)) {
        const empty = { peaks: [] }
        this.resources.set(key, { value: empty })
        return copy(empty)
      }
      const value = await this.media.peaks(this.file(src))
      this.assert(context)
      if (!this.resources.has(key)) this.resources.set(key, { value: copy(value) })
      return copy(this.resources.get(key).value)
    }
    if (route === '/api/multicam/sync') return this.syncAngles(body, this.context())
    const context = this.context()
    return this.queue(async () => {
      this.assert(context)
      if (route === '/api/interchange/export') return this.exportInterchange(body)
      if (route === '/api/interchange/import') return this.importInterchange(body ?? {}, context)
      if (route === '/api/new') return this.newProject(body)
      if (route === '/api/browser/open') return this.openProject(body?.id)
      if (route === '/api/import') return this.importPaths(body?.paths, context)
      if (route === '/api/browser/copies/discard') return this.discardCopies(body?.paths, context)
      if (route === '/api/export') return this.export(body)
      if (route === '/api/ops') {
        if (!this.record) throw new Error('Create a project before editing.')
        if (body?.expectedVersion !== undefined && body.expectedVersion !== this.record.version) throw new Error('The project changed. Refresh before applying this edit.')
        const ops = Array.isArray(body?.ops) ? body.ops : [body?.ops]
        if (ops.some(op => op?.op === 'import')) throw new Error('Use the media importer to register verified project files.')
        for (const op of ops) if (op?.src && !this.record.project.assets[op.src]) throw new Error('Import this media before placing it on the timeline.')
        const result = this.core.applyOps(this.record.project, ops)
        for (const path of Object.keys(result.project.assets)) if (!this.files.has(path) && !Object.hasOwn(this.record.project.assets, path)) throw new Error('This edit references media that is not stored in the project.')
        return this.commit(result.project, context, { created: result.created })
      }
      if (route === '/api/undo' || route === '/api/redo') {
        if (!this.record) throw new Error('Create a project first.')
        const previous = this.record, undo = route.endsWith('undo'), from = undo ? previous.past : previous.future
        // moved and history are what the local server returns for the same routes.
        if (!from.length) return { ...this.snapshot(), moved: false, history: { undo: previous.past.length, redo: previous.future.length } }
        const record = { ...copy(previous), version: previous.version + 1, project: copy(from.at(-1)), past: undo ? from.slice(0, -1) : [...previous.past, previous.project], future: undo ? [...previous.future, previous.project] : from.slice(0, -1), updated: Date.now() }
        await this.storage.commit(record, previous.version); this.assert(context); this.record = record; this.syncMissingMedia(); this.emit('project', this.snapshot()); return { ...this.snapshot(), moved: true, history: { undo: record.past.length, redo: record.future.length } }
      }
      if (route === '/api/forget') {
        const project = copy(this.record.project)
        for (const path of body?.paths ?? []) {
          if (JSON.stringify([project.tracks, project.comps, project.library]).includes(JSON.stringify(path))) throw new Error('This media is still used by the timeline or library. Remove its uses first.')
          delete project.assets[path]
        }
        return this.commit(project, context)
      }
      throw new Error(this.unsupportedMessage())
    })
  }
}
