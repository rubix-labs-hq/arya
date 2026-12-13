// Website support link for the two browser editors only. This file is also bundled into the
// native apps, so it holds no domain and returns nothing there: the iOS app offers App Store
// tips and the Mac app has its own menu item. The hosted beta reads the link from a meta tag
// added when the site is published; the local editor asks its own server.

// Channel each host may show. The channel only tells the website which editor sent the visit.
const CHANNEL_FOR_HOST = { 'browser-local': 'web-beta', http: 'local-editor' }

/** The URL when it is an https `/support/` page for this host's channel, otherwise null. */
export function validSupportURL(value, kind) {
  const channel = CHANNEL_FOR_HOST[kind]
  if (!channel || typeof value !== 'string') return null
  let url
  try { url = new URL(value) } catch { return null }
  if (url.protocol !== 'https:' || url.username || url.password || url.port || url.hash || url.pathname !== '/support/') return null
  if ([...url.searchParams.keys()].join() !== 'channel' || url.searchParams.get('channel') !== channel) return null
  return url.href
}

// The Android Play app opens the hosted editor at /editor/?app=android. Google Play does not allow a
// website payment link there, so that app shows no tip link and no store or download links. The flag
// is kept for the tab, so it survives a reload that drops the query.
const ANDROID_APP_KEY = 'arya-app'

/** The reverse-DNS Android package name for this page's host, derived without hardcoding a domain. */
function androidAppPackage(loc, doc) {
  let host = typeof loc?.hostname === 'string' ? loc.hostname : ''
  if (!host) {
    try { host = new URL(doc?.querySelector?.('meta[name="arya-support-url"]')?.content ?? '').hostname } catch {}
  }
  const parts = host.toLowerCase().replace(/^www\./, '').split('.').filter(Boolean)
  return parts.length >= 2 ? parts.reverse().join('.') : ''
}

/** True when the Android Play app opened this tab. Never throws. */
export function androidApp({ location: loc = globalThis.location, document: doc = globalThis.document, storage } = {}) {
  let store = storage
  try { store ??= globalThis.sessionStorage } catch { store = null }
  let flagged = false
  try { flagged = new URLSearchParams(loc?.search ?? '').get('app') === 'android' } catch {}
  if (!flagged) {
    try {
      const ref = String(doc?.referrer ?? '')
      const pkg = androidAppPackage(loc, doc)
      if (pkg && (ref === `android-app://${pkg}` || ref.startsWith(`android-app://${pkg}/`))) flagged = true
    } catch {}
  }
  try {
    if (flagged) store?.setItem(ANDROID_APP_KEY, 'android')
    else flagged = store?.getItem(ANDROID_APP_KEY) === 'android'
  } catch {}
  return flagged
}

/** Resolves the link for `kind`, or null. Never throws, and never asks a native host. */
export async function resolveSupportLink({ kind, document: doc = globalThis.document, request, android = false }) {
  if (android) return null
  if (kind === 'browser-local') return validSupportURL(doc?.querySelector?.('meta[name="arya-support-url"]')?.content, kind)
  if (kind !== 'http' || typeof request !== 'function') return null
  try { return validSupportURL((await request('/api/support-link'))?.url, kind) } catch { return null }
}
