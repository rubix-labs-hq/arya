import AVFoundation
import CoreVideo
import Foundation
import ImageIO
import UniformTypeIdentifiers

public struct ReelNativeExportSpec: Sendable {
    public let body: String
    public init(body: String = "{}") throws { _ = try JSON.parse(body); self.body = body }
}

extension ReelMetalRenderer {
    public func still(project: String, at: Double, comp: String? = nil, width: Int? = nil, name: String = "frame.png", out: String? = nil, beforePublish: @escaping @Sendable () async throws -> Void = {}) async throws -> URL {
        try await still(project: project, at: at, comp: comp, width: width, name: name, out: out, outputPublication: nil, beforePublish: beforePublish, publishOutput: { try $0.publish() })
    }

    func still(project: String, at: Double, comp: String? = nil, width: Int? = nil, name: String = "frame.png", out: String? = nil, outputPublication: NativeExportOutput?, beforePublish: @escaping @Sendable () async throws -> Void, publishOutput: @escaping @Sendable (NativeExportOutput) async throws -> URL) async throws -> URL {
        let output = try safeOutput(out ?? ".reel/frames/" + ProjectFolder.cleanFileName(name))
        guard output.path.hasPrefix(folder.dotDir.appendingPathComponent("frames").path + "/") else { throw ReelRenderingError("still outputs must stay under .reel/frames/") }
        let sources = try NativeExportSources.capture(project: project, folder: folder)
        let publication = try outputPublication ?? NativeExportOutput(folder: folder, destination: output)
        guard publication.destination == output else { throw ReelRenderingError("the accepted still output changed") }
        defer { publication.cleanup() }
        releaseCaches()
        let frame = try await render(project: project, at: at, comp: comp, width: width)
        try Task.checkCancellation()
        try writeImage(frame.cgImage(), to: publication.part, type: UTType.png.identifier)
        try await beforePublish()
        try sources.validate(folder: folder)
        return try await publishOutput(publication)
    }

    public func export(project: String, spec: ReelNativeExportSpec, audioURL: URL? = nil, progress: @escaping @Sendable (Double) -> Void = { _ in }) async throws -> URL {
        try await export(project: project, spec: spec, audioURL: audioURL, outputPublication: nil, beforePublish: {}, publishOutput: { try $0.publish() }, progress: progress)
    }

    func export(project: String, spec: ReelNativeExportSpec, audioURL: URL? = nil, outputPublication: NativeExportOutput?, beforePublish: @escaping @Sendable () async throws -> Void, publishOutput: @escaping @Sendable (NativeExportOutput) async throws -> URL, progress: @escaping @Sendable (Double) -> Void = { _ in }) async throws -> URL {
        let p = try JSON.parse(project) as? [String: Any] ?? [:]
        let b = try JSON.parse(spec.body) as? [String: Any] ?? [:]
        let range = b.object("range").isEmpty ? p.object("range") : b.object("range")
        let from = b.number("from", range.number("in")), to = b.number("to", range.number("out", try core.duration(project: project)))
        let fps = b.number("fps", p.number("fps", 30))
        guard from.isFinite && to.isFinite && from >= 0 && to > from && to - from <= 3600 && fps.isFinite && fps > 0 && fps <= 240 else { throw ReelRenderingError("invalid export range or frame rate") }
        let rawFrames = ((to - from) * fps).rounded()
        guard rawFrames.isFinite && rawFrames >= 0 && rawFrames <= 864_000 else { throw ReelRenderingError("invalid export range or frame rate") }
        let frames = max(1, Int(rawFrames))
        var paths = Set<String>()
        if !b.string("preset", "h264-high").hasPrefix("audio-"), projectHasLUT(p) {
            if frames <= 240 {
                for i in 0..<frames {
                    try Task.checkCancellation()
                    let plan = try JSON.parse(core.framePlan(project: project, at: from + Double(i) / fps)) as? [String: Any] ?? [:]
                    paths.formUnion(lutPaths(plan))
                }
            } else {
                paths.formUnion(activeRangeLUTPaths(p, from: from, to: to))
                for index in Set([0, frames - 1]) {
                    try Task.checkCancellation()
                    let plan = try JSON.parse(core.framePlan(project: project, at: from + Double(index) / fps)) as? [String: Any] ?? [:]
                    paths.formUnion(lutPaths(plan))
                }
            }
        }
        releaseCaches()
        let snapshot = try captureLUTSnapshot(paths: paths)
        return try await NativeLUTContext.$snapshot.withValue(snapshot) {
            try await exportCapturedLUTs(project: project, spec: spec, audioURL: audioURL, outputPublication: outputPublication, beforePublish: beforePublish, publishOutput: publishOutput, progress: progress, snapshot: snapshot)
        }
    }

