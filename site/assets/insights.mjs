// Vercel Web Analytics for the marketing pages only. The hosted editor at /editor/ never loads it.
// Vercel serves the collector from this origin at /_vercel/insights/script.js, so the content
// security policy stays 'self'. It sets no cookies and stores nothing in the browser.
// This module only queues events. It never blocks or changes a click.
const queue = typeof window === 'undefined' ? null : window;
if (queue && typeof queue.va !== 'function') {
  queue.va = function va() { (queue.vaq = queue.vaq || []).push(arguments); };
}

// Funnel clicks, decided from the link's address at click time. site.mjs can rewrite or withdraw
// the Mac download link after it re-checks config.json, so markup labels could go stale.
export function funnelEvent(href, pagePath = '/') {
  let url;
  try { url = new URL(href, 'https://editwitharya.app/'); } catch { return null; }
  const page = String(pagePath || '/').slice(0, 100);
  if (url.hostname === 'apps.apple.com') {
    const placement = url.searchParams.get('ct');
    return { name: 'App Store click', data: { page, placement: /^[a-z0-9-]{1,40}$/.test(placement || '') ? placement : 'unlabeled' } };
  }
  if (url.protocol === 'https:' && url.hostname === 'github.com' && /\/releases\/download\/[^/]+\/[^/]+\.dmg$/i.test(url.pathname)) {
    return { name: 'Mac DMG download', data: { page } };
  }
  if (url.hostname === 'editwitharya.app' && /^\/editor(?:\/|$)/.test(url.pathname)) {
    return { name: 'Web editor open', data: { page } };
  }
  return null;
}

function send(event) {
  try { queue?.va?.('event', event); } catch { /* analytics must never break the page */ }
}

if (queue && typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
  document.addEventListener('click', event => {
    const anchor = event.target?.closest?.('a[href]');
    if (!anchor) return;
    const found = funnelEvent(anchor.getAttribute('href'), location.pathname);
    if (found) send(found);
  }, { capture: true, passive: true });
  // Homebrew has no copy button. The copy event fires when a visitor copies the brew command.
  document.addEventListener('copy', event => {
    const code = event.target?.closest?.('code');
    const selected = String(document.getSelection?.() || '');
    if ((code && /^brew install /.test(code.textContent || '')) || /\bbrew install --cask\b/.test(selected)) {
      send({ name: 'Homebrew copy', data: { page: location.pathname.slice(0, 100) } });
    }
  }, { passive: true });
}
