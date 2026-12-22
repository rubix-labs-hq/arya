import AVFoundation
import Foundation
import Speech

/// Builds a normal editable project in a fresh staging directory. The caller publishes
/// the directory only after every copy, the music file and the project have succeeded.
public enum QuickCut {
    public enum Mode: Sendable { case original, short, sample }
    public struct Result: Sendable { public let missingCaptions: Bool }
    private typealias Fields = [String: Any]

    public static func build(in root: URL, name: String, sources: [URL], mode: Mode,
                             captions: Bool, coreScript: URL) async throws -> Result {
        let fm = FileManager.default
        guard (1...12).contains(sources.count), !fm.fileExists(atPath: root.path) else {
            throw ReelBackend.APIError("Choose 1 to 12 photos or videos for a new project.")
        }
        let media = root.appendingPathComponent("media")
        try fm.createDirectory(at: media, withIntermediateDirectories: true)
        let vertical = mode != .original
        var width = 1080, height = 1920, fps = 30.0, frames = 0
        var assets: Fields = [:], edits: [Fields] = [], cues: [Fields] = []
        var missing = false
        for (index, source) in sources.enumerated() {
            try Task.checkCancellation()
            let ext = source.pathExtension.lowercased()
            guard !ext.isEmpty, ext.count <= 12, ext.allSatisfy({ $0.isLetter || $0.isNumber }),
                  try source.resourceValues(forKeys: [.isRegularFileKey]).isRegularFile == true else {
                throw ReelBackend.APIError("Choose a supported photo or video file.")
            }
            let path = "media/Shot-\(index + 1).\(ext)"
            let url = root.appendingPathComponent(path)
            try fm.copyItem(at: source, to: url)
            let info = try await MediaProbe.probe(url)
            guard let facts = try JSON.parse(info.text) as? Fields, facts["hasVideo"] as? Bool == true,
                  let w = facts["width"] as? Double, let h = facts["height"] as? Double,
                  w.isFinite, h.isFinite, w > 0, h > 0 else {
                throw ReelBackend.APIError("Item \(index + 1) has no readable picture. Try another photo or video.")
            }
            let still = facts["still"] as? Bool == true
            if index == 0 && !vertical {
                let scale = min(1, 8192 / max(w, h))
                width = max(16, Int((w * scale / 2).rounded()) * 2)
                height = max(16, Int((h * scale / 2).rounded()) * 2)
                if let rate = facts["fps"] as? Double, (1...120).contains(rate) { fps = rate }
            }
            let seconds = still ? 3 : (facts["duration"] as? Double ?? 0)
            guard seconds.isFinite, seconds >= 1 / fps - 0.000001, seconds <= 86400 else {
                throw ReelBackend.APIError("Item \(index + 1) has an unsupported duration.")
            }
            let available = Int(floor(seconds * fps + 0.0001))
            // At 120 BPM each beat is 15 frames. Never stretch a short source.
            let limit = sources.count == 1 ? 240 : 60
            let count = vertical && available >= 15 ? min(available / 15 * 15, limit) : available
            let duration = Double(count) / fps
            let offset = vertical && !still ? Double((available - count) / 2) / fps : 0
            let start = Double(frames) / fps
            assets[path] = facts
            var op: Fields = ["op": "append", "track": "V1", "src": path, "dur": duration]
            if !still { op["in"] = offset }
            if vertical { op["set"] = ["fit": "cover"] }
            edits.append(op)
            if mode == .sample {
                let lines = ["THE COAST", "AFTER HOURS", "LAST LIGHT"]
                cues.append(["t": start, "end": start + duration, "text": lines[index % lines.count]])
            } else if mode == .short && captions && facts["hasAudio"] as? Bool == true {
                do {
                    let segment = try await recognize(url, offset: offset, duration: duration)
                    let items = captionsFor(segment.words, start: start, duration: duration)
                    cues += items
                    missing = missing || items.isEmpty || segment.partial
                } catch {
                    try Task.checkCancellation()
                    missing = true
                }
            }
            frames += count
        }
        if vertical {
            let music = "media/Afterglow.wav"
            let url = root.appendingPathComponent(music)
            try score(url, frames: frames)
            assets[music] = try JSON.parse(try await MediaProbe.probe(url).text)
            edits.append(["op": "append", "track": "A3", "src": music, "kind": "audio", "set": ["volume": -8]])
            if !cues.isEmpty {
                edits.append(["op": "captions", "burnIn": true, "style": ["preset": "karaoke"], "items": cues])
            }
        }
        try Task.checkCancellation()
        let core = try ReelCore(scriptURL: coreScript)
        let options: Fields = ["width": width, "height": height, "fps": fps]
        let base = try core.newProject(name: name, options: JSON(any: options).text)
        let operations: [Fields] = [["op": "import", "assets": assets]] + edits
        let result = try core.applyOps(project: base, ops: JSON(any: operations).text)
        let file = try core.fileText(project: result.project)
        try Data(file.utf8).write(to: root.appendingPathComponent("reel.project.json"), options: .withoutOverwriting)
        return Result(missingCaptions: missing || (mode == .short && captions && cues.isEmpty))
    }

