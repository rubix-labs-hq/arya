import AVFoundation
import CoreGraphics
import CoreImage
import Foundation

final class NativeVideoSampleReader {
    let asset: AVURLAsset
    let track: AVAssetTrack
    let outputSettings: [String: Any]
    let trackEnd: Double?
    let frameLookback: Double
    let decodeErrorMessage: String
    let emptyErrorMessage: (Double) -> String
    private var reader: AVAssetReader?
    private var output: AVAssetReaderTrackOutput?
    private var pending: CMSampleBuffer?
    private var last: CMSampleBuffer?
    private var lastPTS = -Double.infinity
    private var requested = -Double.infinity
    private var reachedEOF = false

    init(asset: AVURLAsset, track: AVAssetTrack, outputSettings: [String: Any], trackEnd: Double?, nominalFrameRate: Float,
         decodeErrorMessage: String, emptyErrorMessage: @escaping (Double) -> String) {
        self.asset = asset
        self.track = track
        self.outputSettings = outputSettings
        self.trackEnd = trackEnd
        let nominalDuration = nominalFrameRate.isFinite && nominalFrameRate > 0 ? 2.0 / Double(nominalFrameRate) : 1.0 / 30.0
        self.frameLookback = min(2.0, max(1.0 / 30.0, nominalDuration))
        self.decodeErrorMessage = decodeErrorMessage
        self.emptyErrorMessage = emptyErrorMessage
    }

    static func trackTiming(for track: AVAssetTrack) async throws -> (end: Double?, nominalFrameRate: Float) {
        let (timeRange, rate) = try await track.load(.timeRange, .nominalFrameRate)
        let endTime = CMTimeAdd(timeRange.start, timeRange.duration)
        let end = endTime.isNumeric && endTime.seconds.isFinite && endTime.seconds > 0 ? endTime.seconds : nil
        return (end, rate)
    }

    private func reset() {
        reader?.cancelReading()
        reader = nil
        output = nil
        pending = nil
        last = nil
        lastPTS = -Double.infinity
        requested = -Double.infinity
        reachedEOF = false
    }

    private func samplePTS(_ sample: CMSampleBuffer) -> Double? {
        let pts = CMSampleBufferGetPresentationTimeStamp(sample)
        guard pts.isNumeric, pts.seconds.isFinite else { return nil }
        return pts.seconds
    }

    private func openReader(startingAt start: Double) throws -> (AVAssetReader, AVAssetReaderTrackOutput) {
        let r = try AVAssetReader(asset: asset)
        let o = AVAssetReaderTrackOutput(track: track, outputSettings: outputSettings)
        o.alwaysCopiesSampleData = false
        guard r.canAdd(o) else { throw ReelRenderingError(decodeErrorMessage) }
        r.add(o)
        r.timeRange = CMTimeRange(start: CMTime(seconds: max(0, start), preferredTimescale: 600000), duration: .positiveInfinity)
        guard r.startReading() else { throw r.error ?? ReelRenderingError(decodeErrorMessage) }
        return (r, o)
    }

    func pixelBuffer(at time: Double) throws -> CVPixelBuffer {
        let target = time.isFinite ? max(0, time) : 0
        if let last, let buffer = CMSampleBufferGetImageBuffer(last) {
            if reachedEOF && target >= lastPTS - 1e-6 {
                requested = target
                return buffer
            }
            if target >= lastPTS - 1e-6, let pending, let pendingPTS = samplePTS(pending), pendingPTS >= lastPTS, target < pendingPTS - 1e-6 {
                requested = target
                return buffer
            }
        }

        if let reader, let output, last != nil, target >= requested - 1e-6, target - requested <= 1 {
            requested = target
            while let sample = pending ?? output.copyNextSampleBuffer() {
                pending = nil
                let pts = samplePTS(sample) ?? lastPTS
                if pts > target + 1e-6 {
                    pending = sample
                    break
                }
                last = sample
                lastPTS = pts
            }
            if reader.status == .failed {
                let error = reader.error
                reset()
                throw error ?? ReelRenderingError(decodeErrorMessage)
            }
            if reader.status == .cancelled {
                reset()
                throw CancellationError()
            }
            if pending == nil && reader.status == .completed {
                reachedEOF = true
            }
            guard let last, let buffer = CMSampleBufferGetImageBuffer(last) else {
                let error = reader.error
                reset()
                throw error ?? ReelRenderingError(emptyErrorMessage(time))
            }
            return buffer
        }

        reset()
        let anchor = trackEnd.map { min(target, $0) } ?? target
        var start = max(0, anchor - frameLookback)
        var step = max(1.0, frameLookback * 4)

        while true {
            let (r, o) = try openReader(startingAt: start)
            var found: CMSampleBuffer?
            var foundPTS = -Double.infinity
            var nextPending: CMSampleBuffer?
            var firstAfter: CMSampleBuffer?
            var firstAfterPTS = Double.infinity

            while let sample = o.copyNextSampleBuffer() {
                let pts = samplePTS(sample) ?? 0
                if pts > target + 1e-6 {
                    if found != nil {
                        nextPending = sample
                    } else {
                        firstAfter = sample
                        firstAfterPTS = pts
                    }
                    break
                }
                found = sample
                foundPTS = pts
            }

            if r.status == .failed {
                let error = r.error
                r.cancelReading()
                throw error ?? ReelRenderingError(decodeErrorMessage)
            }
            if r.status == .cancelled {
                r.cancelReading()
                throw CancellationError()
            }

            if let found, let buffer = CMSampleBufferGetImageBuffer(found) {
                reader = r
                output = o
                last = found
                lastPTS = foundPTS
                pending = nextPending
                requested = target
                reachedEOF = nextPending == nil && r.status == .completed
                return buffer
            }

            if start > 0 {
                r.cancelReading()
                start = max(0, start - step)
                step *= 4
                continue
            }

            if let firstAfter, let buffer = CMSampleBufferGetImageBuffer(firstAfter) {
                reader = r
                output = o
                last = firstAfter
                lastPTS = firstAfterPTS
                pending = nil
                requested = target
                reachedEOF = r.status == .completed
                return buffer
            }

            let error = r.error
            r.cancelReading()
            throw error ?? ReelRenderingError(emptyErrorMessage(time))
        }
    }

