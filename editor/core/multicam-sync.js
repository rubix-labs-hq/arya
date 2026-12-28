// Multicam audio sync: how far apart two recordings of the same sound are. Pure functions with
// no Node or DOM, so the local server and the hosted editor's worker line angles up the same way.

// ---------------------------------------------------------------- FFT and cross-correlation

export const nextPow2 = n => 2 ** Math.ceil(Math.log2(Math.max(2, n)))

const twiddles = new Map()
function twiddleTable(n) {
  let t = twiddles.get(n)
  if (!t) {
    const cos = new Float64Array(n / 2)
    const sin = new Float64Array(n / 2)
    for (let k = 0; k < n / 2; k++) {
      cos[k] = Math.cos((2 * Math.PI * k) / n)
      sin[k] = Math.sin((2 * Math.PI * k) / n)
    }
    t = { cos, sin }
    twiddles.clear()
    twiddles.set(n, t)
  }

  return t
}

/** In-place iterative radix-2 FFT of (re, im); the length must be a power of two. The inverse divides by n. */
export function fft(re, im, inverse = false) {
  const n = re.length
  if (n & (n - 1)) throw new Error('fft length must be a power of two')
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1
    for (; j & bit; bit >>= 1) j ^= bit
    j ^= bit
    if (i < j) {
      let t = re[i]
      re[i] = re[j]
      re[j] = t
      t = im[i]
      im[i] = im[j]
      im[j] = t
    }
  }
  const { cos, sin } = twiddleTable(n)
  const sign = inverse ? 1 : -1
  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1
    const step = n / len
    for (let i = 0; i < n; i += len) {
      for (let k = 0; k < half; k++) {
        const wr = cos[k * step]
        const wi = sign * sin[k * step]
        const a = i + k
        const b = a + half
        const xr = re[b] * wr - im[b] * wi
        const xi = re[b] * wi + im[b] * wr
        re[b] = re[a] - xr
        im[b] = im[a] - xi
        re[a] += xr
        im[a] += xi
      }
    }
  }
  if (inverse) {
    for (let i = 0; i < n; i++) {
      re[i] /= n
      im[i] /= n
    }
  }
}

/**
 * r[L] = Σn a[n]·b[n + L] for L in [-maxLag, maxLag], computed with one zero-padded FFT
 * product. Returns a Float64Array of length 2·maxLag + 1 (index L + maxLag).
 */
export function crossCorrelate(a, b, maxLag) {
  const n = nextPow2(a.length + b.length)
  const ar = new Float64Array(n)
  const ai = new Float64Array(n)
  ar.set(a)
  fft(ar, ai)
  let br = new Float64Array(n)
  let bi = new Float64Array(n)
  br.set(b)
  fft(br, bi)
  // conj(A)·B
  for (let k = 0; k < n; k++) {
    const re = ar[k] * br[k] + ai[k] * bi[k]
    const im = ar[k] * bi[k] - ai[k] * br[k]
    ar[k] = re
    ai[k] = im
  }
  br = bi = null
  fft(ar, ai, true)
  const out = new Float64Array(2 * maxLag + 1)
  for (let L = -maxLag; L <= maxLag; L++) out[L + maxLag] = ar[(L + n) % n]

  return out
}

/** Zero mean and a pre-emphasis filter, so broadband detail (not hum or rumble) decides the lag. */
export function prepare(x) {
  let mean = 0
  for (let i = 0; i < x.length; i++) mean += x[i]
  mean /= x.length || 1
  const out = new Float64Array(x.length)
  let prev = 0
  for (let i = 0; i < x.length; i++) {
    const v = x[i] - mean
    out[i] = v - 0.95 * prev
    prev = v
  }

  return out
}

/**
 * The lag of b against a, in seconds: a's moment t sounds at t + lag in b.
 * confidence is the correlation coefficient at that lag over the overlap (0…1);
 * sharpness is 1 − (the best peak elsewhere / the chosen peak), near 0 when the match is ambiguous.
 */