    private static func recognize(_ url: URL, offset: Double, duration: Double) async throws -> Transcriber.Segment {
        guard let recognizer = SFSpeechRecognizer(locale: .current), recognizer.isAvailable,
              recognizer.supportsOnDeviceRecognition else { throw ReelBackend.APIError("On-device speech unavailable.") }
        try await Transcriber.authorize()
        let samples = try await Transcriber.monoSamples(file: url, rate: 16000, from: offset, duration: duration)
        return try await Transcriber.recognize(samples, rate: 16000, recognizer: recognizer, onDevice: true, timeout: 12)
    }

    static func captionsFor(_ words: [Transcriber.Word], start: Double, duration: Double) -> [[String: Any]] {
        var cues: [[String: Any]] = []
        for i in stride(from: 0, to: words.count, by: 4) {
            let end = min(i + 4, words.count)
            let limit = end < words.count ? min(duration, words[end].t) : duration
            let group = words[i..<end].filter { $0.t >= 0 && $0.t < limit && $0.end > $0.t }
            guard let first = group.first, let last = group.last else { continue }
            let until = min(limit, last.end)
            guard until - first.t >= 1 / 30.0 else { continue }
            let timed: [[String: Any]] = group.map { ["t": start + $0.t, "end": start + min($0.end, until), "text": $0.text] }
            cues.append(["t": start + first.t, "end": start + until, "text": group.map(\.text).joined(separator: " "), "words": timed])
        }
        return cues
    }

    /// Original four-chord plucked loop. Sample and edit boundaries share the same clock.
    private static func score(_ url: URL, frames: Int) throws {
        let rate = 24000
        let count = frames * (rate / 30)
        guard let format = AVAudioFormat(standardFormatWithSampleRate: Double(rate), channels: 1),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)),
              let samples = buffer.floatChannelData?[0] else { throw ReelBackend.APIError("Music couldn't be prepared.") }
        let roots = [146.832, 116.541, 174.614, 130.813]
        let notes = [2.0, 3.0, 4.0, 3.0, 2.0, 4.0, 3.0, 6.0]
        for i in 0..<count {
            if i % rate == 0 { try Task.checkCancellation() }
            let t = Double(i % (rate / 4)) / Double(rate)
            let beat = Double(i % (rate / 2)) / Double(rate)
            let base = roots[i / (rate * 2) % roots.count] * 2 * Double.pi
            let tone = sin(base * notes[i / (rate / 4) % notes.count] * t) * exp(-16 * t)
            let bass = sin(base * beat / 2) * exp(-7 * beat)
            let kick = sin(2 * .pi * (58 * beat + 2 * (1 - exp(-40 * beat)))) * exp(-20 * beat)
            let fade = min(1, Double(count - i) / 4800)
            samples[i] = Float((0.18 * tone * min(1, t * 350) + 0.19 * bass + 0.22 * kick) * fade)
        }
        buffer.frameLength = AVAudioFrameCount(count)
        let settings: [String: Any] = [AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: rate,
            AVNumberOfChannelsKey: 1, AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false]
        try AVAudioFile(forWriting: url, settings: settings).write(from: buffer)
    }
}
