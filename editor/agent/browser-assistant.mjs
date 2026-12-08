import { execFile } from 'node:child_process'
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { promisify } from 'node:util'
import { monitorEventLoopDelay } from 'node:perf_hooks'
import { startBridge } from './bridge.mjs'
import { executable, providerStatus, PROVIDERS, subscriptionEnvironment } from './adapters.mjs'
import { identifier, redact, validateCall } from './protocol.mjs'
import { guardedOutput } from '../core/output-path.js'
import { PREVIEW_STEP_ROUTES } from '../core/assistant-steps.js'
import { validateRoutingPreferences, selectRoute } from '../core/assistant-routing.mjs'
import { createAssistantCatalog } from './assistant-catalog.mjs'
import { readCodexCatalog } from './catalog-discovery.mjs'
import { createProbeTiming } from './probe-timing.mjs'
import { fileURLToPath } from 'node:url'
import { SHARING_VERSION, normalizeSharingEnvelope, sharingScopeForRoute, sameSharingScope, sameSharingRecipients, loopbackCompanion, canonicalCompanion, sharingDisclosure } from '../core/assistant-sharing.mjs'
import { agentProjectView, HISTORY_NOTE, runHistory } from './agent-views.mjs'
import { progressLabel, stepLabel, waitingAfter } from './step-labels.mjs'
import { createToolOutcomes, editedOutcome, recordToolOutcome, recordCompletedJobOutcome, savedSummary, unfinishedJobsOutcome, unresolvedToolOutcome } from './tool-outcomes.mjs'

const exec = promisify(execFile)
const names = { chatgpt: 'ChatGPT', 'claude-code': 'Claude Code', codex: 'Codex', antigravity: 'Google Antigravity', 'gemini-cli': 'Gemini CLI · retired', custom: 'Custom agent' }
const CHATGPT_USAGE_URL = 'https://chatgpt.com/settings/usage'
const installs = { 'claude-code': 'https://code.claude.com/docs/en/setup', codex: 'https://developers.openai.com/codex/cli/', antigravity: 'https://antigravity.google/download', 'gemini-cli': 'https://geminicli.com/docs/get-started/installation/' }
const loginArgs = { 'claude-code': ['auth', 'login', '--claudeai'], codex: ['login'], antigravity: [] }
const apiOverrides = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY', 'OPENAI_API_KEY', 'OPENAI_BASE_URL', 'CODEX_API_KEY', 'CODEX_ACCESS_TOKEN', 'OPENAI_FEDERATION_RULE_ID', 'OPENAI_IDENTITY_TOKEN_FILE', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'AGY_GATEWAY_API_KEY', 'AGY_GATEWAY_URL', 'AGY_ADC_AUTH', 'GOOGLE_GENAI_USE_VERTEXAI', 'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT']
const shellQuote = value => `'${value.replaceAll("'", "'\\''")}'`
const failure = (message, status = 400) => Object.assign(new Error(message), { status })
// What the last request's preview became. The pending text matches the outcome drive()
// publishes for a preview run, and stays until the user decides.
const PREVIEW_OUTCOMES = {
  pending: 'Preview mode was on. Proposed edits are applied only when you choose Apply.',
  applied: 'You applied the preview. Use Undo this change to remove it.',
  failed: 'The preview stopped before every step finished. Edits made before the failure stay in the project.',
  discarded: 'You discarded the preview. No edits were applied.',
  undone: 'You undid the applied preview.',
}
const sleep = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds))
// fetch failed below HTTP: the connection was reset, closed or refused. The request may not have
// arrived, or its answer was lost. A kept-alive socket that the bridge closed during a stall of
// the shared event loop fails this way, and the next attempt opens a new connection.
const NETWORK_CODES = new Set(['ECONNRESET', 'EPIPE', 'UND_ERR_SOCKET', 'ECONNREFUSED'])
const networkCode = error => error instanceof TypeError && NETWORK_CODES.has(error.cause?.code) ? error.cause.code : null
const bridgeRequestKind = route => /\/tools\/[^/]+$/.test(route) ? 'tool-result' : /\/events\?/.test(route) ? 'events' : /\/cancel$/.test(route) ? 'cancel' : 'run'
const EVENT_LOOP_WINDOW_MS = 30000
const object = value => value && typeof value === 'object' && !Array.isArray(value)
const bounded = (value, bytes, message) => { if (Buffer.byteLength(JSON.stringify(value)) > bytes) throw failure(message); return value }

function preferences(value, providers = PROVIDERS) {
  if (!object(value) || Object.keys(value).some(key => !['provider', 'model', 'agent', 'effort', 'mode', 'priority', 'enabledModels', 'allowAdditionalSpend', 'allowAPIBilling', 'catalogBound'].includes(key))) throw failure('Use only provider, model, agent and routing preferences.')
  bounded(value, 64 * 1024, 'Assistant preferences exceeded 64 KiB.')
  if (value.provider !== undefined && !providers.includes(value.provider)) throw failure('Choose a supported agent provider.')
  if (value.provider !== undefined && value.provider !== 'claude-code' && value.agent) throw failure('The Agent selector is supported by Claude Code. Leave it empty for this provider.')
  return validateRoutingPreferences(value)
}


// An agent run could otherwise turn a Figma import into a request to any web or loopback
// address, carrying project data in the URL. Allow Figma's hosts and the desktop app's server.
function figmaAssetURL(source) {
  let url
  try { url = new URL(source) } catch { return false }
  if (url.username || url.password) return false
  if (url.protocol === 'https:') return url.hostname === 'figma.com' || url.hostname.endsWith('.figma.com') || url.hostname === 'figma-alpha-api.s3.us-west-2.amazonaws.com'
  return url.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(url.hostname) && url.port === '3845'
}

export function confinedFile(root, value) {
  if (typeof value !== 'string' || !value || value.length > 4096 || /[\0\\]/.test(value) || /^[a-z][a-z0-9+.-]*:/i.test(value)) throw failure('Use a file inside this project.')
  const base = fs.realpathSync(root), file = path.resolve(root, value)
  if (file !== path.resolve(root) && !file.startsWith(path.resolve(root) + path.sep)) throw failure('Agent files must stay inside the project.')
  let existing = file
  for (;;) {
    try { fs.lstatSync(existing); break }
    catch (error) { if (error.code !== 'ENOENT') throw error; const parent = path.dirname(existing); if (parent === existing) throw failure('The project file cannot be resolved.'); existing = parent }
  }
  let actual
  try { actual = fs.realpathSync(existing) } catch { throw failure('Agent files cannot use unresolved symbolic links.') }
  if (actual !== base && !actual.startsWith(base + path.sep)) throw failure('Agent files cannot follow a link outside the project.')
  const resolved = path.join(actual, path.relative(existing, file))
  return path.join(path.resolve(root), path.relative(base, resolved))
}

// A preview step's path names a processing route, not a file. Only the listed routes are
// exempt, and each step's body is checked like any other request body.
function checkProposal(root, body) {
  if (!object(body)) return checkFiles(root, body)
  const { steps, ...rest } = body
  checkFiles(root, rest)
  if (!Array.isArray(steps)) return checkFiles(root, steps, 'steps')
  for (const step of steps) {
    if (!object(step)) { checkFiles(root, step, 'steps'); continue }
    const { path: route, ...fields } = step
    if (!PREVIEW_STEP_ROUTES.includes(route)) throw failure(`Preview step paths are ${PREVIEW_STEP_ROUTES.join(', ')}.`)
    checkFiles(root, fields)
  }
}

