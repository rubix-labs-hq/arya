import Foundation

/// Offline rendering of the shared core's audio plan, using stereo Float32 PCM.
public enum NativeAudioMixer {
    public static var memoryLimitBytes: UInt64 {
        #if os(iOS)
        return max(128 * 1024 * 1024, min(512 * 1024 * 1024, ProcessInfo.processInfo.physicalMemory / 8))
        #else
        return max(512 * 1024 * 1024, min(4 * 1024 * 1024 * 1024, ProcessInfo.processInfo.physicalMemory / 4))
        #endif
    }

    public static func validate(plan: JSON, limit: UInt64 = memoryLimitBytes, additionalBytes: UInt64 = 0) throws {
        let estimate = try estimatedMemoryBytes(plan: plan, additionalBytes: additionalBytes)
        guard estimate <= limit else { throw ReelBackend.APIError(String(format: "This audio mix needs about %.0f MB; this device's native audio budget is %.0f MB. Export a shorter range or fewer simultaneous audio layers.", Double(estimate) / 1048576, Double(limit) / 1048576)) }
    }

    /// Rendering and concurrent mix reservations use the same curve-aware estimate.
    static func estimatedMemoryBytes(plan: JSON, additionalBytes: UInt64 = 0) throws -> UInt64 {
        let graph=(try JSON.parse(plan.text) as? [String:Any]) ?? [:]
        let from=graph["from"] as? Double ?? 0,to=graph["to"] as? Double ?? 0,rate=graph["rate"] as? Int ?? 48000
        guard from.isFinite,to.isFinite,from>=0,from<=86_400,to>from,(8000...192000).contains(rate),to-from<=3600,ceil((to-from)*Double(rate))<=172_800_000 else { throw ReelBackend.APIError("The native offline audio range must be non-empty and under one hour.") }
        try validateAutomation(graph)
        var rawSpans:[String:[(Double,Double)]]=[:],depth=0,effectBytes=0.0
        let frames = ceil((to-from)*Double(rate))
        func effects(_ list:[[String:Any]]) {
            for effect in list { effectBytes = max(effectBytes, NativeAudioAutomation.workingBytes(effect: effect, frames: frames, rate: rate)) }
        }
        func walk(_ buses:[[String:Any]],level:Int) throws {
            guard buses.isEmpty || level <= 16 else { throw ReelBackend.APIError("The audio graph exceeds the supported composition depth.") }
            depth=max(depth,level)
            for bus in buses { effects(bus["chain"] as? [[String:Any]] ?? []); for item in bus["items"] as? [[String:Any]] ?? [] {
                effects(item["chain"] as? [[String:Any]] ?? [])
                if let src=item["src"] as? String { rawSpans[src, default: []].append(sourceSpan(item,from:from,to:to,rate:rate)) }
                try walk(item["buses"] as? [[String:Any]] ?? [],level:level+1)
            } }
        }
        try walk(graph["buses"] as? [[String:Any]] ?? [],level:0)
        let master = graph["master"] as? [String:Any] ?? [:]
        effects(master["chain"] as? [[String:Any]] ?? [])
        if let limiter = master["limiter"] as? [String:Any] { effects([limiter]) }
        let sourceFrames = rawSpans.values.reduce(0.0) { total, spans in
            total + Self.coalesceSpans(spans).reduce(0.0) { $0 + ($1.1 - $1.0) * Double(rate) }
        }
        let estimate=(frames*Double(5+2*depth)*8+sourceFrames*8+effectBytes)*1.25 + Double(additionalBytes)
        guard estimate.isFinite, estimate >= 0, estimate < Double(UInt64.max) else { throw ReelBackend.APIError("The audio working set exceeds its supported size.") }
        return UInt64(ceil(estimate))
    }

    /// Coalesces nearby source spans separated by at most `gap` seconds while keeping far-apart cuts disjoint.
    static func coalesceSpans(_ spans: [(Double, Double)], gap: Double = 2.0) -> [(Double, Double)] {
        let sorted = spans.sorted { $0.0 < $1.0 }
        var merged: [(Double, Double)] = []
        for span in sorted {
            if let last = merged.last, span.0 <= last.1 + gap {
                merged[merged.count - 1] = (last.0, max(last.1, span.1))
            } else {
                merged.append(span)
            }
        }
        return merged
    }

