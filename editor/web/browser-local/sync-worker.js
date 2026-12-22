// Lines up multicam angles off the main thread: the correlation takes long enough to freeze the page.
import { syncSignals } from '/core/multicam-sync.js'

self.onmessage = ({ data: { signals, request } }) => {
  try { self.postMessage({ result: syncSignals(signals, request) }) }
  catch (error) { self.postMessage({ error: error.message }) }
}
