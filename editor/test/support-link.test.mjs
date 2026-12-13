import assert from 'node:assert/strict'
import test from 'node:test'
import { androidApp, resolveSupportLink, validSupportURL } from '../web/ui/support-link.js'
import { readFile } from 'node:fs/promises'
import supportRoutes, { SUPPORT_URL } from '../routes/support.mjs'

const meta = content => ({ querySelector: selector => selector === 'meta[name="arya-support-url"]' && content !== undefined ? { content } : null })

test('native hosts never resolve a website link or ask the host', async () => {
  let asked = 0
  const request = async () => { asked++; return { url: SUPPORT_URL } }
  for (const kind of ['native', undefined, 'other']) {
    assert.equal(await resolveSupportLink({ kind, document: meta('https://editwitharya.app/support/?channel=web-beta'), request }), null)
  }
  assert.equal(asked, 0)
})

test('the local editor uses its server route and the route passes validation', async () => {
  const route = supportRoutes().routes['GET /api/support-link']
  const paths = []
  const url = await resolveSupportLink({ kind: 'http', request: async path => { paths.push(path); return route() } })
  assert.deepEqual(paths, ['/api/support-link'])
  assert.equal(url, 'https://editwitharya.app/support/?channel=local-editor')
})

test('the local editor shows no link when the server lacks the route', async () => {
  assert.equal(await resolveSupportLink({ kind: 'http', request: async () => { throw Error('Not found') } }), null)
  assert.equal(await resolveSupportLink({ kind: 'http', request: async () => ({}) }), null)
  assert.equal(await resolveSupportLink({ kind: 'http' }), null)
})

test('the hosted beta reads only its publish-time meta tag', async () => {
  let asked = 0
  const request = async () => { asked++; return { url: SUPPORT_URL } }
  assert.equal(await resolveSupportLink({ kind: 'browser-local', document: meta('https://editwitharya.app/support/?channel=web-beta'), request }), 'https://editwitharya.app/support/?channel=web-beta')
  assert.equal(await resolveSupportLink({ kind: 'browser-local', document: meta(undefined), request }), null)
  assert.equal(await resolveSupportLink({ kind: 'browser-local', document: undefined, request }), null)
  assert.equal(asked, 0)
})

test('only an https support page for the host channel is accepted', () => {
  const ok = 'https://editwitharya.app/support/?channel=web-beta'
  assert.equal(validSupportURL(ok, 'browser-local'), ok)
  for (const bad of [
    'http://editwitharya.app/support/?channel=web-beta',
    'https://editwitharya.app/support/?channel=local-editor',
    'https://editwitharya.app/support/?channel=web-beta&amount=5',
    'https://editwitharya.app/support/',
    'https://editwitharya.app/support?channel=web-beta',
    'https://editwitharya.app/download/?channel=web-beta',
    'https://buy.stripe.com/support/?channel=web-beta#x',
    'https://user:pass@editwitharya.app/support/?channel=web-beta',
    'https://editwitharya.app:8443/support/?channel=web-beta',
    'javascript:alert(1)', '', null, 42,
  ]) assert.equal(validSupportURL(bad, 'browser-local'), null, String(bad))
  assert.equal(validSupportURL(ok, 'native'), null)
})

const memory = () => { const values = new Map(); return { values, getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)) } }

test('the Android Play app is flagged by its launch URL or TWA referrer and keeps the flag for the tab', () => {
  const storage = memory()
  assert.equal(androidApp({ location: { search: '' }, document: { referrer: '' }, storage }), false)
  assert.equal(androidApp({ location: { search: '?app=ios' }, document: { referrer: '' }, storage }), false)
  assert.equal(androidApp({ location: { search: '?app=android' }, document: { referrer: '' }, storage }), true)
  assert.equal(androidApp({ location: { search: '' }, document: { referrer: '' }, storage }), true, 'a reload without the query stays flagged')
  assert.equal(androidApp({ location: { search: '' }, document: { referrer: '' }, storage: memory() }), false, 'another tab is not flagged')
  const refStorage = memory()
  assert.equal(androidApp({ location: { search: '', hostname: 'editwitharya.app' }, document: { referrer: 'android-app://com.google.android.gm/' }, storage: refStorage }), false, 'unrelated Android app referrers are ignored')
  assert.equal(androidApp({ location: { search: '', hostname: 'editwitharya.app' }, document: { referrer: 'android-app://app.editwitharya/' }, storage: refStorage }), true, 'own TWA referrer flags Android mode')
  assert.equal(androidApp({ location: { search: '', hostname: 'editwitharya.app' }, document: { referrer: '' }, storage: refStorage }), true, 'referrer flag persists in sessionStorage')
  assert.equal(androidApp({ location: { search: '' }, document: { referrer: 'android-app://app.editwitharya/', querySelector: s => s === 'meta[name="arya-support-url"]' ? { content: 'https://editwitharya.app/support/?channel=web-beta' } : null }, storage: memory() }), true, 'falls back to support-url meta host when hostname is absent')
  const broken = { getItem() { throw Error('blocked') }, setItem() { throw Error('blocked') } }
  assert.equal(androidApp({ location: { search: '?app=android' }, document: { referrer: '' }, storage: broken }), true)
  assert.equal(androidApp({ location: { search: '' }, document: { referrer: '' }, storage: broken }), false)
  assert.equal(androidApp({ location: undefined, document: undefined, storage: null }), false)
})

test('the Android Play app never resolves a website payment link', async () => {
  let asked = 0
  const request = async () => { asked++; return { url: SUPPORT_URL } }
  assert.equal(await resolveSupportLink({ kind: 'browser-local', document: meta('https://editwitharya.app/support/?channel=web-beta'), request, android: true }), null)
  assert.equal(await resolveSupportLink({ kind: 'http', request, android: true }), null)
  assert.equal(asked, 0)
})

test('the Android Play app hides store, download, tip and Mac-app assistant surfaces from the first paint', async () => {
  const main = await readFile(new URL('../web/main.js', import.meta.url), 'utf8')
  assert.match(main, /^import \{ androidApp \} from '\.\/ui\/support-link\.js'$/m)
  assert.match(main, /document\.documentElement\.dataset\.app = 'android'/)
  assert.match(main, /resolveSupportLink\(\{[^}]*android \}\)/)
  const css = await readFile(new URL('../web/styles.css', import.meta.url), 'utf8')
  for (const selector of ['#ask-arya', '.topbar-sep.before-assistant', '#editor-assistant', 'a[href*="/download/"]', 'a[href*="/install/"]', 'a[href*="apps.apple.com"]']) {
    assert.ok(css.includes(`:root[data-app="android"] ${selector}`), selector)
  }
  const settings = await readFile(new URL('../web/ui/settings.js', import.meta.url), 'utf8')
  assert.ok(settings.includes("href=${android ? '/help/?app=android#feedback' : 'https://editwitharya.app/help/#feedback'}"), 'Android Settings propagates ?app=android to Send feedback')
  assert.ok(settings.includes("useState(android ? 'workspace' : 'assistant')"), 'Android Settings opens on Workspace instead of the Mac-only Assistant stub')
  const app = await readFile(new URL('../web/ui/app.js', import.meta.url), 'utf8')
  assert.ok(app.includes('${android ? null : html`<span class="topbar-sep before-assistant"'), 'TopBar omits the Mac-app Assistant button in Android mode')
  assert.ok(app.includes('${s.chatOpen && !android ? html`'), 'App never renders the hosted Mac-app assistant panel in Android mode')
})