    /// The source seconds a leaf reads, padded for interpolation. A reversed leaf reads backwards from `sourceIn`.
    static func sourceSpan(_ item: [String: Any], from: Double, to: Double, rate: Int) -> (Double, Double) {
        let sourceIn = item["sourceIn"] as? Double ?? 0, speed = item["speed"] as? Double ?? 1
        let read = max(0, (item["to"] as? Double ?? to) - (item["from"] as? Double ?? from)) * speed, pad = 2/Double(rate)
        if item["reverse"] as? Bool == true { return (max(0, sourceIn - read - pad), max(0, sourceIn + pad)) }
        let begin = max(0, sourceIn)
        return (begin, begin + read + pad)
    }

    /// Validate bounded effect curves before decoding sources or allocating DSP buffers.
    static func validateAutomation(_ graph: [String: Any]) throws {
        func chain(_ effects: [[String: Any]]) throws {
            for effect in effects { try NativeAudioAutomation.validate(effect: effect) }
        }
        func buses(_ list: [[String: Any]]) throws {
            for bus in list {
                try chain(bus["chain"] as? [[String: Any]] ?? [])
                for item in bus["items"] as? [[String: Any]] ?? [] {
                    try chain(item["chain"] as? [[String: Any]] ?? [])
                    try buses(item["buses"] as? [[String: Any]] ?? [])
                }
            }
        }
        try buses(graph["buses"] as? [[String: Any]] ?? [])
        let master = graph["master"] as? [String: Any] ?? [:]
        try chain(master["chain"] as? [[String: Any]] ?? [])
        if let limiter = master["limiter"] as? [String: Any] { try chain([limiter]) }
    }

    /// The preview flag keeps existing call sites compatible; both paths use verified DSP.
    public static func render(plan: JSON, folder: ProjectFolder, preview _: Bool = false) async throws -> NativeAudioProcessing.PCM {
        try await renderResult(plan: plan, folder: folder, meterRange: nil).pcm
    }

    public struct RenderWithMetersResult: Sendable {
        public let pcm: NativeAudioProcessing.PCM
        public let meters: ReelAudioBusMeters
        public var metersAvailable: Bool { meters.available }
    }

    public static func renderWithMeters(plan: JSON, folder: ProjectFolder, preview _: Bool = false, meterRange: Range<Int>) async throws -> RenderWithMetersResult {
        try await renderResult(plan: plan, folder: folder, meterRange: meterRange)
    }

    private static func renderResult(plan: JSON, folder: ProjectFolder, meterRange: Range<Int>?) async throws -> RenderWithMetersResult {
        try Task.checkCancellation()
        try validate(plan: plan)
        guard let graph = try JSON.parse(plan.text) as? [String: Any], let from = graph["from"] as? Double, let to = graph["to"] as? Double, from.isFinite, to.isFinite, from >= 0, from <= 86_400, to > from else { throw ReelBackend.APIError("The audio plan has no range.") }
        let rate = graph["rate"] as? Int ?? 48000
        let rawCount = ceil((to - from) * Double(rate))
        guard rawCount.isFinite, rawCount >= 1, rawCount <= 172_800_000 else { throw ReelBackend.APIError("The offline audio mix range must be under one hour.") }
        let count = Int(rawCount)
        // Coalesce nearby cuts of the same source (gap < 2 s) while keeping far-apart cuts as
        // disjoint decoded spans so two short cuts 15 minutes apart never decode 15 minutes of PCM.
        let spanCoalesceGap = 2.0
        func collect(_ buses: [[String: Any]], into out: inout [String: [(Double, Double)]]) {
            for bus in buses { for item in bus["items"] as? [[String: Any]] ?? [] {
                if let src = item["src"] as? String {
                    let span = sourceSpan(item, from: from, to: to, rate: rate)
                    out[src, default: []].append(span)
                }
                collect(item["buses"] as? [[String: Any]] ?? [], into: &out)
            } }
        }
        let buses = graph["buses"] as? [[String: Any]] ?? []
        let meterBudget = meterRange != nil && (try? validate(plan: plan, additionalBytes: UInt64(ReelAudioBusMeters.maximumBytes))) != nil
        var rawSpans: [String: [(Double, Double)]] = [:]
        collect(buses, into: &rawSpans)
        var decodedSlices: [String: [DecodedSourceSlice]] = [:]
        for (src, spans) in rawSpans {
            let merged = Self.coalesceSpans(spans, gap: spanCoalesceGap)
            var slices: [DecodedSourceSlice] = []
            for range in merged {
                let audio = try await NativeAudioProcessing.decode(folder.resolve(src), rate: rate, from: range.0, duration: range.1 - range.0, emptyPastEnd: true)
                slices.append(DecodedSourceSlice(offset: range.0, end: range.1, pcm: audio))
            }
            decodedSlices[src] = slices
        }
        let finalSlices = decodedSlices
        let processing = Task.detached {
            try Task.checkCancellation()
            let collector = AudioBusMeterCollector(tracks: buses.map { $0["id"] as? String ?? "" }, count: count, rate: rate, range: meterRange, budget: meterBudget)
            let context = MixContext(from: from, count: count, rate: rate, sourceSlices: finalSlices)
            var mixed = try context.buses(buses, meters: collector)
            let master = graph["master"] as? [String: Any] ?? [:]
            try context.effects(&mixed, master["chain"] as? [[String: Any]] ?? [])
            context.volumePan(&mixed, gain: master["gain"] as? Double ?? 1, pan: 0)
            if let limiter = master["limiter"] as? [String: Any] { try context.effects(&mixed, [limiter]) }
            try Task.checkCancellation()
            return RenderWithMetersResult(pcm: NativeAudioProcessing.PCM(channels: mixed, rate: rate), meters: collector.result)
        }
        return try await withTaskCancellationHandler { try await processing.value } onCancel: { processing.cancel() }
    }
}

