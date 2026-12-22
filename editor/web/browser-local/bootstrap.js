import * as core from '/core/project.js'
import { validateExportSpec } from '/core/processing-export.js'
import { androidApp } from '../ui/support-link.js'
import { applePlatform } from '../ui/assistant-activity.js'
import { BrowserStorage } from './storage.js'
import { BrowserBackend } from './backend.js'
import * as media from './media.js'

const android = androidApp()
if (android) document.documentElement.dataset.app = 'android'

const element = document.getElementById('app')
try {
  const storage = await new BrowserStorage().open()
  const backend = await new BrowserBackend({ storage, media, core, validateExportSpec, android }).initialize()
  if (!backend.codecCaps.gpu) throw new Error('Arya needs WebGL 2 for GPU preview. Enable hardware acceleration or use another current browser.')
  // Consume the one-shot link so refresh always reopens the user's edits.
  const url = new URL(location.href)
  if (url.searchParams.get('demo') === 'afterglow') {
    url.searchParams.delete('demo')
    history.replaceState(history.state, '', url)
    try {
      element.textContent = 'Opening Afterglow…'
      const { openSample } = await import('./backup.js')
      await openSample(backend, new AbortController().signal)
    } catch (error) {
      backend.startupError = 'Afterglow could not open. ' + error.message
    } finally { element.replaceChildren() }
  }
  window.__aryaBrowserHost = backend
  window.addEventListener('beforeunload', event => {
    if (backend.importController || [...backend.jobs.values()].some(job => ['running', 'queued', 'cancelling', 'committing'].includes(job.state))) { event.preventDefault(); event.returnValue = '' }
  })
  await import('../main.js')
} catch (error) {
  const platform = applePlatform()
  element.replaceChildren()
  const section = document.createElement('section'); section.className = 'browser-start-error'
  const heading = document.createElement('h1'); heading.textContent = 'Arya could not open this browser workspace'
  const message = document.createElement('p'); message.textContent = error.message
  const guidance = document.createElement('p')
  guidance.textContent = android
    ? 'Keep website data and original media. Update Chrome or reopen the app. Private windows and storage restrictions can prevent project storage.'
    : platform === 'ios'
      ? 'Keep website data and original media. The browser editor needs Chrome or Edge on desktop, or edit natively with the Arya app for iPhone and iPad. Private windows and storage restrictions can prevent project storage.'
      : 'Keep website data and original media. Try reopening in a current Chrome or Edge browser. Private windows and storage restrictions can prevent project storage.'
  const actions = document.createElement('div'); actions.className = 'row gap wrap'
  const retry = document.createElement('button'); retry.textContent = 'Retry opening'; retry.onclick = () => location.reload()
  actions.append(retry)
  if (!android) {
    const link = document.createElement('a')
    link.className = 'button primary'
    link.href = platform === 'ios' ? '/ios/' : '/download/'
    link.textContent = platform === 'ios' ? 'Get Arya for iPhone & iPad' : platform === 'mac' ? 'Download Arya for Mac' : 'Get Arya for Mac, iPhone & iPad'
    actions.append(link)
  }
  section.append(heading, message, guidance, actions); element.append(section)
}
