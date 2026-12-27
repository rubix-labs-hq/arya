export const EDITOR_VERSION = '1.6.0'
export const WHATS_NEW_STORAGE_KEY = 'arya.whatsNew.seenVersion'

export const WHATS_NEW = {
  version: EDITOR_VERSION,
  headline: 'Smoother playback, sharper editing tools, and reliable exports',
  summary: `Arya ${EDITOR_VERSION} brings new transitions, faster timeline cleanup, independent audio monitoring, and automatic updates.`,
  highlights: [
    {
      title: 'Gamma Cross, Blur Dissolve, and color accuracy',
      summary: 'Use Gamma Cross for natural brightness fades and Blur Dissolve for soft blends. Anamorphic footage frames cleanly with proper pixel aspect ratios, and exports preserve Rec.709 and Rec.2020 color tags.',
    },
    {
      title: 'Faster timeline cleanup',
      summary: 'Link selected clips, join adjacent cuts from the same source, and close gaps right from the clip menu, with tighter frame-accurate snapping and automatic project checks.',
    },
    {
      title: 'Independent audio monitoring',
      summary: 'Dim monitoring by 20 dB or mute speakers in the Audio mixer without changing your export mix or peak meters.',
    },
    {
      title: 'Export estimates and YouTube chapters',
      summary: 'Preview estimated output file sizes before rendering and copy YouTube-ready chapter timestamps from your timeline markers in one click.',
    },
    {
      title: 'Always up to date',
      summary: 'The hosted browser editor automatically detects new releases and lets you reload cleanly when you are ready, without interrupting active edits.',
    },
  ],
}

export function compareVersions(a, b) {
  const parse = value => {
    if (typeof value !== 'string') return null
    const parts = value.trim().split('.')
    if (!parts.length || parts.length > 4) return null
    const nums = parts.map(part => (/^\d+$/.test(part) ? Number(part) : NaN))
    return nums.every(n => Number.isSafeInteger(n) && n >= 0) ? nums : null
  }
  const left = parse(a), right = parse(b)
  if (!left || !right) return null
  const len = Math.max(left.length, right.length)
  for (let i = 0; i < len; i++) {
    const x = left[i] ?? 0, y = right[i] ?? 0
    if (x < y) return -1
    if (x > y) return 1
  }
  return 0
}

export function isNewerVersion(candidate, current = EDITOR_VERSION) {
  return compareVersions(candidate, current) === 1
}

/** Shows What's New automatically once after upgrading from a previous version; records current version quietly on a fresh profile. */
export function evaluateWhatsNewUpgrade(storage = globalThis.localStorage, current = EDITOR_VERSION) {
  try {
    if (!storage) return false
    const seen = storage.getItem(WHATS_NEW_STORAGE_KEY)
    if (!seen) {
      storage.setItem(WHATS_NEW_STORAGE_KEY, current)
      return false
    }
    if (isNewerVersion(current, seen)) {
      storage.setItem(WHATS_NEW_STORAGE_KEY, current)
      return true
    }
    return false
  } catch {
    return false
  }
}

export function markWhatsNewSeen(storage = globalThis.localStorage, current = EDITOR_VERSION) {
  try { storage?.setItem(WHATS_NEW_STORAGE_KEY, current) } catch {}
}