private final class AudioBusMeterCollector {
    private let rate: Int, range: Range<Int>, binFrames: Int
    private var reason: String?
    private var captured: [String: [ReelAudioMeterBin]] = [:]
    init(tracks: [String], count: Int, rate: Int, range: Range<Int>?, budget: Bool) {
        let validRange = range.flatMap { $0.lowerBound >= 0 && $0.upperBound <= count && !$0.isEmpty ? $0 : nil }
        self.rate = rate; self.range = validRange ?? 0..<0; binFrames = max(1, rate / 20)
        guard let range = validRange else { reason = "The preview has no valid meter slice."; return }
        guard budget else { reason = "Track meter allocation exceeds the audio render budget."; return }
        let bins = (range.count - 1) / binFrames + 1
        guard ReelAudioBusMeters.storageBytes(tracks: tracks, bins: bins) != nil else { reason = "Track meters exceed the bounded envelope budget."; return }
    }
    func capture(_ signal: [[Float]], trackID: String) throws {
        guard reason == nil else { return }
        guard signal.count == 2, signal.allSatisfy({ $0.count >= range.upperBound }) else { reason = "Track meter PCM has an unsupported format."; captured = [:]; return }
        var bins: [ReelAudioMeterBin] = []; bins.reserveCapacity((range.count - 1) / binFrames + 1)
        var begin = range.lowerBound
        while begin < range.upperBound {
            try Task.checkCancellation()
            let end = min(range.upperBound, begin + binFrames)
            var leftPeak = 0.0, rightPeak = 0.0, leftPower = 0.0, rightPower = 0.0
            for i in begin..<end {
                let l = Double(signal[0][i]), r = Double(signal[1][i])
                guard l.isFinite, r.isFinite else { reason = "Track meter PCM contains non-finite samples."; captured = [:]; return }
                leftPeak = max(leftPeak, abs(l)); rightPeak = max(rightPeak, abs(r)); leftPower += l * l; rightPower += r * r
            }
            bins.append(.init(frameCount: end - begin, leftPeak: leftPeak, rightPeak: rightPeak, leftSumSquares: leftPower, rightSumSquares: rightPower))
            begin = end
        }
        captured[trackID] = bins
    }
    var result: ReelAudioBusMeters {
        if let reason { return .unavailable(rate: rate, frameCount: range.count, reason: reason) }
        return .init(rate: rate, frameCount: range.count, binFrames: binFrames, buses: captured, available: true)
    }
}