    private func exportCapturedLUTs(project: String, spec: ReelNativeExportSpec, audioURL: URL?, outputPublication: NativeExportOutput?, beforePublish: @escaping @Sendable () async throws -> Void, publishOutput: @escaping @Sendable (NativeExportOutput) async throws -> URL, progress: @escaping @Sendable (Double) -> Void, snapshot: NativeLUTSnapshot) async throws -> URL {
        let b = try JSON.parse(spec.body) as? [String: Any] ?? [:], p = try JSON.parse(project) as? [String: Any] ?? [:]
        let preset = b.string("preset", "h264-high"), range = b.object("range").isEmpty ? p.object("range") : b.object("range")
        let from = b.number("from", range.number("in")), to = b.number("to", range.number("out", try core.duration(project: project)))
        let fps = b.number("fps", p.number("fps", 30)), width = b.int("width", p.int("width", 1920))
        guard from.isFinite && to.isFinite && from >= 0 && to > from && to - from <= 3600 && fps.isFinite && fps > 0 && fps <= 240 && width >= 2 && width <= 8192 else { throw ReelRenderingError("invalid export range, frame rate or width") }
        let hdr = try NativeHDR.transfer(b)
        let hdrPeak = b.number("maxLuminance", 1000)
        if hdr != nil {
            guard hdrPeak.isFinite, hdrPeak >= 100, hdrPeak <= 10000 else { throw ReelRenderingError("Invalid HDR mastering luminance") }
        }
        let hdrMaximum = hdr == nil ? 1 : NativeHDR.relativeMaximum(nits: hdrPeak, context: hdrContext)
        if hdr != nil && preset != "hevc" && !preset.hasPrefix("prores-") { throw ReelRenderingError("HDR export requires HEVC or Apple ProRes") }
        let ext: String
        switch preset {
        case "h264-high", "h264-web", "h264-fast", "hevc": ext = "mp4"
        case "prores-422", "prores-422hq", "prores-4444": ext = "mov"
        case "gif": ext = "gif"
        case "png-seq": ext = "frames"
        case "audio-wav": ext = "wav"
        case "audio-m4a": ext = "m4a"
        default: throw ReelRenderingError("unknown native export preset \(preset)")
        }
        let base = (ProjectFolder.cleanFileName(b.string("name", p.string("name", "reel"))) as NSString).deletingPathExtension
        let rendersURL = try folder.output(folder.rendersDir.path)
        try FileManager.default.createDirectory(at: rendersURL, withIntermediateDirectories: true)
        let output = try safeOutput(b.string("out", "renders/\(base).\(ext)"))
        guard output.path.hasPrefix(folder.rendersDir.path + "/") else { throw ReelRenderingError("export outputs must stay under renders/") }
        // Pre-flight disk-space check so large exports fail immediately instead of exhausting disk mid-render.
        let dur = max(0, to - from)
        let estHeight = max(2, Int((Double(width) * p.number("height", 1080) / max(1, p.number("width", 1920))).rounded()))
        let neededBytes = Self.estimatedExportBytes(preset: preset, width: width, height: estHeight, fps: fps, duration: dur)
        if let values = try? rendersURL.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]),
           let available = values.volumeAvailableCapacityForImportantUsage,
           available > 0 && Int64(neededBytes) > available {
            let needMB = max(1, neededBytes / (1024 * 1024))
            let freeMB = max(0, Int(available / (1024 * 1024)))
            throw ReelRenderingError("Not enough free disk space for this export (estimated \(needMB) MB needed, \(freeMB) MB available).")
        }
        let publication = try outputPublication ?? NativeExportOutput(folder: folder, destination: output)
        guard publication.destination == output else { throw ReelRenderingError("the accepted export output changed") }
        defer { publication.cleanup() }
        let sources = try NativeExportSources.capture(project: project, folder: folder)
        let part = publication.part
        let rawFrames = ((to - from) * fps).rounded()
        guard rawFrames.isFinite && rawFrames >= 0 && rawFrames <= 864_000 else { throw ReelRenderingError("invalid export range or frame rate") }
        let frames = max(1, Int(rawFrames))
        if preset == "png-seq" {
            try FileManager.default.createDirectory(at: folder.output(part.path), withIntermediateDirectories: true)
            for i in 0..<frames {
                try Task.checkCancellation()
                let frame = try await render(project: project, at: from + Double(i) / fps, width: width)
                try autoreleasepool {
                    try writeImage(frame.cgImage(), to: part.appendingPathComponent(String(format: "frame_%05d.png", i + 1)), type: UTType.png.identifier)
                }
                progress(Double(i + 1) / Double(frames))
            }
        } else if preset == "gif" {
            guard let destination = CGImageDestinationCreateWithURL(try folder.output(part.path) as CFURL, UTType.gif.identifier as CFString, frames, nil) else { throw ReelRenderingError("could not create GIF") }
            CGImageDestinationSetProperties(destination, [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFLoopCount: 0]] as CFDictionary)
            for i in 0..<frames {
                try Task.checkCancellation()
                let frame = try await render(project: project, at: from + Double(i) / fps, width: width)
                try autoreleasepool {
                    CGImageDestinationAddImage(destination, try frame.cgImage(), [kCGImagePropertyGIFDictionary: [kCGImagePropertyGIFDelayTime: 1 / fps, kCGImagePropertyGIFUnclampedDelayTime: 1 / fps]] as CFDictionary)
                }
                progress(Double(i + 1) / Double(frames))
            }
            _ = try folder.output(part.path)
            guard CGImageDestinationFinalize(destination) else { throw ReelRenderingError("could not finish GIF") }
        } else {
            let audio = try audioURL.map { try folder.resolve($0.path) }
            let audioOnly = preset.hasPrefix("audio-")
            if audioOnly && audio == nil { throw ReelRenderingError("audio export requires the native mixed audio file") }
            let writer = try AVAssetWriter(outputURL: folder.output(part.path), fileType: audioOnly ? (preset == "audio-wav" ? .wav : .m4a) : ext == "mov" ? .mov : .mp4)
            var video: AVAssetWriterInput?, adaptor: AVAssetWriterInputPixelBufferAdaptor?, exportHeight: Int?
            if !audioOnly {
                let codec: AVVideoCodecType = preset == "hevc" ? .hevc : preset == "prores-422" ? .proRes422 : preset == "prores-422hq" ? .proRes422HQ : preset == "prores-4444" ? .proRes4444 : .h264
                let pWidth = p.number("width", 1920), pHeight = p.number("height", 1080)
                guard pWidth.isFinite, pHeight.isFinite, pWidth > 0, pHeight > 0 else { throw ReelRenderingError("invalid project dimensions") }
                let expectedHeight = Double(width) * pHeight / pWidth
                guard expectedHeight.isFinite, expectedHeight >= 2, expectedHeight <= 8192 else { throw ReelRenderingError("invalid export height") }
                let defaultHeight = max(2, min(8192, Int((expectedHeight / 2).rounded()) * 2))
                let height = b.int("height", defaultHeight)
                guard height >= 2 && height <= 8192 else { throw ReelRenderingError("invalid export height") }
                if b["height"] != nil, abs(Double(height) - expectedHeight) > 1.5 {
                    throw ReelRenderingError("custom export height must match the project aspect ratio")
                }
                exportHeight = height
                var settings: [String: Any] = [AVVideoCodecKey: codec, AVVideoWidthKey: width, AVVideoHeightKey: height, AVVideoColorPropertiesKey: [AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_709_2, AVVideoTransferFunctionKey: AVVideoTransferFunction_ITU_R_709_2, AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_709_2]]
                if !preset.hasPrefix("prores") {
                    let defaultBitrate = min(500_000_000, max(1_000_000, width * height * (preset == "h264-web" ? 4 : 8)))
                    let requestedBitrate = b["bitrate"] != nil ? b.number("bitrate", Double(defaultBitrate)) : Double(defaultBitrate)
                    guard requestedBitrate.isFinite, requestedBitrate >= 100_000, requestedBitrate <= 500_000_000 else {
                        throw ReelRenderingError("invalid export bitrate")
                    }
                    let bitrate = Int(requestedBitrate.rounded())
                    settings[AVVideoCompressionPropertiesKey] = [AVVideoAverageBitRateKey: bitrate, AVVideoExpectedSourceFrameRateKey: fps, AVVideoMaxKeyFrameIntervalKey: max(1, Int((fps * 2).rounded()))]
                }
                if let hdr { settings = try NativeHDR.settings(settings, transfer: hdr, body: b) }
                guard writer.canApply(outputSettings: settings, forMediaType: .video) else { throw ReelRenderingError("\(preset) encoding is unavailable on this device") }
                let input = AVAssetWriterInput(mediaType: .video, outputSettings: settings); input.expectsMediaDataInRealTime = false
                guard writer.canAdd(input) else { throw ReelRenderingError("could not add native video encoder") }; writer.add(input); video = input
                adaptor = AVAssetWriterInputPixelBufferAdaptor(assetWriterInput: input, sourcePixelBufferAttributes: [kCVPixelBufferPixelFormatTypeKey as String: hdr == nil ? kCVPixelFormatType_32BGRA : preset == "prores-4444" ? kCVPixelFormatType_64RGBAHalf : kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange, kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height, kCVPixelBufferMetalCompatibilityKey as String: true])
            }
            var audioInput: AVAssetWriterInput?
            if audio != nil {
                let pcm = preset.hasPrefix("prores") || preset == "audio-wav"
                let settings: [String: Any] = pcm ? [AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 48000, AVNumberOfChannelsKey: 2, AVLinearPCMBitDepthKey: 24, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false, AVLinearPCMIsNonInterleaved: false] : [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 48000, AVNumberOfChannelsKey: 2, AVEncoderBitRateKey: 256000]
                guard writer.canApply(outputSettings: settings, forMediaType: .audio) else { throw ReelRenderingError("native audio encoder is unavailable") }
                let input = AVAssetWriterInput(mediaType: .audio, outputSettings: settings); input.expectsMediaDataInRealTime = false
                guard writer.canAdd(input) else { throw ReelRenderingError("could not add native audio encoder") }; writer.add(input); audioInput = input
            }
            let exportDurationTime: CMTime
            if audioOnly {
                let rawSamples = ceil((to - from) * 48000)
                guard rawSamples.isFinite, rawSamples >= 1, rawSamples <= Double(Int64.max / 4) else { throw ReelRenderingError("invalid export range") }
                exportDurationTime = CMTime(value: Int64(rawSamples), timescale: 48000)
            } else {
                exportDurationTime = CMTime(seconds: Double(frames) / fps, preferredTimescale: 600000)
            }
            guard writer.startWriting() else { throw writer.error ?? ReelRenderingError("could not start native export") }
            writer.startSession(atSourceTime: .zero)
            do {
                try await withThrowingTaskGroup(of: Void.self) { group in
                    let audioFailure = NativeExportFailureLatch()
                    if let audio, let audioInput {
                        let audioProgress: (@Sendable (Double) -> Void)? = audioOnly ? progress : nil
                        let target = NativeAudioWriterTarget(input: audioInput, writer: writer)
                        group.addTask {
                            do {
                                try await appendNativeAudio(audio, to: target.input, writer: target.writer, duration: exportDurationTime, progress: audioProgress)
                            } catch {
                                audioFailure.record(error)
                                throw error
                            }
                        }
                    }
                    if let video, let adaptor {
                        for i in 0..<frames {
                            try Task.checkCancellation()
                            if let audioError = audioFailure.error { throw audioError }
                            let frame = try await hdr == nil ? render(project: project, at: from + Double(i) / fps, width: width, height: exportHeight) : renderHDR(project: project, at: from + Double(i) / fps, width: width, height: exportHeight)
                            guard frame.height == (adaptor.sourcePixelBufferAttributes?[kCVPixelBufferHeightKey as String] as? Int) else { throw ReelRenderingError("custom export height must match the project aspect ratio") }
                            while !video.isReadyForMoreMediaData {
                                try Task.checkCancellation()
                                if let audioError = audioFailure.error { throw audioError }
                                if writer.status != .writing { throw audioFailure.error ?? writer.error ?? ReelRenderingError("native video encoder failed") }
                                try await Task.sleep(nanoseconds: 1_000_000)
                            }
                            if let audioError = audioFailure.error { throw audioError }
                            try autoreleasepool {
                                let buffer = try hdr.map { try NativeHDR.encode(frame.pixelBuffer, transfer: $0, maximum: hdrMaximum, context: hdrContext, alpha: preset == "prores-4444", pool: adaptor.pixelBufferPool) } ?? frame.pixelBuffer
                                guard adaptor.append(buffer, withPresentationTime: CMTime(seconds: Double(i) / fps, preferredTimescale: 600000)) else { throw audioFailure.error ?? writer.error ?? ReelRenderingError("native encoder rejected frame \(i)") }
                            }
                            progress(Double(i + 1) / Double(frames))
                        }
                        video.markAsFinished()
                    }
                    try await group.waitForAll()
                }
                writer.endSession(atSourceTime: exportDurationTime)
                _ = try folder.output(part.path)
                // A task cancelled before this point runs onCancel first, and finishWriting on a
                // cancelled writer raises an Objective-C exception that ends the app.
                let finish = NativeWriterFinishGate { writer.cancelWriting() }
                try await withTaskCancellationHandler {
                    guard finish.begin() else { throw CancellationError() }
                    await writer.finishWriting()
                    try Task.checkCancellation()
                } onCancel: { finish.cancel() }
                guard writer.status == .completed else { throw writer.error ?? ReelRenderingError("native export did not finish") }
            } catch { if writer.status == .writing { writer.cancelWriting() }; throw error }
        }
        try Task.checkCancellation()
        try validateLUTSnapshot(snapshot)
        try await beforePublish()
        try sources.validate(folder: folder)
        return try await publishOutput(publication)
    }

    func writeImage(_ image: CGImage, to url: URL, type: String) throws {
        let checked = try folder.output(url.path)
        guard let destination = CGImageDestinationCreateWithURL(checked as CFURL, type as CFString, 1, nil) else { throw ReelRenderingError("could not create image output") }
        CGImageDestinationAddImage(destination, image, nil)
        guard CGImageDestinationFinalize(destination) else { throw ReelRenderingError("could not finish image output") }
    }

    func safeOutput(_ path: String) throws -> URL {
        try folder.output(path)
    }

    static func estimatedExportBytes(preset: String, width: Int, height: Int, fps: Double, duration: Double) -> Int {
        let dur = max(0, duration)
        let frames = max(1, Int((dur * fps).rounded()))
        let scale = Double(width * height) * fps / (1920.0 * 1080.0 * 30.0)
        let margin = 16 * 1024 * 1024
        let outBytes: Double
        switch preset {
        case "h264-high": outBytes = (25_000_000 * scale + 320_000) * dur / 8
        case "h264-web": outBytes = (12_000_000 * scale + 192_000) * dur / 8
        case "h264-fast": outBytes = (20_000_000 * scale + 256_000) * dur / 8
        case "hevc": outBytes = (16_000_000 * scale + 256_000) * dur / 8
        case "prores-422": outBytes = (147_000_000 * scale + 2_304_000) * dur / 8
        case "prores-422hq": outBytes = (220_000_000 * scale + 2_304_000) * dur / 8
        case "prores-4444": outBytes = (330_000_000 * scale + 2_304_000) * dur / 8
        case "gif": outBytes = Double(width * height) * 0.25 * Double(frames)
        case "png-seq": outBytes = Double(width * height) * 2.5 * Double(frames)
        case "audio-wav": outBytes = dur * 48000 * 2 * 3
        case "audio-m4a": outBytes = dur * 256_000 / 8
        default: outBytes = (25_000_000 * scale + 256_000) * dur / 8
        }
        return Int(min(Double(Int.max / 2), outBytes.rounded(.up))) + margin
    }
}

