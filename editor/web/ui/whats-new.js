import { h } from 'preact'
import { useEffect, useRef, useState } from 'preact/hooks'
import htm from 'htm'
import { set } from './store.js'
import { host } from '../host.js'
import {
  EDITOR_VERSION,
  WHATS_NEW,
  WHATS_NEW_STORAGE_KEY,
  compareVersions,
  isNewerVersion,
  evaluateWhatsNewUpgrade,
  markWhatsNewSeen,
} from '/core/whats-new.js'

export {
  EDITOR_VERSION,
  WHATS_NEW,
  WHATS_NEW_STORAGE_KEY,
  compareVersions,
  isNewerVersion,
  evaluateWhatsNewUpgrade,
  markWhatsNewSeen,
}

const html = htm.bind(h)

/** Checks same-origin /config.json in hosted browser mode for a newer deployed editorVersion. */
export function useHostedUpdateCheck({ intervalMs = 30 * 60 * 1000 } = {}) {
  const [update, setUpdate] = useState(null)
  const lastCheck = useRef(0)

  useEffect(() => {
    if (host.kind !== 'browser-local' || typeof fetch !== 'function') return
    let cancelled = false
    const check = async () => {
      const now = Date.now()
      if (now - lastCheck.current < 60_000) return
      lastCheck.current = now
      try {
        const res = await fetch('/config.json', { cache: 'no-store' })
        if (!res.ok) return
        const config = await res.json()
        const remote = typeof config?.editorVersion === 'string' ? config.editorVersion : config?.release?.version
        if (!cancelled && isNewerVersion(remote, EDITOR_VERSION)) {
          setUpdate({ version: remote, headline: config?.editorWhatsNew?.headline ?? (remote === config?.release?.version ? config.release.whatsNew?.headline : '') })
        }
      } catch {}
    }
    const timer = setTimeout(check, 5000)
    const poll = setInterval(check, intervalMs)
    const onVisible = () => {
      if (globalThis.document?.visibilityState === 'visible' && Date.now() - lastCheck.current >= intervalMs) check()
    }
    globalThis.document?.addEventListener?.('visibilitychange', onVisible)
    return () => {
      cancelled = true
      clearTimeout(timer)
      clearInterval(poll)
      globalThis.document?.removeEventListener?.('visibilitychange', onVisible)
    }
  }, [intervalMs])

  return update
}

export function WhatsNewDialog() {
  const dialog = useRef(null), closeBtn = useRef(null)
  const close = () => {
    markWhatsNewSeen()
    set({ whatsNewOpen: false })
  }
  useEffect(() => {
    markWhatsNewSeen()
    const opener = globalThis.document?.activeElement
    closeBtn.current?.focus?.()
    const onKey = event => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close() }
    }
    globalThis.document?.addEventListener?.('keydown', onKey)
    return () => {
      globalThis.document?.removeEventListener?.('keydown', onKey)
      if (opener?.getClientRects?.().length) opener.focus()
    }
  }, [])
  return html`
    <div class="modal-back" onClick=${event => { if (event.target === event.currentTarget) close() }}>
      <section class="modal" role="dialog" aria-modal="true" aria-labelledby="whats-new-title" tabIndex="-1" ref=${dialog} onClick=${e => e.stopPropagation()}>
        <header class="row gap">
          <div>
            <p class="muted" style="margin:0;font-size:11px;letter-spacing:.08em;text-transform:uppercase">What’s new in Arya ${WHATS_NEW.version}</p>
            <h2 id="whats-new-title" style="margin:4px 0 0">${WHATS_NEW.headline}</h2>
          </div>
          <span class="grow"></span>
          <button ref=${closeBtn} type="button" class="ghost" aria-label="Close What’s New" onClick=${close}>✕</button>
        </header>
        <p class="muted">${WHATS_NEW.summary}</p>
        <ul style="list-style:none;padding:0;margin:14px 0;display:grid;gap:12px">
          ${WHATS_NEW.highlights.map(item => html`<li><strong>${item.title}</strong><p class="muted" style="margin:4px 0 0">${item.summary}</p></li>`)}
        </ul>
        <div class="row gap" style="justify-content:flex-end">
          <button type="button" class="primary" onClick=${close}>Continue</button>
        </div>
      </section>
    </div>
  `
}