private struct MixCurve {
    let from: Double, step: Double, values: [Double]
    let constant: Double?
    init(_ value: Any?, fallback: Double) {
        let data = value as? [String: Any] ?? [:]
        from = data["from"] as? Double ?? 0
        step = max(0.0001, data["step"] as? Double ?? 0.02)
        values = data["values"] as? [Double] ?? [fallback]
        if let first = values.first, first.isFinite, values.allSatisfy({ $0 == first }) {
            // Match interpolation's signed-zero result without repeating it for each sample.
            constant = first + (first - first) * 0
        } else { constant = values.isEmpty ? 0 : nil }
    }
    func at(_ time: Double) -> Double {
        if let constant { return constant }
        guard !values.isEmpty else { return 0 }
        let raw = (time - from) / step
        let p = raw.isFinite ? max(0.0, min(Double(values.count - 1), raw)) : 0.0
        let i = Int(p), f = p - Double(i)
        let sample = values[i] + (values[min(values.count - 1, i + 1)] - values[i]) * f
        return sample.isFinite ? sample : 0
    }
}

private struct DecodedSourceSlice: Sendable {
    let offset: Double
    let end: Double
    let pcm: NativeAudioProcessing.PCM
}

private struct MixContext {
    let from: Double, count: Int, rate: Int, sourceSlices: [String: [DecodedSourceSlice]]
    func zero() -> [[Float]] { [[Float](repeating: 0, count: count), [Float](repeating: 0, count: count)] }
    func time(_ i: Int) -> Double { from + Double(i)/Double(rate) }

    /// Windowed-sinc anti-aliased sample lookup for speed-up (> 1x) so high frequencies do not fold back into audible aliasing.
    private static func sincSample(_ data: [Float], at p: Double, absSpeed: Double) -> Float {
        let cutoff = min(1.0, 1.0 / absSpeed)
        let radius = 4
        let center = Int(floor(p))
        var acc = 0.0
        var weightSum = 0.0
        for tap in (center - radius + 1)...(center + radius) {
            guard tap >= 0, tap < data.count else { continue }
            let dx = p - Double(tap)
            let u = dx / Double(radius)
            guard abs(u) < 1.0 else { continue }
            let window = 0.5 * (1.0 + cos(Double.pi * u))
            let x = Double.pi * cutoff * dx
            let sinc = abs(x) < 1e-9 ? 1.0 : sin(x) / x
            let w = sinc * window
            acc += Double(data[tap]) * w
            weightSum += w
        }
        return weightSum > 1e-9 ? Float(acc / weightSum) : data[max(0, min(data.count - 1, center))]
    }

    func buses(_ input: [[String: Any]], meters: AudioBusMeterCollector? = nil) throws -> [[Float]] {
        var output = zero()
        for bus in input {
            try Task.checkCancellation()
            var sum = zero()
            for item in bus["items"] as? [[String: Any]] ?? [] {
                var signal: [[Float]]
                if item["kind"] as? String == "comp" { signal = try buses(item["buses"] as? [[String: Any]] ?? []) }
                else {
                    signal = zero()
                    guard let src = item["src"] as? String, let slices = sourceSlices[src] else { continue }
                    let start = item["from"] as? Double ?? from, end = item["to"] as? Double ?? from
                    // A reversed leaf starts at its latest source second and reads backwards.
                    let sourceIn = item["sourceIn"] as? Double ?? 0, speed = (item["speed"] as? Double ?? 1) * (item["reverse"] as? Bool == true ? -1 : 1)
                    guard start.isFinite, end.isFinite, sourceIn.isFinite, speed.isFinite else { continue }
                    let spanA = max(0.0, min(sourceIn, sourceIn + (end - start) * speed))
                    let spanB = max(spanA, max(sourceIn, sourceIn + (end - start) * speed))
                    guard let slice = slices.first(where: { $0.offset <= spanA + 1e-4 && $0.end >= spanB - 1e-4 }) ?? slices.first else { continue }
                    let source = slice.pcm
                    let sliceOffset = slice.offset
                    guard source.count > 0 else { continue }
                    let rawA = ceil((start - from) * Double(rate))
                    let rawB = ceil((end - from) * Double(rate))
                    let a = Int(min(Double(count), max(0.0, rawA.isFinite ? rawA : 0.0)))
                    let b = Int(min(Double(count), max(0.0, rawB.isFinite ? rawB : 0.0)))
                    let absSpeed = abs(speed)
                    let antiAlias = absSpeed > 1.05
                    if b > a { for i in a..<b {
                        if i % 8192 == 0 { try Task.checkCancellation() }
                        let p = (sourceIn - sliceOffset + (time(i) - start) * speed) * Double(rate)
                        guard p.isFinite, p >= 0, p <= Double(source.count) else { continue }
                        if p == Double(source.count) {
                            guard speed < 0 else { continue }
                            let last = source.count - 1
                            for ch in 0..<2 { let data = source.channels[min(ch, source.channels.count - 1)]; signal[ch][i] = data[last] }
                            continue
                        }
                        if antiAlias {
                            for ch in 0..<2 { let data = source.channels[min(ch, source.channels.count - 1)]; signal[ch][i] = Self.sincSample(data, at: p, absSpeed: absSpeed) }
                        } else {
                            let k = min(source.count - 1, Int(floor(p))), f = Float(p - Double(k))
                            for ch in 0..<2 { let data = source.channels[min(ch, source.channels.count - 1)]; signal[ch][i] = data[k] + (data[min(k + 1, data.count - 1)] - data[k]) * f }
                        }
                    } }
                }
                try effects(&signal, item["chain"] as? [[String: Any]] ?? [])
                let gain = MixCurve(item["gain"], fallback: 1), pan = MixCurve(item["pan"], fallback: 0)
                for i in 0..<count { applyPan(&signal, i, gain.at(time(i)), pan.at(time(i))) }
                for ch in 0..<2 { for i in 0..<count { sum[ch][i] += signal[ch][i] } }
            }
            try effects(&sum, bus["chain"] as? [[String: Any]] ?? [])
            volumePan(&sum, gain: bus["gain"] as? Double ?? 1, pan: bus["pan"] as? Double ?? 0)
            try meters?.capture(sum, trackID: bus["id"] as? String ?? "")
            for ch in 0..<2 { for i in 0..<count { output[ch][i] += sum[ch][i] } }
        }
        return output
    }

