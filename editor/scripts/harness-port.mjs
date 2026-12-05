// Ports that fetch() refuses with "bad port" before it opens a connection
// (WHATWG Fetch "port blocking"). A test server on one of these starts fine,
// but every request from the harness fails, so it looks like a server that
// never started.
export const FETCH_BLOCKED_PORTS = new Set([
  1, 7, 9, 11, 13, 15, 17, 19, 20, 21, 22, 23, 25, 37, 42, 43, 53, 69, 77, 79,
  87, 95, 101, 102, 103, 104, 109, 110, 111, 113, 115, 117, 119, 123, 135, 137,
  139, 143, 161, 179, 389, 427, 465, 512, 513, 514, 515, 526, 530, 531, 532,
  540, 548, 554, 556, 563, 587, 601, 636, 989, 990, 993, 995, 1719, 1720, 1723,
  2049, 3659, 4045, 4190, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669,
  6679, 6697, 10080,
])

// A random port in [base, base + span) that fetch() can reach.
export function harnessPort(base, span, random = Math.random) {
  const usable = []
  for (let port = base; port < base + span; port++) if (!FETCH_BLOCKED_PORTS.has(port)) usable.push(port)
  if (!usable.length) throw new Error(`no fetch-reachable port in ${base}..${base + span - 1}`)
  return usable[Math.floor(random() * usable.length)]
}
