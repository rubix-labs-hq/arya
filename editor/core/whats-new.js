export const EDITOR_VERSION = '1.6.1'
export const WHATS_NEW_STORAGE_KEY = 'arya.whatsNew.seenVersion'

export const WHATS_NEW = {
  version: EDITOR_VERSION,
  headline: 'Safer cuts and better audio sync',
  summary: 'Clean up your timeline without losing the details of your edit.',
  highlights: [
    { title: 'Rejoin a cut', summary: 'Choose Join with next clip to put two pieces of a shot back together. Arya keeps the outer fades and checks that both pieces still match.' },
    { title: 'Keep edits intact', summary: 'If joining would erase a transition, change a grade or skip a frame, Arya leaves the cut in place.' },
    { title: 'Keep audio in sync', summary: 'When you shift a track, linked audio stops at the next clip so the picture and sound stay together.' },
    { title: 'Keep clip groups separate', summary: 'Splitting or inserting footage in imported projects no longer links it to unrelated clips.' },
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
