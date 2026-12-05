import assert from 'node:assert/strict'
import test from 'node:test'

import { harnessPort } from '../scripts/harness-port.mjs'

const fetchRefusal = async port => {
  try {
    await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(500) })
    return ''
  } catch (error) {
    return error.cause?.message ?? error.message
  }
}

test('the probe recognises the ports fetch refuses', async () => {
  assert.equal(await fetchRefusal(5060), 'bad port')
  assert.equal(await fetchRefusal(5061), 'bad port')
})

test('every renderer regression port is one fetch can reach', async () => {
  // Step the random source through every slot so each possible port is tried.
  const ports = new Set()
  for (let i = 0; i < 100; i++) ports.add(harnessPort(5030, 100, () => (i + 0.5) / 100))
  assert.ok(ports.size >= 90, `picker covers the range (${ports.size} ports)`)
  for (const port of ports) {
    assert.ok(port >= 5030 && port < 5130, `port ${port} stays in range`)
    assert.notEqual(await fetchRefusal(port), 'bad port', `fetch refuses port ${port}`)
  }
})

test('a range with no reachable port fails plainly', () => {
  assert.throws(() => harnessPort(5060, 2), /no fetch-reachable port in 5060..5061/)
})