export function findLag(a, b, rate, maxLagSeconds = 30) {
  const pa = prepare(a)
  const pb = prepare(b)
  const maxLag = Math.max(1, Math.min(Math.round(maxLagSeconds * rate), pa.length + pb.length - 2))
  const r = crossCorrelate(pa, pb, maxLag)
  let best = maxLag
  for (let i = 0; i < r.length; i++) if (Math.abs(r[i]) > Math.abs(r[best])) best = i
  const L = best - maxLag
  // Sub-sample peak by a parabola through the three samples around it.
  let delta = 0
  if (best > 0 && best < r.length - 1) {
    const y0 = r[best - 1]
    const y1 = r[best]
    const y2 = r[best + 1]
    const den = y0 - 2 * y1 + y2
    if (Math.abs(den) > 1e-12) delta = Math.max(-0.5, Math.min(0.5, (0.5 * (y0 - y2)) / den))
  }
  // Correlation coefficient over the overlap at the integer lag.
  let sab = 0
  let saa = 0
  let sbb = 0
  for (let i = Math.max(0, -L); i < pa.length && i + L < pb.length; i++) {
    const x = pa[i]
    const y = pb[i + L]
    sab += x * y
    saa += x * x
    sbb += y * y
  }
  const confidence = saa > 0 && sbb > 0 ? Math.abs(sab) / Math.sqrt(saa * sbb) : 0
  const guard = Math.round(rate * 0.05)
  let second = 0
  for (let i = 0; i < r.length; i++) if (Math.abs(i - best) > guard) second = Math.max(second, Math.abs(r[i]))
  const peak = Math.abs(r[best])

  return { lag: (L + delta) / rate, confidence, sharpness: peak > 0 ? 1 - second / peak : 0, inverted: r[best] < 0 }
}

/** Offsets for make_multicam from lags against the first angle: shifted so the smallest is 0. */
export function offsetsFromLags(lags) {
  const min = Math.min(...lags)

  return lags.map(l => Math.round((l - min) * 10000) / 10000)
}

/** The sources and range of a sync request, checked and clamped. */
export function syncRequest(body) {
  const srcs = body?.srcs ?? []
  if (!Array.isArray(srcs) || srcs.length < 2 || srcs.length > 16) throw new Error('Multicam sync needs 2 to 16 sources')
  if ([body.rate, body.window, body.maxSeconds].some(value => value !== undefined && !Number.isFinite(Number(value)))) throw new Error('Sync rate and range must be finite')
  const rate = Math.max(4000, Math.min(16000, Number(body.rate ?? 8000)))
  const window = Math.max(1, Math.min(120, Number(body.window ?? 30)))
  const maxSeconds = Math.max(window + 5, Math.min(600, Number(body.maxSeconds ?? 120)))

  return { srcs, rate, window, maxSeconds }
}

/** Offsets that line up mono signals sampled at `rate`; a source without usable sound stays at 0. */
export function syncSignals(signals, { srcs, rate, window, maxSeconds }) {
  const warnings = []
  const ref = signals.findIndex(s => s.length > rate)
  if (ref < 0) throw new Error('none of these sources has audio to sync by')
  const lags = []
  const confidence = []
  const sharpness = []
  const inverted = []
  for (let i = 0; i < srcs.length; i++) {
    if (i === ref) {
      lags.push(0)
      confidence.push(1)
      sharpness.push(1)
      inverted.push(false)
      continue
    }
    if (signals[i].length <= rate) {
      warnings.push(`${srcs[i]} has no usable audio; left at offset 0`)
      lags.push(0)
      confidence.push(0)
      sharpness.push(0)
      inverted.push(false)
      continue
    }
    const r = findLag(signals[ref], signals[i], rate, window)
    lags.push(Math.round(r.lag * 100000) / 100000)
    confidence.push(Math.round(r.confidence * 1000) / 1000)
    sharpness.push(Math.round(r.sharpness * 1000) / 1000)
    inverted.push(r.inverted)
    if (r.confidence < 0.2 || r.sharpness < 0.1) warnings.push(`${srcs[i]}: weak match (confidence ${r.confidence.toFixed(2)}); check its offset`)
  }
  // Lags were measured against the reference angle; express them against angle 0.
  const base = lags[0]
  const rel = lags.map(l => Math.round((l - base) * 100000) / 100000)

  return { offsets: offsetsFromLags(rel), lags: rel, confidence, sharpness, inverted, rate, window, analyzed: maxSeconds, warnings }
}