    func volumePan(_ audio: inout [[Float]], gain: Double, pan: Double) { for i in 0..<count { applyPan(&audio,i,gain,pan) } }
    func applyPan(_ audio: inout [[Float]], _ i: Int, _ gain: Double, _ position: Double) {
        let safeGain = gain.isFinite ? max(0, min(1000, gain)) : 0
        let pan = position.isFinite ? max(-1, min(1, position)) : 0
        let l = Double(audio[0][i]), r = Double(audio[1][i])
        // StereoPannerNode preserves both inputs at center, then folds the opposite input.
        if pan <= 0 { let a = (pan + 1) * Double.pi / 2; audio[0][i] = Float((l + r * cos(a)) * safeGain); audio[1][i] = Float(r * sin(a) * safeGain) }
        else { let a = pan * Double.pi / 2; audio[0][i] = Float(l * cos(a) * safeGain); audio[1][i] = Float((r + l * sin(a)) * safeGain) }
    }

    func effects(_ audio: inout [[Float]], _ chain: [[String: Any]]) throws {
        for fx in chain {
            try Task.checkCancellation()
            let type = fx["type"] as? String ?? "", p = fx["params"] as? [String: Any] ?? [:], curves = fx["curves"] as? [String: Any] ?? [:]
            let sampled = curves.mapValues { MixCurve($0, fallback: 0) }
            func at(_ key: String, _ time: Double, _ fallback: Double) -> Double {
                sampled[key]?.at(time) ?? (p[key] as? NSNumber)?.doubleValue ?? fallback
            }
            func value(_ key: String, _ i: Int, _ fallback: Double) -> Double {
                let raw = at(key, time(i), fallback)
                return raw.isFinite ? raw : fallback
            }
            switch type {
            case "gain":
                for i in 0..<count {
                    if i % 8192 == 0 { try Task.checkCancellation() }
                    let db = max(-120.0, min(60.0, value("gain", i, 0)))
                    let g = Float(pow(10, db / 20))
                    audio[0][i] *= g; audio[1][i] *= g
                }
            case "eq":
                for (index, band) in (p["bands"] as? [[String: Any]] ?? []).enumerated() {
                    let prefix = "bands.\(index)."
                    let bandType = band["type"] as? String ?? "peaking"
                    let freqCurve = MixCurve(curves[prefix + "freq"], fallback: (band["freq"] as? NSNumber)?.doubleValue ?? 1000)
                    let gainCurve = MixCurve(curves[prefix + "gain"], fallback: (band["gain"] as? NSNumber)?.doubleValue ?? 0)
                    let qCurve = MixCurve(curves[prefix + "q"], fallback: (band["q"] as? NSNumber)?.doubleValue ?? 0.70710678)
                    let isStatic = freqCurve.constant != nil && gainCurve.constant != nil && qCurve.constant != nil
                    var filters = [Biquad.identity, Biquad.identity]
                    if isStatic {
                        let fixed = Biquad.make(bandType, fs: Double(rate), freq: freqCurve.constant!, gain: gainCurve.constant!, q: qCurve.constant!)
                        for ch in 0..<2 { filters[ch].set(fixed) }
                    }
                    for i in 0..<count {
                        if i % 8192 == 0 { try Task.checkCancellation() }
                        if !isStatic && i % 128 == 0 {
                            let t = time(i)
                            let next = Biquad.make(bandType, fs: Double(rate), freq: freqCurve.at(t), gain: gainCurve.at(t), q: qCurve.at(t))
                            for ch in 0..<2 { filters[ch].set(next) }
                        }
                        for ch in 0..<2 { audio[ch][i] = Float(filters[ch].next(Double(audio[ch][i]))) }
                    }
                }
            case "compressor", "deesser", "gate":
                var reduction = 0.0, envelope = 0.0, opened = false, hold = 0
                var gateDB = max(-120.0, -abs(value("range", 0, -60)))
                let initLo = max(20.0, min(Double(rate) * 0.45, value("lo", 0, 4000)))
                let initHi = max(initLo * 1.2, value("hi", 0, 9000))
                var hp = (0..<2).map { _ in Biquad.make("highpass", fs: Double(rate), freq: initLo) }
                var lp = (0..<2).map { _ in Biquad.make("lowpass", fs: Double(rate), freq: initHi) }
                for i in 0..<count {
                    if i % 8192 == 0 { try Task.checkCancellation() }
                    if type == "deesser", i % 128 == 0 {
                        let lo = max(20.0, min(Double(rate) * 0.45, value("lo", i, 4000)))
                        let hi = max(lo * 1.2, value("hi", i, 9000))
                        let highpass = Biquad.make("highpass", fs: Double(rate), freq: lo)
                        let lowpass = Biquad.make("lowpass", fs: Double(rate), freq: hi)
                        for ch in 0..<2 { hp[ch].set(highpass); lp[ch].set(lowpass) }
                    }
                    var level = max(abs(Double(audio[0][i])), abs(Double(audio[1][i])))
                    if type == "deesser" { level = max(abs(lp[0].next(hp[0].next(Double(audio[0][i])))), abs(lp[1].next(hp[1].next(Double(audio[1][i]))))) }
                    let threshold = max(-120.0, min(24.0, value("threshold", i, type == "gate" ? -45 : type == "deesser" ? -30 : -18)))
                    let attack = max(0.1, min(5000.0, value("attack", i, type == "compressor" ? 10 : 1)))
                    let release = max(1.0, min(10000.0, value("release", i, type == "deesser" ? 60 : 150)))
                    var g: Double
                    if type == "gate" {
                        let range = max(-120.0, -abs(value("range", i, -60)))
                        envelope = level > envelope ? level : envelope * exp(-1 / (0.01 * Double(rate)))
                        if envelope >= pow(10, threshold / 20) {
                            opened = true
                            let clampedHoldMS = max(0.0, min(10_000.0, value("hold", i, 50)))
                            hold = Int((clampedHoldMS / 1000.0 * Double(rate)).rounded())
                        }
                        else if envelope < pow(10, (threshold - 4) / 20) { if hold > 0 { hold -= 1 } else { opened = false } }
                        let target = opened ? 0 : range, span = max(1, -range)
                        gateDB = gateDB < target ? min(target, gateDB + span / (attack / 1000 * Double(rate))) : max(target, gateDB - span / (release / 1000 * Double(rate)))
                        g = pow(10, gateDB / 20)
                    } else {
                        let ratio = max(1.0, min(100.0, value("ratio", i, type == "deesser" ? 4 : 3)))
                        let knee = max(0.0, min(40.0, type == "deesser" ? 2 : value("knee", i, 6)))
                        let over = 20 * log10(level + 1e-12) - threshold
                        var target = over > 0 ? over / ratio - over : 0
                        if knee > 0, 2 * abs(over) <= knee { target = (1 / ratio - 1) * pow(over + knee / 2, 2) / (2 * knee) }
                        if type == "deesser" { target = max(-min(120.0, abs(value("range", i, 12))), target) }
                        let a = exp(-1 / ((target < reduction ? attack : release) / 1000 * Double(rate)))
                        reduction = a * reduction + (1 - a) * target
                        let makeup = type == "deesser" ? 0 : max(-60.0, min(60.0, value("makeup", i, 0)))
                        g = pow(10, max(-120.0, min(60.0, reduction + makeup)) / 20)
                    }
                    let safeG = g.isFinite ? Float(g) : 0
                    audio[0][i] *= safeG; audio[1][i] *= safeG
                }
            case "limiter":
                if curves.isEmpty {
                    try NativeAudioAutomation.limit(&audio, rate: rate, from: from,
                        ceiling: at("ceiling", from, -1), lookahead: at("lookahead", from, 5), release: at("release", from, 60))
                } else {
                    try NativeAudioAutomation.limit(&audio, rate: rate, from: from,
                        ceiling: { at("ceiling", $0, -1) }, lookahead: { at("lookahead", $0, 5) }, release: { at("release", $0, 60) })
                }
            case "delay":
                var history = zero()
                for i in 0..<count {
                    if i % 8192 == 0 { try Task.checkCancellation() }
                    let delayMS = max(0.0, min(2500.0, value("time", i, 350)))
                    let delay = max(1.0, min(Double(rate) * 2.5, delayMS / 1000 * Double(rate))), read = Double(i) - delay
                    let k = Int(floor(read)), f = Float(read - Double(k))
                    let feedback = Float(max(0.0, min(0.95, value("feedback", i, 0.35))))
                    let mix = Float(max(0.0, min(1.0, value("mix", i, 0.25))))
                    for ch in 0..<2 {
                        let wet: Float = k >= 0 ? history[ch][k] + (history[ch][min(i, k + 1)] - history[ch][k]) * f : 0
                        history[ch][i] = audio[ch][i] + wet * feedback
                        audio[ch][i] = audio[ch][i] * (1 - mix) + wet * mix
                    }
                }
            case "reverb":
                let changingKernel = ["size", "decay"].contains { key in
                    guard let curve = sampled[key], let first = curve.values.first else { return false }
                    return curve.values.contains { $0 != first }
                }
                let corners = try (changingKernel ? NativeAudioAutomation.kernelCorners(curves) : [])
                try NativeAudioAutomation.reverb(&audio, rate: rate, from: from, changingKernel: changingKernel, corners: corners,
                    size: { at("size", $0, 0.5) }, decay: { at("decay", $0, 1.8) },
                    predelay: { at("predelay", $0, 20) }, mix: { at("mix", $0, 0.2) }, impulse: impulse)
            default: throw ReelBackend.APIError("Unknown audio effect \(type).")
            }
        }
    }