function checkFiles(root, value, key = '', depth = 0) {
  if (depth > 40) throw failure('Tool arguments are nested too deeply.')
  if (typeof value === 'string' && ['src', 'path', 'dir', 'proxy', 'out', 'lut'].includes(key)) confinedFile(root, value)
  if (Array.isArray(value)) {
    for (const child of value) {
      if (typeof child === 'string' && ['srcs', 'paths'].includes(key)) confinedFile(root, child)
      else checkFiles(root, child, key, depth + 1)
    }
  } else if (object(value)) for (const [field, child] of Object.entries(value)) {
    if (field === 'assets' && object(child)) for (const source of Object.keys(child)) confinedFile(root, source)
    checkFiles(root, child, field, depth + 1)
  }
}

export function createBrowserAssistant(options) {
  const root = path.resolve(options.root), settingsFile = path.join(root, '.reel', 'assistant-settings.json'), sharingFile = path.join(root, '.reel', 'assistant-sharing.json')
  // Host-only bounds also let fixture tests exercise timeout cleanup without waiting 15s.
  const requestTimeoutMs = options.requestTimeoutMs ?? 15000, cleanupTimeoutMs = options.cleanupTimeoutMs ?? 18000
  // Waits before the second and third attempt of a bridge request that failed below HTTP.
  const retryDelaysMs = options.retryDelaysMs ?? [150, 600]
  if (!Array.isArray(retryDelaysMs) || retryDelaysMs.length > 2 || retryDelaysMs.some(value => !Number.isInteger(value) || value < 0 || value > 600)) throw new TypeError('Assistant host retries are at most two, each within 600 ms.')
  if (!Number.isInteger(requestTimeoutMs) || requestTimeoutMs < 1 || requestTimeoutMs > 15000 || !Number.isInteger(cleanupTimeoutMs) || cleanupTimeoutMs < 1 || cleanupTimeoutMs > 18000) throw new TypeError('Assistant host timeouts must be positive and within their default limits.')
  const ownerClosures = new WeakMap()
  let sharingGeneration = 0, grantRecord = null
  // A key kept on this computer, outside every project. A saved permission is an HMAC under it,
  // so a permission file copied from another computer, or written by hand, is never accepted.
  // The caller names the file (server.mjs uses ~/.arya/assistant-host-key). Without one this host
  // writes nothing outside the project and a permission lasts until the server stops.
  const hostKeyFile = typeof options.hostKeyFile === 'string' && path.isAbsolute(options.hostKeyFile) ? options.hostKeyFile : null
  const accountCacheMs = options.accountCacheMs ?? 15000
  const accountCache = new Map()
  const reviews = new Map()
  // ChatGPT is offered only when the host injects its Sign in with ChatGPT account.
  const providerIDs = options.chatgpt ? ['chatgpt', ...PROVIDERS] : PROVIDERS
  let settings = preferences({}), bridge = null, bridgePromise = null, closed = false, active = null
  let configurationRevision = 0
  let providerCache = null, providerCheckedAt = null, statusPromise = null, explicitStatusPromise = null, catalogCache = []
  let publicStatus = { available: false, configured: false, reason: 'Checking the installed CLI account status.' }
  let state = { state: 'idle', text: '', runId: null, phase: '', startedAt: null, updatedAt: null, finishedAt: null }
  const platform = options.platform ?? process.platform
  const statusProvider = options.providerStatus ?? providerStatus
  const resolveExecutable = options.executable ?? executable
  // Each route check and each slow check in the agent process writes one line with its duration.
  const probeTiming = createProbeTiming({ log: message => options.diagnostic?.(message) })
  const catalogHost = probeTiming.catalog(createAssistantCatalog({ custom: options.custom, chatgpt: options.chatgpt, executable: resolveExecutable, ...(options.catalogOptions ?? {}), providerStatus: probeTiming.probe('editor', 'accounts', options.catalogOptions?.providerStatus ?? statusProvider), readCodexCatalog: probeTiming.probe('editor', 'models', options.catalogOptions?.readCodexCatalog ?? readCodexCatalog) }))
  const launchLogin = options.launchLogin ?? ((command, args, env) => exec(command, args, { env, timeout: 10000, maxBuffer: 64 * 1024 }))
  try {
    const file = guardedOutput(root, settingsFile)
    if (fs.existsSync(file)) {
      if (fs.statSync(file).size > 64 * 1024) throw failure('Saved assistant preferences exceeded 64 KiB.')
      settings = preferences(JSON.parse(fs.readFileSync(file, 'utf8')), providerIDs)
    }
  } catch (error) { options.diagnostic?.(redact(error.message)) }
  try {
    const file = guardedOutput(root, sharingFile)
    if (fs.existsSync(file)) {
      if (fs.statSync(file).size > 64 * 1024) throw failure('Saved sharing permission exceeded 64 KiB.')
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'))
      if (typeof saved.credentialDigest !== 'string' || !/^[a-f0-9]{64}$/.test(saved.credentialDigest)) throw failure('Saved sharing permission cannot be verified.')
      // binding 2 is a digest that outlasts this server (see durableDigest). Any other record is
      // tied to the server that wrote it and is never accepted by a later one. session is the
      // digest of the bridge this server has confirmed the permission for; it is not stored.
      grantRecord = { sharing: normalizeSharingEnvelope(saved.sharing), credentialDigest: saved.credentialDigest, ...(saved.binding === 2 ? { binding: 2 } : {}), session: null }
    }
  } catch (error) { options.diagnostic?.(redact(error.message)) }
  const invalidateReviews = () => { sharingGeneration++; reviews.clear() }
  // The server and the bridge share one event loop. A stall longer than the bridge's 5 s
  // keep-alive closes the host's connection, so a failed run logs the longest stall it saw.
  let loopDelay = null, loopWindowStart = 0, loopPreviousMax = 0
  const watchLoopDelay = () => {
    if (!loopDelay) { loopDelay = monitorEventLoopDelay({ resolution: 20 }); loopDelay.enable(); loopWindowStart = Date.now(); return }
    if (Date.now() - loopWindowStart < EVENT_LOOP_WINDOW_MS) return
    loopPreviousMax = loopDelay.max; loopDelay.reset(); loopWindowStart = Date.now()
  }
  /** The longest event-loop delay in the current window and the one before it. */
  const loopDelayReport = () => loopDelay ? `event-loop delay max ${Math.round(Math.max(loopDelay.max, loopPreviousMax) / 1e6)} ms over the last ${Math.round((Date.now() - loopWindowStart + (loopPreviousMax ? EVENT_LOOP_WINDOW_MS : 0)) / 1000)} s` : 'event-loop delay not measured'
  const projectVersion = () => options.getVersion ? options.getVersion() : options.getOutline().version
  const persistGrant = () => {
    fs.mkdirSync(guardedOutput(root, path.dirname(sharingFile)), { recursive: true })
    if (!grantRecord) { try { fs.unlinkSync(guardedOutput(root, sharingFile)) } catch (error) { if (error.code !== 'ENOENT') throw error }; return }
    const temporary = path.join(path.dirname(sharingFile), `assistant-sharing-${randomUUID()}.part.json`)
    try {
      fs.writeFileSync(guardedOutput(root, temporary), `${JSON.stringify({ sharing: grantRecord.sharing, credentialDigest: grantRecord.credentialDigest, ...(grantRecord.binding === 2 ? { binding: 2 } : {}) })}\n`, { mode: 0o600, flag: 'wx' })
      fs.renameSync(guardedOutput(root, temporary), guardedOutput(root, sharingFile))
    } finally { try { fs.unlinkSync(guardedOutput(root, temporary)) } catch {} }
  }
  const publish = next => {
    const at = Date.now()
    state = { ...state, ...next, updatedAt: at, ...(['done', 'error', 'cancelled'].includes(next.state) ? { finishedAt: at } : {}) }
    options.onState?.({ ...state, provider: settings.provider, providerName: names[settings.provider] })
  }
  const assertOpen = () => { if (closed) throw failure('The browser assistant has closed.', 410) }
  const assertRun = run => {
    assertOpen()
    if (active !== run || run.cancelled || run.terminal) throw failure('This assistant run is no longer active.', 410)
    if (run.sharingGeneration !== sharingGeneration) throw failure('Sharing permission changed. Review assistant sharing before sending.', 403)
    if (options.getIdentity() !== run.identity) throw failure('The project changed. Start a new assistant request.', 409)
    if (run.chatgptIdentity && options.chatgpt?.sharingIdentity() !== run.chatgptIdentity) throw failure('The ChatGPT account changed. Review assistant sharing before sending.', 403)
  }
  const registerJob = (run, job) => {
    assertRun(run)
    if (!identifier(job.id) || !['/api/jobs/cancel', '/api/analysis/jobs/cancel', '/api/video/jobs/cancel'].includes(job.path)) throw failure('Invalid owned processing job.')
    if (run.jobs.size >= 128 && !run.jobs.has(`${job.path}:${job.id}`)) throw failure('The assistant created too many processing jobs.')
    run.jobs.set(`${job.path}:${job.id}`, job)
  }
  const cancelJobs = async run => {
    if (run.jobCancellation) return run.jobCancellation
    run.jobCancellation = (async () => {
    const jobs = [...run.jobs.values()]
    const results = await Promise.allSettled(jobs.map(async job => {
      const current = options.jobState?.(job)
      if (['done', 'failed', 'cancelled'].includes(current)) return
      if (!options.cancelJob) throw failure('Processing cancellation is unavailable.')
      const result = await options.cancelJob(job)
      if (result?.error) throw failure('Processing did not confirm cancellation.')
    }))
    results.forEach((result, i) => { if (result.status === 'fulfilled') run.jobs.delete(`${jobs[i].path}:${jobs[i].id}`) })
    if (results.some(result => result.status === 'rejected')) run.stopUnconfirmed = true
    return !run.stopUnconfirmed
    })()
    return run.jobCancellation
  }
  const loadProviders = refresh => {
    statusPromise = Promise.resolve().then(() => catalogHost.status({ wait: true, refresh })).then(value => {
      providerCache = value.providers; catalogCache = value.catalogs; providerCheckedAt = Date.now()
    }).catch(() => { providerCache = []; catalogCache = []; providerCheckedAt = Date.now() }).finally(() => { statusPromise = null })
    return statusPromise
  }
  const refreshProviders = (refresh = false) => {
    if (refresh) {
      if (!explicitStatusPromise) explicitStatusPromise = (async () => {
        if (statusPromise) await statusPromise
        await loadProviders(true)
      })().finally(() => { explicitStatusPromise = null })
      return explicitStatusPromise
    }
    if (!statusPromise && (!providerCache || Date.now() - providerCheckedAt > 15000)) loadProviders(false)
    return statusPromise
  }
  const status = async ({ wait = false, refresh = false } = {}) => {
    assertOpen()
    const pending = refreshProviders(refresh)
    if ((wait || refresh) && pending) await pending
    assertOpen()
    const raw = providerCache ?? []
    const providers = providerIDs.map(id => {
      const item = raw.find(value => value.id === id) ?? { id, installed: null, authenticated: null }
      const custom = id === 'custom', installed = item.installed === true
      const available = !custom && installed && item.available !== false && item.authenticated === true
      return { id, name: names[id], available, installed: item.installed ?? null, authenticated: custom ? null : item.authenticated ?? null,
        modelSelectionSupported: item.modelSelectionSupported === true, billingMode: item.billingMode ?? 'unknown', adapterManaged: item.adapterManaged === true, adapterSupported: custom ? false : item.adapterSupported ?? ['claude-code', 'codex', 'antigravity', 'chatgpt'].includes(id), catalogReason: item.catalogReason ?? null, productLoginApproval: item.productLoginApproval ?? 'unknown',
        reason: custom ? options.custom ? 'Custom editing is unavailable on this host. Choose Claude Code or Codex. Your custom preferences are saved.' : 'Custom editing is unavailable on this host. Choose Claude Code or Codex.' : String(item.reason ?? (statusPromise ? 'Checking the installed CLI account status.' : 'Provider account status is unavailable.')).slice(0, 500),
        installURL: installs[id] ?? null, loginCommand: id === 'antigravity' ? 'Use Sign in to open Arya’s separate Antigravity profile.' : loginArgs[id] ? `${id === 'claude-code' ? 'claude' : 'codex'} ${loginArgs[id].join(' ')}` : null,
        canLogin: platform === 'darwin' && installed && !!loginArgs[id] }
    })
    const selected = providers.find(value => value.id === settings.provider)
    const autoPreview = settings.mode === 'auto' ? selectRoute({ preferences: settings, catalogs: catalogCache, providers: raw, request: { requiresImage: true }, now: options.now?.() ?? Date.now() }) : null
    const manualPreview = settings.mode === 'manual' && (settings.catalogBound || settings.effort) ? selectRoute({ preferences: settings, catalogs: catalogCache, providers: raw, now: options.now?.() ?? Date.now() }) : null
    const currentRoute = autoPreview ?? manualPreview
    publicStatus = { available: currentRoute ? currentRoute.ok : selected.available, configured: currentRoute ? currentRoute.ok : selected.available, ...settings, providerName: settings.mode === 'auto' ? 'Auto' : names[settings.provider], reason: currentRoute ? currentRoute.ok ? settings.mode === 'auto' ? 'Auto is ready to choose from your enabled verified models.' : 'Your verified Manual model is ready.' : currentRoute.reason : selected.reason,
      chatgpt: chatgptPublic(), routingSupported: true, sharingConsentVersion: SHARING_VERSION, catalogs: catalogCache, autoPreview, manualPreview, bridgeConnected: !!bridge, providers, sharing: { approved: !!grantRecord }, usage: null, loading: !!statusPromise || !!explicitStatusPromise, checkedAt: providerCheckedAt, ...state }
    return publicStatus
  }
  const configure = async body => {
    assertOpen()
    if (active) throw failure('Cancel or finish the current assistant request before changing providers.', 409)
    const next = preferences(body, providerIDs)
    if (next.provider === 'custom' && !options.custom) throw failure('Custom agents must be configured when the server starts.')
    const currentConfigurationRevision = ++configurationRevision
    const addedModels = next.enabledModels.filter(item => !settings.enabledModels.some(previous => previous.provider === item.provider && previous.model === item.model))
    if (addedModels.length || next.mode === 'manual' && (next.effort || next.catalogBound)) {
      const metadata = await catalogHost.status({ wait: true })
      assertOpen()
      if (active) throw failure('Cancel or finish the current assistant request before changing providers.', 409)
      if (currentConfigurationRevision !== configurationRevision) throw failure('A newer assistant preference request replaced this save. Review the current settings.', 409)
      for (const item of addedModels) {
        const model = metadata.catalogs.find(row => row.provider === item.provider)?.models.find(row => row.id === item.model)
        if (!model || !model.listed || model.hidden || model.available === false) throw failure('Enable only exact models from the host’s verified catalog. Refresh status first.')
      }
      if (next.mode === 'manual' && (next.effort || next.catalogBound)) {
        const route = selectRoute({ preferences: next, catalogs: metadata.catalogs, providers: metadata.providers, now: options.now?.() ?? Date.now() })
        if (!route.ok) throw failure(route.reason)
      }
    }
    fs.mkdirSync(guardedOutput(root, path.dirname(settingsFile)), { recursive: true })
    const temporary = path.join(path.dirname(settingsFile), `assistant-settings-${randomUUID()}.part.json`)
    try {
      fs.writeFileSync(guardedOutput(root, temporary), `${JSON.stringify(Object.keys(body).some(key => !['provider', 'model', 'agent'].includes(key)) ? next : { provider: next.provider, model: next.model, agent: next.agent })}\n`, { mode: 0o600, flag: 'wx' })
      fs.renameSync(guardedOutput(root, temporary), guardedOutput(root, settingsFile))
    } finally { try { fs.unlinkSync(guardedOutput(root, temporary)) } catch {} }
    settings = next
    invalidateReviews()
    publish({ state: 'idle', text: '', runId: null, phase: '', startedAt: null, finishedAt: null, routing: null })
    return status({ wait: true })
  }
  const login = async body => {
    assertOpen()
    if (!object(body) || Object.keys(body).some(key => key !== 'provider')) throw failure('Sign-in accepts only a provider.')
    const provider = body.provider ?? settings.provider
    if (platform !== 'darwin' || !loginArgs[provider]) throw failure('Use the provider sign-in on the companion Mac running macOS. Gemini CLI individual sign-in is retired; choose Google Antigravity.')
    const command = await resolveExecutable(provider === 'claude-code' ? 'claude' : provider === 'antigravity' ? 'agy' : 'codex')
    assertOpen()
    if (!command) throw failure(`Install ${names[provider]} before signing in.`)
    const resolved = fs.realpathSync(command)
    if (!fs.statSync(resolved).isFile()) throw failure('The provider CLI is not an executable file.')
    fs.accessSync(resolved, fs.constants.X_OK)
    const directory = guardedOutput(root, path.join(root, '.reel', 'cache', 'assistant-login'))
    fs.mkdirSync(directory, { recursive: true })
    const file = guardedOutput(root, path.join(directory, `${provider}-${randomUUID()}.command`))
    const original = process.env, cleaned = subscriptionEnvironment(original)
    // Terminal runs a fixed provider login. Preferences never become shell arguments.
    const invocation = provider === 'antigravity' ? [process.execPath, fileURLToPath(new URL('./antigravity.mjs', import.meta.url)), '--login', resolved] : [resolved, ...loginArgs[provider]]
    const script = `#!/bin/sh\nexec /usr/bin/env ${[...apiOverrides, 'NODE_OPTIONS', 'NODE_PATH'].flatMap(key => ['-u', shellQuote(key)]).join(' ')} ${invocation.map(shellQuote).join(' ')}\n`
    fs.writeFileSync(file, script, { mode: 0o700, flag: 'wx' })
    try { await launchLogin('/usr/bin/open', ['-a', 'Terminal', guardedOutput(root, file)], cleaned) }
    catch { try { fs.unlinkSync(guardedOutput(root, file)) } catch {}; throw failure('Terminal could not open the provider sign-in. Run the displayed login command in Terminal.') }
    assertOpen()
    invalidateReviews(); grantRecord = null; persistGrant(); accountCache.clear()
    providerCache = null; providerCheckedAt = null; catalogHost.invalidate()
    return { started: true, provider, authenticated: false, reason: 'Complete the provider sign-in in Terminal, then refresh account status.' }
  }
  // Sign in with ChatGPT. The account object owns OAuth and tokens; this host exposes only
  // non-secret status, and every account change needs a fresh sharing review.
  const chatgptPublic = () => {
    if (!options.chatgpt) return { supported: false }
    try { return options.chatgpt.status() } catch { return { supported: true, signedIn: false, planUsage: false, email: '', active: null, accounts: [], welcome: false, usageURL: CHATGPT_USAGE_URL, attempt: { state: 'idle', message: '', startURL: null }, error: 'ChatGPT sign-in status is unavailable.' } }
  }
  const chatgptAccount = () => {
    assertOpen()
    if (!options.chatgpt) throw failure('Sign in with ChatGPT is not available in this editor.', 404)
    return options.chatgpt
  }
  const savedAccount = value => value === undefined || typeof value === 'string' && /^[A-Za-z0-9_-]{16}$/.test(value)
  const chatgptSignIn = async (body = {}) => {
    const account = chatgptAccount()
    if (!object(body) || Object.keys(body).some(key => !['account', 'newAccount', 'enablePlan'].includes(key)) || !savedAccount(body.account) || ['newAccount', 'enablePlan'].some(key => body[key] !== undefined && typeof body[key] !== 'boolean')) throw failure('ChatGPT sign-in accepts only a saved account, newAccount and enablePlan.')
    if (active) throw failure('Cancel or finish the current assistant request before changing ChatGPT accounts.', 409)
    const result = await account.signIn({ account: body.account, newAccount: body.newAccount === true, enablePlan: body.enablePlan === true })
    return { started: true, opened: result.opened, chatgpt: account.status() }
  }
  const chatgptCancel = async () => { const account = chatgptAccount(); return { ...account.cancelSignIn(), chatgpt: account.status() } }
  const chatgptSignOut = async (body = {}) => {
    const account = chatgptAccount()
    if (!object(body) || Object.keys(body).some(key => key !== 'account') || !savedAccount(body.account)) throw failure('Sign-out accepts only a saved ChatGPT account.')
    // Stop requests that use these tokens before they go away.
    if (active && (settings.provider === 'chatgpt' || active.routing?.provider === 'chatgpt')) await cancel()
    const result = await account.signOut({ account: body.account })
    return { ...result, chatgpt: account.status() }
  }
  const chatgptWelcome = async () => { const account = chatgptAccount(); await account.acknowledgeWelcome(); return { chatgpt: account.status() } }
  const grantsChatGPT = () => grantRecord?.sharing.scope.providers.includes('chatgpt') === true
  const usesChatGPT = () => settings.provider === 'chatgpt' || active?.routing?.provider === 'chatgpt' || grantsChatGPT() || [...reviews.values()].some(review => review.scope?.providers?.includes('chatgpt'))
  const unsubscribeChatGPT = options.chatgpt?.subscribe?.(change => {
    if (closed) return
    providerCache = null; providerCheckedAt = null; catalogHost.invalidate()
    // Sharing was approved for one ChatGPT account, so a sign-in, sign-out or expiry needs a new
    // review. Runs and permissions for other assistants are left alone.
    if (usesChatGPT()) {
      invalidateReviews()
      if (grantsChatGPT()) { grantRecord = null; try { persistGrant() } catch (error) { options.diagnostic?.(redact(error.message)) } }
    }
    let chosen = true
    try { chosen = fs.existsSync(guardedOutput(root, settingsFile)) } catch {}
    // First-time setup: a new ChatGPT sign-in becomes the assistant only when none was chosen yet.
    if (change.kind === 'signed-in' && change.planUsage && !active && !chosen) configure({ provider: 'chatgpt' }).catch(error => options.diagnostic?.(redact(error.message)))
  })
  const companion = async () => {
    assertOpen()
    if (!bridgePromise) bridgePromise = (options.startBridge ?? startBridge)({ custom: options.custom, chatgpt: options.chatgpt, activityEvents: true, ...(options.bridgeOptions ?? {}), catalogOptions: { ...(options.bridgeOptions?.catalogOptions ?? {}), providerStatus: probeTiming.probe('agent', 'accounts', options.bridgeOptions?.catalogOptions?.providerStatus ?? providerStatus), readCodexCatalog: probeTiming.probe('agent', 'models', options.bridgeOptions?.catalogOptions?.readCodexCatalog ?? readCodexCatalog) } }).then(value => { bridge = value; return value })
    const value = await bridgePromise
    if (closed) { await value.close(); throw failure('The browser assistant has closed.', 410) }
    return value
  }
  const credentialBinding = (owner, scope) => {
    const chatgptIdentity = scope.providers.includes('chatgpt') ? options.chatgpt?.sharingIdentity() : null
    if (scope.providers.includes('chatgpt') && !/^[a-f0-9]{64}$/.test(chatgptIdentity ?? '')) throw failure('Sign in to ChatGPT and review sharing before sending.', 403)
    const digest = createHash('sha256').update(owner.token)
    if (chatgptIdentity) digest.update('\0chatgpt\0' + chatgptIdentity)
    return { credentialDigest: digest.digest('hex'), chatgptIdentity }
  }
  // The host key, or null. Only a grant creates it. A key that is a link, is readable by other
  // users or is not 32 random bytes is not used, and is left as it is.
  const hostKey = create => {
    if (!hostKeyFile) return null
    const read = () => {
      const stat = fs.lstatSync(hostKeyFile)
      if (!stat.isFile() || stat.mode & 0o077 || stat.size > 128 || process.getuid && stat.uid !== process.getuid()) return null
      const value = fs.readFileSync(hostKeyFile, 'utf8').trim()
      return /^[a-f0-9]{64}$/.test(value) ? Buffer.from(value, 'hex') : null
    }
    try { return read() } catch (error) { if (error.code !== 'ENOENT' || !create) return null }
    try {
      fs.mkdirSync(path.dirname(hostKeyFile), { recursive: true, mode: 0o700 })
      fs.writeFileSync(hostKeyFile, `${randomBytes(32).toString('hex')}\n`, { mode: 0o600, flag: 'wx' })
    } catch (error) { if (error.code !== 'EEXIST') { options.diagnostic?.('The assistant host key could not be created, so sharing permission will be asked again after a restart.'); return null } }
    try { return read() } catch { return null }
  }
  /**
   * The account each provider in scope is signed in to, as {provider: 64 hex characters | null}.
   * null means unreadable. Read through options.accountFingerprint and kept for a few seconds,
   * because a review, its grant and the next send follow each other closely.
   */
  const readAccounts = async (scope, chatgptIdentity, fresh = false) => {
    const entries = await Promise.all(scope.providers.map(async provider => {
      if (provider === 'chatgpt') return [provider, chatgptIdentity]
      if (!options.accountFingerprint) return [provider, null]
      let cached = accountCache.get(provider)
      if (fresh || !cached || Date.now() - cached.at >= accountCacheMs) {
        cached = { at: Date.now(), value: Promise.resolve().then(() => options.accountFingerprint(provider)).then(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? value : null, () => null) }
        accountCache.set(provider, cached)
      }
      return [provider, await cached.value]
    }))
    return Object.fromEntries(entries)
  }
  /**
   * The digest a permission is stored under when it can outlast this server: an HMAC under the
   * host key of the project folder, the recipients, models and data categories, and the account
   * of every provider in scope. A loopback companion counts without its port, which changes
   * with each start. null when any account is unreadable or there is no usable key.
   */
  const durableDigest = (scope, accounts, create) => {
    if (!accounts || scope.providers.some(provider => !/^[a-f0-9]{64}$/.test(accounts[provider] ?? ''))) return null
    let location
    try { location = fs.realpathSync(root) } catch { return null }
    const key = hostKey(create)
    if (!key) return null
    return createHmac('sha256', key).update(JSON.stringify({ v: 2, root: location, providers: scope.providers, models: scope.models, classes: scope.classes, companion: loopbackCompanion(scope.companion) ? 'loopback' : scope.companion, accounts: scope.providers.map(provider => [provider, accounts[provider]]) })).digest('hex')
  }
  const needsAdoption = (scope, binding) => !!grantRecord && grantRecord.binding === 2 && grantRecord.session !== binding.credentialDigest && sameSharingRecipients(grantRecord.sharing.scope, scope)
  // Accepts the stored permission for this server's bridge when its digest matches the current
  // recipients and accounts. Synchronous, so it cannot overtake a withdrawal: callers read the
  // accounts first, check that nothing changed during that wait, and then call this.
  const adoptSavedGrant = (scope, binding, accounts) => {
    if (!needsAdoption(scope, binding)) return
    const expected = durableDigest(scope, accounts, false)
    if (!expected || !timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(grantRecord.credentialDigest, 'hex'))) return
    // The envelope names the current companion address, which is what the bridge checks.
    grantRecord = { ...grantRecord, sharing: { version: SHARING_VERSION, approved: true, scope }, session: binding.credentialDigest }
  }
  const currentSharing = async () => {
    const generation = sharingGeneration, identity = options.getIdentity(), configuration = JSON.stringify(settings)
    const unchanged = () => { assertOpen(); if (generation !== sharingGeneration || identity !== options.getIdentity() || configuration !== JSON.stringify(settings)) throw failure('The project or assistant settings changed during sharing review. Review again.', 409) }
    const owner = await companion()
    const route = await catalogHost.resolve(settings, { requiresImage: true })
    unchanged()
    const scope = sharingScopeForRoute(route, canonicalCompanion(owner.endpoint))
    const binding = credentialBinding(owner, scope)
    // A permission this server already holds needs no account read. A review that may end in a
    // grant, or in accepting the stored permission, does.
    // A stored permission is accepted only on an account read made now, not one from seconds ago.
    const accounts = approvedScope({ scope, ...binding }) ? null : await readAccounts(scope, binding.chatgptIdentity, needsAdoption(scope, binding))
    unchanged()
    if (accounts) adoptSavedGrant(scope, binding, accounts)
    return { scope, ...binding, accounts, generation, identity, configuration }
  }
  const approvedScope = value => !!grantRecord && grantRecord.session === value.credentialDigest && sameSharingScope(grantRecord.sharing.scope, value.scope)
  const reviewResponse = (value, reviewID) => {
    const approved = approvedScope(value)
    return { version: SHARING_VERSION, approved, required: !approved, scope: value.scope, sharing: approved ? grantRecord.sharing : null, reviewID, disclosure: sharingDisclosure(value.scope), reason: approved ? 'Sharing permission covers the current recipients and model pool.' : 'Review these recipients and project data categories before sending.' }
  }
  const sharing = async () => {
    assertOpen()
    const value = await currentSharing(), reviewID = randomUUID()
    while (reviews.size >= 32) reviews.delete(reviews.keys().next().value)
    reviews.set(reviewID, { ...value, expiresAt: Date.now() + 5 * 60 * 1000 })
    return reviewResponse(value, reviewID)
  }
  const grantSharing = async body => {
    assertOpen()
    if (!object(body) || Object.keys(body).some(key => !['sharing', 'reviewID'].includes(key)) || typeof body.reviewID !== 'string' || body.reviewID.length > 128) throw failure('Review assistant sharing again before allowing it.', 403)
    const review = reviews.get(body.reviewID)
    if (!review || review.generation !== sharingGeneration || review.identity !== options.getIdentity() || review.expiresAt < Date.now()) throw failure('This sharing review expired or was withdrawn. Review again.', 403)
    const envelope = normalizeSharingEnvelope(body.sharing)
    if (!sameSharingScope(envelope.scope, review.scope)) throw failure('Allow only the exact recipients and data categories shown in this review.', 403)
    const value = await currentSharing()
    const current = () => reviews.get(body.reviewID) === review && review.generation === sharingGeneration && value.generation === sharingGeneration && review.identity === options.getIdentity() && review.expiresAt >= Date.now() && review.configuration === value.configuration && review.credentialDigest === value.credentialDigest && sameSharingScope(review.scope, value.scope)
    if (!current()) throw failure('The assistant destination or model pool changed during review. Review again.', 403)
    // The accounts as they are now, not as a few seconds ago: this is the moment of consent.
    const accounts = await readAccounts(value.scope, value.chatgptIdentity, true)
    assertOpen()
    if (!current() || review.accounts && JSON.stringify(review.accounts) !== JSON.stringify(accounts)) throw failure('The assistant destination, model pool or signed-in account changed during review. Review again.', 403)
    // With every account readable the permission is stored under a digest a later server can
    // check. Otherwise it is tied to this server's bridge, as before, and asked again after a restart.
    const durable = durableDigest(value.scope, accounts, true)
    grantRecord = { sharing: envelope, credentialDigest: durable ?? value.credentialDigest, ...(durable ? { binding: 2 } : {}), session: value.credentialDigest }
    try { persistGrant() } catch (error) { grantRecord = null; throw error }
    reviews.delete(body.reviewID)
    return reviewResponse(value, null)
  }
  const revokeSharing = async () => {
    assertOpen()
    // Invalidate pending metadata and grant continuations before cancellation awaits.
    invalidateReviews(); grantRecord = null
    const stopping = cancel()
    let persistenceError
    try { persistGrant() } catch (error) { persistenceError = error }
    const result = await stopping
    if (persistenceError) throw persistenceError
    return { version: SHARING_VERSION, approved: false, required: true, revoked: true, ...result }
  }
  const requestOnce = async (owner, method, route, body) => {
    const response = await fetch(new URL(route, owner.endpoint), { method, headers: { authorization: `Bearer ${owner.token}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(requestTimeoutMs) })
    const chunks = []; let bytes = 0
    for await (const chunk of response.body) { bytes += chunk.length; if (bytes > 9 * 1024 * 1024) throw failure('The companion response exceeded its limit.'); chunks.push(chunk) }
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if (!response.ok) throw failure(redact(value.error ?? `Agent bridge returned ${response.status}`, [owner.token]), response.status)
    return value
  }
  // Every bridge route the host calls answers a repeated request the same way: a run with the
  // same ID and body, a tool result with the same content, a cancel and an event page. So a
  // request that failed below HTTP is sent again, up to twice. An HTTP error status, a timeout
  // and a stopped or closed run are never retried.
  const request = async (owner, method, route, body, alive = () => !closed) => {
    for (let attempt = 0; ; attempt++) {
      try { return await requestOnce(owner, method, route, body) }
      catch (error) {
        const code = networkCode(error)
        if (!code) throw error
        const kind = bridgeRequestKind(route)
        const lost = Object.assign(failure(`The connection between Arya and the agent failed ${attempt + 1} time${attempt ? 's in a row' : ''} (${redact(error.message, [owner.token])}, ${code}).`, 502), { network: code, attempts: attempt + 1, requestKind: kind })
        if (attempt >= retryDelaysMs.length || !alive()) throw lost
        options.diagnostic?.(`${kind} request failed (${code}); retry ${attempt + 1} of ${retryDelaysMs.length}`)
        await sleep(retryDelaysMs[attempt])
        if (!alive()) throw lost
      }
    }
  }
  const closeOwner = owner => {
    if (!ownerClosures.has(owner)) ownerClosures.set(owner, (async () => {
      let timer
      try {
        await Promise.race([Promise.resolve().then(() => owner.close()), new Promise((_, reject) => { timer = setTimeout(() => reject(failure('Agent shutdown did not finish within its limit.')), cleanupTimeoutMs) })])
        return true
      } catch { return false }
      finally { clearTimeout(timer) }
    })())
    return ownerClosures.get(owner)
  }
  const cancelRemote = run => {
    if (run.remoteCancellation) return run.remoteCancellation
    const owner = run.owner
    if (!owner) return Promise.resolve(true)
    const acknowledge = async () => {
      const receipt = await request(owner, 'POST', `/v1/runs/${run.id}/cancel`, {})
      if (!object(receipt) || receipt.id !== run.id || receipt.cancelled !== true) throw failure('The companion did not confirm cancellation of this assistant run.', 502)
      return true
    }
    run.remoteCancellation = (async () => {
      try { return await acknowledge() }
      catch (error) {
        if (error.status === 404) {
          // A missing UUID is safe only when no submission can still admit it.
          if (!run.submission) return true
          try {
            await run.submission
            try { return await acknowledge() }
            catch (retry) { if (retry.status !== 404) run.stopUnconfirmed = true }
          } catch { /* A lost submission response may still hide an accepted run. */ }
        } else run.stopUnconfirmed = true
        if (bridge === owner) { bridge = null; bridgePromise = null }
        const stopped = await closeOwner(owner)
        if (!stopped) { run.stopUnconfirmed = true; run.admissionUnconfirmed = true }
        return stopped
      }
    })()
    return run.remoteCancellation
  }
  // A frame draws the request's own pending preview when it has one (see renderFrame in server.mjs),
  // so its step label says whether the preview or the saved project was drawn.
  const frameOf = (event, run) => {
    if (!event?.frame || typeof event.frame.src === 'string' || !options.framePreview) return null
    try { return options.framePreview(run.id, { strict: run.review === true }) ? 'preview' : run.review ? 'project' : null } catch { return null }
  }
  const image = async (frame, run) => {
    assertRun(run)
    const result = frame.src ? { path: confinedFile(root, frame.src) } : await options.renderFrame(frame, () => assertRun(run), job => registerJob(run, job), { runId: run.id, review: run.review === true })
    assertRun(run)
    const file = confinedFile(root, result.path)
    const type = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }[path.extname(file).toLowerCase()]
    if (!type || fs.statSync(file).size > 4 * 1024 * 1024) throw failure('An Arya frame must be a PNG, JPEG or WebP image smaller than 4 MiB.')
    const data = fs.readFileSync(file)
    if (data.length > 4 * 1024 * 1024) throw failure('The frame changed or exceeded 4 MiB.')
    assertRun(run)
    return { image: { mediaType: type, data: data.toString('base64') } }
  }
  const tool = async (event, run) => {
    assertRun(run)
    const call = event.frame ? validateCall('reel_frame', event.frame) : validateCall('reel_api', event)
    if (call.frame) return image(call.frame, run)
    const url = new URL(call.path, 'http://127.0.0.1')
    if (call.method === 'POST' && ['/api/jobs/cancel', '/api/analysis/jobs/cancel', '/api/video/jobs/cancel'].includes(url.pathname) && !run.jobs.has(`${url.pathname}:${call.body?.id}`)) throw failure('Agents can cancel only processing jobs created by their own run.')
    if (url.pathname === '/api/figma/import-mcp') {
      const { assets, ...body } = call.body ?? {}
      checkFiles(root, body)
      for (const source of Object.values(assets ?? {})) {
        // The import reads String(value), so only a string can be checked exactly as it will be used.
        if (typeof source !== 'string') throw failure('Figma asset values must be URLs, data: URLs or project file paths.')
        if (/^https?:/i.test(source)) { if (!figmaAssetURL(source)) throw failure('Agents can download Figma assets only from Figma or the Figma desktop app.') }
        else if (!/^data:/i.test(source)) confinedFile(root, source)
      }
    } else if (url.pathname === '/api/assistant/propose') checkProposal(root, call.body ?? {})
    else checkFiles(root, call.body ?? {})
    for (const [key, value] of url.searchParams) checkFiles(root, value, key)
    // Rendering first and failing at commit would waste minutes of processing on a preview.
    if (run.review && call.method === 'POST' && PREVIEW_STEP_ROUTES.includes(url.pathname)) throw failure(`Preview changes is on, so ${url.pathname} runs only when the user applies. Send it as a step: POST /api/assistant/propose {steps:[{path:"${url.pathname}",body:{...}}],summary}.`, 409)
    if (url.pathname === '/api/transcript') { if (!url.searchParams.has('offset')) url.searchParams.set('offset', '0'); if (!url.searchParams.has('limit')) url.searchParams.set('limit', '500'); call.path = url.pathname + url.search }
    if (run.review && call.method === 'POST' && url.pathname === '/api/transcript') throw failure('Preview changes is on, and saved transcript corrections have no preview or undo. Describe the corrections in your reply, or ask the user to turn off Preview changes.', 409)
    if (url.pathname === '/api/ops') call.body = { ...call.body, who: 'agent', returnProject: false }
    // The server reports each commit this call makes, so an edit by the user or a background job
    // in the same moment is not listed as the run's own.
    let committed = false
    const result = await options.dispatch(call, () => assertRun(run), identity => { run.identity = identity; committed = true }, job => registerJob(run, job), { runId: run.id, review: run.review === true })
    if (committed && run.commits.length < 128) {
      const named = typeof call.body?.summary === 'string' ? redact(call.body.summary, [run.owner?.token]).replace(/\s+/g, ' ').trim().slice(0, 160) : ''
      run.commits.push({ version: projectVersion(), summary: named || stepLabel({ ...call, path: url.pathname }).done })
      if (active === run && !closed) publish({ committed: [...run.commits] })
    }
    assertRun(run)
    recordToolOutcome(run.outcomes, { ...call, path: url.pathname }, result)
    // Edits that answer with the whole committed project can exceed the result budget after the
    // edit has landed; agents read the project with GET instead. Other routes keep their
    // project field, such as an interchange import preview the agent must inspect.
    // GET /api/project carries the editor's whole chat, activity and run state. An agent gets the
    // project with the newest messages cut short, and pages the rest from /api/assistant/history.
    const reply = call.method === 'GET' && url.pathname === '/api/project' ? agentProjectView(result)
      : call.method === 'POST' && ['/api/ops', '/api/undo', '/api/redo', '/api/new', '/api/luts/apply'].includes(url.pathname) && result && typeof result === 'object' && !Array.isArray(result) ? Object.fromEntries(Object.entries(result).filter(([key]) => key !== 'project')) : result
    return bounded({ result: reply ?? {} }, 512 * 1024, 'The tool result exceeded 512 KiB. Use outline or bounded transcript pages.')
  }
  const executedRouting = run => run.executedModel ? { ...run.routing, executedModel: run.executedModel, executedModelSource: 'cli' } : run.routing
  const drive = async (owner, run) => {
    let cursor = 0, text = ''
    const live = () => !closed && !run.cancelled
    try {
      while (!run.cancelled && !run.terminal && !closed) {
        assertRun(run)
        watchLoopDelay()
        const page = await request(owner, 'GET', `/v1/runs/${run.id}/events?after=${cursor}`, undefined, live)
        for (const event of page.events) {
          if (!Number.isSafeInteger(event.seq) || event.seq <= cursor) throw failure('The companion returned an invalid event cursor.')
          cursor = event.seq
          assertRun(run)
          if (event.type === 'tool') {
            // The phase names the step, and the wait after it names the step it follows, so a
            // long silence says what the editor last did instead of a generic line.
            run.stepped = true
            const label = stepLabel(event, { frameOf: frameOf(event, run) })
            publish({ state: 'working', phase: label.doing })
            let reply
            try { reply = await tool(event, run) }
            catch (error) { reply = { error: redact(error.message, [owner.token]).slice(0, 2000) } }
            assertRun(run)
            await request(owner, 'POST', `/v1/runs/${run.id}/tools/${event.callID}`, reply, live)
            publish({ state: 'thinking', phase: waitingAfter(label, Boolean(reply.error)) })
          } else if (event.type === 'route') {
            run.routing = event.routing
            // The route arrives once the run is admitted. The agent has not answered yet, and the phase says so.
            publish({ routing: run.executedModel ? { ...event.routing, executedModel: run.executedModel, executedModelSource: 'cli' } : event.routing, ...(run.stepped ? {} : { phase: `${run.contextStage}. Requested ${event.routing.modelName ?? event.routing.model ?? names[event.routing.provider]}` }) })
          } else if (event.type === 'text') {
            text += String(event.text ?? '')
            if (Buffer.byteLength(text) > 512 * 1024) throw failure('The assistant reply exceeded 512 KiB.')
            publish({ state: 'thinking', text, phase: 'Generating a response' })
          } else if (event.type === 'model') {
            // The model the CLI says it is running, which can differ from the one requested when
            // the provider default was chosen. The first one is the run's own; a CLI may name a
            // small helper model later.
            if (!run.executedModel && typeof event.model === 'string' && /^[\x21-\x7e][\x20-\x7e]{0,199}$/.test(event.model)) {
              run.executedModel = redact(event.model, [owner.token])
              if (run.routing) publish({ routing: executedRouting(run) })
            }
          } else if (event.type === 'done' || event.type === 'error') {
            const unfinished = event.type === 'done' && [...run.jobs.values()].some(job => options.jobState?.(job) === 'queued' || options.jobState?.(job) === 'running')
            run.terminal = true
            const final = unfinished ? 'The agent stopped before its processing jobs finished. Review the jobs and retry the unfinished work.' : event.type === 'done' ? String(event.text || text || 'The agent finished.') : String(event.message || 'The agent could not complete the request.')
            for (const job of run.jobs.values()) recordCompletedJobOutcome(run.outcomes, options.jobOutcome?.(job))
            const failedJobs = [...run.jobs.values()].filter(job => ['failed', 'cancelled'].includes(options.jobState?.(job)))
            const currentVersion = options.getOutline().version
            const outcome = unresolvedToolOutcome(run.outcomes) ?? (failedJobs.length ? unfinishedJobsOutcome(failedJobs.map(job => ({ ...options.jobFailure?.(job), state: options.jobState?.(job) }))) : run.review ? 'Preview mode was on. Proposed edits are applied only when you choose Apply.' : currentVersion !== run.initialVersion ? editedOutcome(currentVersion - run.initialVersion, run.commits.length) : 'No project edits were applied during this request.')
            // A failed reply also says what the run saved, because only the text is kept in the saved conversation.
            const failed = event.type === 'error'
            const said = redact(final, [owner.token]).slice(0, 512 * 1024)
            publish({ state: event.type === 'done' && !unfinished ? 'done' : 'error', text: failed ? `${said}\n\n${savedSummary(run.commits, currentVersion !== run.initialVersion)}` : said, outcome, committed: [...run.commits], retryable: false, errorCode: event.type === 'error' && /^chatgpt_[a-z_]{1,48}$/.test(event.code ?? '') ? event.code : null })
            options.onReply?.(state.text, event.type === 'error' || unfinished)
            if (event.type === 'error' || unfinished) await cancelJobs(run)
            break
          } else if (event.type === 'progress') {
            // An adapter may report what its agent is doing between tool calls, such as thinking.
            const label = progressLabel(redact(String(event.label ?? ''), [owner.token]))
            if (label) publish({ phase: label })
          }
        }
        if (!run.terminal) await sleep(75)
      }
    } catch (error) {
      if (!run.cancelled && !closed) {
        run.terminal = true
        // The reason first, then what the run saved. Only this text is kept in the saved conversation.
        let changed = true
        try { changed = projectVersion() !== run.initialVersion } catch { /* Unknown is reported as changed. */ }
        const saved = savedSummary(run.commits, changed)
        const count = run.commits.length
        if (error.network) options.diagnostic?.(`run failed: ${error.requestKind} request, cause ${error.network}, ${error.attempts} attempts, ${loopDelayReport()}`)
        publish({ state: 'error', text: `${redact(error.message, [owner.token]).slice(0, 2000)}\n\n${saved}`, outcome: count ? `${count} edit${count === 1 ? ' was' : 's were'} saved before the request failed. ${count === 1 ? 'It is' : 'They are'} still in the project.` : saved, committed: [...run.commits],
          // Only a lost connection is known to be worth sending again. A refusal, a limit or a changed project is not.
          retryable: Boolean(error.network) })
        options.onReply?.(state.text, true)
      }
      await cancelJobs(run)
      await cancelRemote(run)
    } finally { if (active === run && !run.cancelled && !run.admissionUnconfirmed) active = null }
  }
  const send = async body => {
    assertOpen()
    if (active) throw failure('The assistant is still working. Cancel or wait before sending another prompt.', 409)
    if (!object(body) || typeof body.text !== 'string' || !body.text.trim() || body.text.length > 128000) throw failure('Send a nonempty prompt shorter than 128000 characters.')
    const inputKind = body.inputKind === undefined ? 'prompt' : body.inputKind
    if (!['prompt', 'script', 'screenplay'].includes(inputKind)) throw failure('Choose Prompt, Script or Screenplay.')
    bounded(body, 256 * 1024, 'The assistant request exceeded 256 KiB.')
    const selection = body.ids ?? []
    if (!Array.isArray(selection) || selection.length > 256 || selection.some(id => !identifier(id) && !(typeof id === 'string' && id.startsWith('tr:') && identifier(id.slice(3))))) throw failure('Invalid selected clip or transition IDs.')
    if (body.comp != null && !identifier(body.comp)) throw failure('Invalid composition ID.')
    if (body.playhead !== undefined && (!Number.isFinite(body.playhead) || body.playhead < 0 || body.playhead >= 1000000)) throw failure('Invalid playhead time.')
    const refs = body.refs ?? []
    if (!Array.isArray(refs) || refs.length > 64) throw failure('Use at most 64 attached references.')
    bounded(refs, 64 * 1024, 'Attached references exceeded 64 KiB.')
    // Reserve before status or model discovery can await, so Stop also owns setup.
    if (active) throw failure('The assistant is still working.', 409)
    const run = { sharingGeneration, id: randomUUID(), identity: options.getIdentity(), cancelled: false, terminal: false, jobs: new Map(), outcomes: createToolOutcomes(), commits: [], review: body.review === true }
    active = run
    publish({ state: 'thinking', text: '', runId: run.id, phase: 'Connecting to your agent', startedAt: Date.now(), finishedAt: null, outcome: '', stopUnconfirmed: false, routing: null, errorCode: null, committed: [], retryable: false })
    let owner
    try {
      const current = await status({ wait: true })
      assertRun(run)
      if (!current.configured) throw failure(current.reason, 409)
      owner = await companion()
      run.owner = owner
      assertRun(run)
      const route = await catalogHost.resolve(settings, { text: body.text, selectionCount: selection.length, inputKind, requiresImage: true })
      assertRun(run)
      const scope = sharingScopeForRoute(route, owner.endpoint), claimed = normalizeSharingEnvelope(body.sharing)
      const binding = credentialBinding(owner, scope)
      // The first send after a restart can arrive before any review. The stored permission is
      // checked against the signed-in accounts here, once per server.
      if (needsAdoption(scope, binding)) {
        const accounts = await readAccounts(scope, binding.chatgptIdentity, true)
        assertRun(run)
        adoptSavedGrant(scope, binding, accounts)
      }
      // A page left open across a restart holds an envelope with the old companion port. The
      // host's own record decides, and the bridge gets the envelope for its current address.
      if (!sameSharingRecipients(claimed.scope, scope) || !approvedScope({ scope, ...binding })) throw failure('Sharing permission is required for the current recipients. Review assistant sharing before sending.', 403)
      const envelope = { version: SHARING_VERSION, approved: true, scope }
      run.chatgptIdentity = binding.chatgptIdentity
      // Earlier messages only: read before this request joins the conversation. The sharing
      // review names conversation history as a category, and a run without it gets none.
      let history = []
      try { if (envelope.scope.classes?.includes('conversation_history')) history = runHistory(options.getHistory?.() ?? []) } catch { history = [] }
      options.onPrompt?.(body.text, refs)
      assertRun(run)
      const outline = bounded(options.getOutline({ selection, comp: body.comp ?? null, playhead: body.playhead ?? 0 }), 512 * 1024, 'The project outline exceeded 512 KiB.')
      assertRun(run)
      run.initialVersion = outline.version
      const context = { inputKind, projectRoot: root, projectID: String(run.identity), projectEpoch: run.identity, version: outline.version, selection, selectedTransitions: selection.filter(id => id.startsWith('tr:')).map(id => ({ id, clip: id.slice(3) })), ...(body.comp ? { comp: body.comp } : {}), playhead: body.playhead ?? 0, refs, ...(run.review ? { review: true } : {}), ...(history.length ? { history, historyEarlier: history.reduce((sum, entry) => sum + (entry.omitted ?? 0), 0), historyNote: HISTORY_NOTE } : {}) }
      const requestBody = { id: run.id, sharing: envelope, provider: settings.provider, ...(run.chatgptIdentity ? { chatgptIdentity: run.chatgptIdentity } : {}), ...(settings.mode === 'auto' || settings.effort || settings.catalogBound ? { routing: settings.mode === 'auto' ? { ...settings, enabledModels: envelope.scope.models } : settings } : {}), text: body.text, context, outline, ...(settings.model ? { model: settings.model } : {}), ...(settings.agent ? { agent: settings.agent } : {}) }
      run.submission = request(owner, 'POST', '/v1/runs', requestBody, () => !closed && !run.cancelled)
      await run.submission
      assertRun(run)
      run.contextStage = selection.length ? 'Shared selection and playhead' : 'Shared timeline and playhead'
      publish({ state: 'thinking', phase: run.contextStage })
      run.work = drive(owner, run)
      return { queued: run.id, runId: run.id, state: 'thinking', provider: settings.provider }
    } catch (error) {
      if (run.submission) await cancelRemote(run)
      await cancelJobs(run)
      if (!run.cancelled && !closed) { publish({ state: 'error', text: run.admissionUnconfirmed ? 'Agent shutdown could not be confirmed. Restart the assistant before sending another request.' : redact(error.message, [owner?.token]).slice(0, 2000), stopUnconfirmed: !!run.stopUnconfirmed }); options.onReply?.(state.text, true) }
      if (active === run && !run.cancellation && !run.admissionUnconfirmed) active = null
      run.cancelled = true
      throw error
    }
  }
  const cancel = async () => {
    assertOpen()
    const run = active
    if (!run) return { cancelled: false, state: state.state }
    if (run.cancellation) return run.cancellation
    run.cancelled = true
    publish({ state: 'cancelling', phase: 'Stopping the agent and its processing' })
    run.cancellation = (async () => {
      await cancelJobs(run)
      await cancelRemote(run)
      if (active === run) {
        if (!run.admissionUnconfirmed) active = null
        if (!closed) publish({ state: run.stopUnconfirmed ? 'error' : 'cancelled', text: run.admissionUnconfirmed ? 'Agent shutdown could not be confirmed. Restart the assistant before sending another request.' : run.stopUnconfirmed ? 'Some processing could not confirm cancellation. Review the jobs before continuing.' : state.text ? `${state.text}\n\nStopped before the reply finished.` : 'The assistant request was stopped.', phase: '', stopUnconfirmed: !!run.stopUnconfirmed })
      }
      return { cancelled: !run.stopUnconfirmed, runId: run.id, state: run.stopUnconfirmed ? 'error' : 'cancelled', stopUnconfirmed: !!run.stopUnconfirmed }
    })()
    return run.cancellation
  }
  // The finished request's outcome still describes its preview after the user applies,
  // discards or undoes it, so the chat would claim nothing was applied. Update it then.
  // `from` limits the update to a request that currently shows that outcome.
  const settlePreview = (kind, from) => {
    if (closed || active || state.state !== 'done' || !Object.values(PREVIEW_OUTCOMES).includes(state.outcome) || !PREVIEW_OUTCOMES[kind]) return
    if (from && state.outcome !== PREVIEW_OUTCOMES[from]) return
    publish({ outcome: PREVIEW_OUTCOMES[kind] })
  }
  const close = async () => {
    if (closed) return
    closed = true
    loopDelay?.disable()
    unsubscribeChatGPT?.()
    invalidateReviews()
    catalogHost.close()
    if (active) { active.cancelled = true; await cancelJobs(active) }
    const owner = bridge ?? await bridgePromise?.catch(() => null)
    if (owner) await closeOwner(owner)
    active = null
  }
  return { status, configure, login, chatgptSignIn, chatgptCancel, chatgptSignOut, chatgptWelcome, sharing, grantSharing, revokeSharing, send, cancel, settlePreview, close, snapshot: () => ({ sharingConsentVersion: SHARING_VERSION, ...publicStatus, ...state, ...settings, providerName: settings.mode === 'auto' ? 'Auto' : names[settings.provider], bridgeConnected: !!bridge, sharing: { approved: !!grantRecord }, usage: null }) }
}