/// Orders finishWriting against a cancellation that arrives at the same time. Whichever comes
/// first wins: cancel before begin cancels the writer and begin returns false; cancel after
/// begin leaves the writer to finish, and the caller's cancellation check throws afterwards.
final class NativeWriterFinishGate: @unchecked Sendable {
    private let lock = NSLock()
    private var cancelled = false
    private var finishing = false
    private let cancelWriter: () -> Void

    init(cancelWriter: @escaping () -> Void) { self.cancelWriter = cancelWriter }

    func begin() -> Bool {
        lock.withLock {
            guard !cancelled else { return false }
            finishing = true
            return true
        }
    }

    func cancel() {
        let cancelNow = lock.withLock {
            cancelled = true
            return !finishing
        }
        if cancelNow { cancelWriter() }
    }
}

/// Surfaces an audio-muxing failure to the actor-isolated video loop so interleave backpressure
/// cannot block indefinitely waiting for a failed audio input.
private final class NativeExportFailureLatch: @unchecked Sendable {
    private let lock = NSLock()
    private var failure: Error?

    func record(_ error: Error) {
        lock.withLock {
            if failure == nil { failure = error }
        }
    }

    var error: Error? { lock.withLock { failure } }
}

/// Transfers an audio writer input and status handle into the audio muxing task; AVAssetWriter
/// coordinates concurrent feeding of separate video and audio inputs internally.
private struct NativeAudioWriterTarget: @unchecked Sendable {
    let input: AVAssetWriterInput
    let writer: AVAssetWriter
}