    deinit { reader?.cancelReading() }
}

final class NativeVideoDecoder {
    let asset: AVURLAsset
    let track: AVAssetTrack
    let transform: CGAffineTransform
    let hasAlpha: Bool
    let needsColorManagement: Bool
    let context: CIContext
    private let sampleReader: NativeVideoSampleReader

    init(asset: AVURLAsset, track: AVAssetTrack, transform: CGAffineTransform, hasAlpha: Bool, needsColorManagement: Bool = false, context: CIContext? = nil, trackEnd: Double? = nil, nominalFrameRate: Float = 30) {
        self.asset = asset
        self.track = track
        self.transform = transform
        self.hasAlpha = hasAlpha
        self.needsColorManagement = needsColorManagement
        self.context = context ?? CIContext(options: [.cacheIntermediates: false])
        let pixelFormat: OSType
        if hasAlpha {
            pixelFormat = needsColorManagement ? kCVPixelFormatType_64RGBAHalf : kCVPixelFormatType_32BGRA
        } else {
            pixelFormat = needsColorManagement ? kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange : kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
        }
        var outputSettings: [String: Any] = [
            kCVPixelBufferPixelFormatTypeKey as String: pixelFormat,
            kCVPixelBufferMetalCompatibilityKey as String: true,
            kCVPixelBufferIOSurfacePropertiesKey as String: [:],
        ]
        if needsColorManagement {
            outputSettings[AVVideoAllowWideColorKey] = true
        }
        self.sampleReader = NativeVideoSampleReader(
            asset: asset,
            track: track,
            outputSettings: outputSettings,
            trackEnd: trackEnd,
            nominalFrameRate: nominalFrameRate,
            decodeErrorMessage: "could not decode video",
            emptyErrorMessage: { "video has no frame at \($0)" }
        )
    }

    static func make(url: URL, context: CIContext? = nil) async throws -> NativeVideoDecoder {
        let asset = AVURLAsset(url: url)
        guard let track = try await asset.loadTracks(withMediaType: .video).first else { throw ReelRenderingError("source has no video track: \(url.lastPathComponent)") }
        let formats = try await track.load(.formatDescriptions)
        let alpha = formats.contains { (CMFormatDescriptionGetExtension($0, extensionKey: kCMFormatDescriptionExtension_ContainsAlphaChannel) as? Bool) == true || CMFormatDescriptionGetMediaSubType($0) == kCMVideoCodecType_AppleProRes4444 || CMFormatDescriptionGetMediaSubType($0) == kCMVideoCodecType_AppleProRes4444XQ }
        let needsColorManagement = formats.contains { format in
            let transfer = CMFormatDescriptionGetExtension(format, extensionKey: kCMFormatDescriptionExtension_TransferFunction) as? String
            let primaries = CMFormatDescriptionGetExtension(format, extensionKey: kCMFormatDescriptionExtension_ColorPrimaries) as? String
            return transfer == (kCMFormatDescriptionTransferFunction_SMPTE_ST_2084_PQ as String)
                || transfer == (kCMFormatDescriptionTransferFunction_ITU_R_2100_HLG as String)
                || primaries == (kCMFormatDescriptionColorPrimaries_ITU_R_2020 as String)
        }
        let timing = try await NativeVideoSampleReader.trackTiming(for: track)
        return try await NativeVideoDecoder(asset: asset, track: track, transform: track.load(.preferredTransform), hasAlpha: alpha, needsColorManagement: needsColorManagement, context: context, trackEnd: timing.end, nominalFrameRate: timing.nominalFrameRate)
    }

    func buffer(at time: Double) throws -> CVPixelBuffer {
        try sampleReader.pixelBuffer(at: time)
    }

    func frame(at time: Double, maximum: Int, sampling: NativeSourceSampling? = nil) throws -> CGImage {
        var image = CIImage(cvPixelBuffer: try buffer(at: time)).transformed(by: transform.coreImageDisplay)
        image = image.transformed(by: CGAffineTransform(translationX: -image.extent.minX, y: -image.extent.minY))
        let requested = try sampling?.maximum(sourceWidth: image.extent.width, sourceHeight: image.extent.height, baseline: maximum) ?? maximum
        let scale = min(1, Double(requested) / max(image.extent.width, image.extent.height))
        if scale < 1 { image = image.transformed(by: CGAffineTransform(scaleX: scale, y: scale)) }
        guard let result = context.createCGImage(image, from: image.extent, format: .RGBA8, colorSpace: CGColorSpace(name: CGColorSpace.sRGB)) else { throw ReelRenderingError("could not read decoded frame") }
        return result
    }
}

extension CGAffineTransform {
    /// A track's `preferredTransform` assumes y grows downward; Core Image's y grows upward.
    /// Applying it unchanged turns 90 and 270 degree clips the wrong way, so the clip lands
    /// upside down. Mirroring y on both sides gives the same rotation in Core Image space.
    /// Callers move the result back to the origin, so the translation is dropped.
    var coreImageDisplay: CGAffineTransform { CGAffineTransform(a: a, b: -b, c: -c, d: d, tx: 0, ty: 0) }
}
