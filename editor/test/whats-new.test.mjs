import test from 'node:test'
import assert from 'node:assert/strict'
import { compareVersions, isNewerVersion, evaluateWhatsNewUpgrade, WHATS_NEW, WHATS_NEW_STORAGE_KEY } from '../core/whats-new.js'

function memoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial))
  return {
    getItem: key => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => { map.set(key, String(value)) },
  }
}

test('version comparisons handle semantic versions and reject invalid strings', () => {
  assert.equal(compareVersions('1.6.0', '1.5.2'), 1)
  assert.equal(compareVersions('1.10.0', '1.9.9'), 1)
  assert.equal(compareVersions('1.6', '1.6.0'), 0)
  assert.equal(compareVersions('1.5.2', '1.6.0'), -1)
  assert.equal(compareVersions('1.6.0-rc1', '1.5.2'), null)
  assert.equal(isNewerVersion('1.6.0', '1.5.2'), true)
  assert.equal(isNewerVersion('1.6.0', '1.6.0'), false)
})

test('What’s New shows only after upgrading from an earlier recorded version', () => {
  const fresh = memoryStorage()
  assert.equal(evaluateWhatsNewUpgrade(fresh, '1.6.0'), false)
  assert.equal(fresh.getItem(WHATS_NEW_STORAGE_KEY), '1.6.0')

  const upgrading = memoryStorage({ [WHATS_NEW_STORAGE_KEY]: '1.5.2' })
  assert.equal(evaluateWhatsNewUpgrade(upgrading, '1.6.0'), true)
  assert.equal(upgrading.getItem(WHATS_NEW_STORAGE_KEY), '1.6.0')
  assert.equal(evaluateWhatsNewUpgrade(upgrading, '1.6.0'), false)

  assert.ok(WHATS_NEW.highlights.length >= 4)
  for (const item of WHATS_NEW.highlights) {
    assert.ok(!item.title.includes('—') && !item.summary.includes('—'))
  }
})

test('the hosted update feed matches the editor build and upgrade notes', async () => {
  const { readFile } = await import('node:fs/promises')
  const read = async path => JSON.parse(await readFile(new URL(path, import.meta.url), 'utf8'))
  const feed = await read('../../site/config.json')
  const pkg = await read('../package.json')
  assert.equal(feed.editorVersion, pkg.version)
  assert.equal(WHATS_NEW.version, pkg.version)
  assert.equal(feed.editorWhatsNew.headline, WHATS_NEW.headline)
  assert.equal(evaluateWhatsNewUpgrade(memoryStorage({ [WHATS_NEW_STORAGE_KEY]: '1.6.0' })), true)
})