    func impulse(size: Double, decay: Double) throws -> [[Float]] {
        let d=max(0.1,min(10,decay)), sz=max(0,min(1,size)), length=max(64,Int((Double(rate)*min(12,d*1.1+0.05)).rounded()))
        var out=[[Float](repeating:0,count:length),[Float](repeating:0,count:length)], seed:UInt32=1
        func random()->Double { seed=seed &+ 0x6d2b79f5; var t=seed; t=(t ^ (t>>15)) &* (t|1); t ^= t &+ ((t ^ (t>>7)) &* (t|61)); return Double(t ^ (t>>14))/4294967296 }
        let k=log(1000)/d, taps=Int((6+sz*12).rounded())
        for i in 0..<taps { for ch in 0..<2 { let t=0.004+random()*(0.012+0.08*sz), at=min(length-1,Int((t*Double(rate)).rounded())); out[ch][at]+=Float((0.7-0.5*Double(i)/Double(taps))*(random()<0.5 ? -1:1)*exp(-k*t)) } }
        let build=0.004+sz*0.05; var lp=[0.0,0.0]
        for i in 0..<length { if i % 8192 == 0 { try Task.checkCancellation() }; let t=Double(i)/Double(rate), env=exp(-k*t)*min(1,t/build), a=1-min(0.92,(0.15+0.85*(t/d))*0.9); for ch in 0..<2 { lp[ch]+=a*(random()*2-1-lp[ch]); out[ch][i]+=Float(lp[ch]*env*0.5) } }
        return out
    }

}