private func appendNativeAudio(_ url: URL, to input: AVAssetWriterInput, writer: AVAssetWriter, duration: CMTime, progress: (@Sendable (Double) -> Void)? = nil) async throws {
    let asset = AVURLAsset(url: url)
    guard let track = try await asset.loadTracks(withMediaType: .audio).first else { throw ReelRenderingError("mixed audio file has no audio track") }
    let reader = try AVAssetReader(asset: asset), output = AVAssetReaderTrackOutput(track: track, outputSettings: [AVFormatIDKey: kAudioFormatLinearPCM, AVLinearPCMBitDepthKey: 32, AVLinearPCMIsFloatKey: true, AVLinearPCMIsNonInterleaved: false])
    reader.timeRange = CMTimeRange(start: .zero, duration: duration); reader.add(output)
    guard reader.startReading() else { throw reader.error ?? ReelRenderingError("could not read mixed audio") }
    defer { reader.cancelReading() }
    let durationSeconds = duration.seconds
    while let sample = output.copyNextSampleBuffer() {
        try Task.checkCancellation()
        while !input.isReadyForMoreMediaData { try Task.checkCancellation(); if writer.status != .writing { throw writer.error ?? ReelRenderingError("native audio encoder failed") }; try await Task.sleep(nanoseconds: 1_000_000) }
        guard input.append(sample) else { throw writer.error ?? ReelRenderingError("native encoder rejected mixed audio") }
        if let progress, durationSeconds.isFinite, durationSeconds > 0 {
            let pts = CMSampleBufferGetPresentationTimeStamp(sample)
            if pts.isNumeric, pts.seconds.isFinite {
                let sampleEnd = pts.seconds + CMSampleBufferGetDuration(sample).seconds
                let position = sampleEnd.isFinite ? sampleEnd : pts.seconds
                progress(min(0.99, max(0, position / durationSeconds)))
            }
        }
    }
    guard reader.status != .failed else { throw reader.error ?? ReelRenderingError("could not finish reading mixed audio") }
    input.markAsFinished()
    progress?(1)
}

private func projectHasLUT(_ value: Any) -> Bool {
    if let object = value as? [String: Any] {
        for (key, item) in object {
            if key == "lut", let path = item as? String, !path.isEmpty { return true }
            if projectHasLUT(item) { return true }
        }
    } else if let array = value as? [Any] {
        for item in array { if projectHasLUT(item) { return true } }
    }
    return false
}

private func activeRangeLUTPaths(_ project: [String: Any], from: Double, to: Double) -> Set<String> {
    var paths = Set<String>()
    let comps = project["comps"] as? [String: Any] ?? [:]
    let rootFPS = max(1, project.number("fps", 30))
    var activeComps = Set<String>()
    func addGrade(_ grade: [String: Any]) {
        if let path = grade["lut"] as? String, !path.isEmpty { paths.insert(path) }
    }
    func compLength(_ comp: [String: Any]) -> Double {
        let explicit = comp.number("duration", 0)
        if explicit > 0 { return explicit }
        var end = 0.0
        for track in comp["tracks"] as? [[String: Any]] ?? [] {
            for clip in track["clips"] as? [[String: Any]] ?? [] {
                end = max(end, clip.number("start") + clip.number("dur"))
            }
        }
        return end > 0 ? end : 5
    }
    func inspectClip(_ clip: [String: Any], overlap: (Double, Double)?, trackFPS: Double) {
        guard !clip.isEmpty, clip["enabled"] as? Bool != false, !["null", "audio", "caption"].contains(clip.string("kind")) else { return }
        let nodes = clip.object("nodes"), list = nodes["list"] as? [[String: Any]] ?? []
        if clip.string("kind") == "adjustment" || list.isEmpty { addGrade(clip.object("grade")) }
        else {
            let links = nodes["links"] as? [[String: Any]] ?? []
            let byID = Dictionary(list.compactMap { node -> (String, [String: Any])? in
                let id = node.string("id")
                return id.isEmpty ? nil : (id, node)
            }, uniquingKeysWith: { _, latest in latest })
            var reachable: [[String: Any]] = []
            if let outputID = list.first(where: { $0.string("type") == "output" })?.string("id"), !outputID.isEmpty {
                var visited = Set<String>()
                func visitNode(_ id: String) {
                    guard visited.insert(id).inserted, let node = byID[id] else { return }
                    for link in links where link.string("to") == id {
                        let fromID = link.string("from")
                        if byID[fromID] != nil { visitNode(fromID) }
                    }
                    reachable.append(node)
                }
                visitNode(outputID)
            } else {
                reachable = list
            }
            for node in reachable {
                let type = node.string("type")
                if node["enabled"] as? Bool == false && type != "source" { continue }
                if type == "lut" {
                    if let path = node["lut"] as? String, !path.isEmpty { paths.insert(path) }
                } else if type == "primary" {
                    addGrade(clip.object("grade"))
                } else if ["source", "corrector", "key"].contains(type) {
                    addGrade(node.object("grade"))
                }
            }
        }
        if clip.string("kind") == "comp" {
            let compID = clip.string("comp")
            if !compID.isEmpty, activeComps.insert(compID).inserted, let comp = comps[compID] as? [String: Any] {
                defer { activeComps.remove(compID) }
                let len = compLength(comp)
                let compFPS = max(1, comp.number("fps", trackFPS))
                var innerRange: (Double, Double)? = nil
                if let (t0, t1) = overlap, t1 > t0 {
                    let clipStart = clip.number("start")
                    let rawSpeed = clip.number("speed", 1)
                    let speed = rawSpeed > 0 ? rawSpeed : 1
                    let cIn = clip.number("in", 0)
                    let ct0 = cIn + (t0 - clipStart) * speed
                    let ct1 = cIn + (t1 - clipStart) * speed
                    if clip["reverse"] as? Bool == true {
                        innerRange = (max(0, len - ct1), min(len, len - ct0))
                    } else {
                        innerRange = (max(0, ct0), min(len, ct1))
                    }
                }
                inspectTracks(comp["tracks"] as? [[String: Any]] ?? [], range: innerRange, fps: compFPS)
            }
        }
    }
    func inspectTracks(_ tracks: [[String: Any]], range: (Double, Double)?, fps: Double) {
        let videoTracks = tracks.filter { $0.string("kind", "video") == "video" }
        for track in videoTracks {
            if track["hidden"] as? Bool == true { continue }
            let enabledClips = (track["clips"] as? [[String: Any]] ?? []).filter { $0["enabled"] as? Bool != false }
            for (index, clip) in enabledClips.enumerated() {
                let clipStart = clip.number("start"), clipDur = clip.number("dur"), clipEnd = clipStart + clipDur
                let ownTrans = clip.object("transitionIn").number("dur")
                let activeStart = ownTrans > 0 ? clipStart - ownTrans / 2 : clipStart
                var activeEnd = ownTrans > 0 ? max(clipEnd, clipStart + ownTrans / 2) : clipEnd
                for (otherIndex, other) in enabledClips.enumerated() where otherIndex != index {
                    let trans = other.object("transitionIn").number("dur")
                    if trans > 0, abs(clipEnd - other.number("start")) < 1.5 / fps {
                        activeEnd = max(activeEnd, other.number("start") + trans / 2)
                    }
                }
                var overlap: (Double, Double)? = nil
                if let (startBound, endBound) = range {
                    if activeEnd <= startBound + 1e-4 || activeStart >= endBound - 1e-4 { continue }
                    overlap = (max(startBound, activeStart), min(endBound, activeEnd))
                }
                inspectClip(clip, overlap: overlap, trackFPS: fps)
            }
        }
    }
    inspectTracks(project["tracks"] as? [[String: Any]] ?? [], range: (from, to), fps: rootFPS)
    return paths
}
