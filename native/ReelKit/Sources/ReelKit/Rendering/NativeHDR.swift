import AVFoundation
import CoreGraphics
import CoreImage
import CoreVideo
import Foundation
import Metal
import VideoToolbox

enum NativeHDR {
    @TaskLocal static var rendering = false
    static let workingSpace = CGColorSpace(name: CGColorSpace.extendedLinearITUR_2020)!

    enum Transfer: String { case pq, hlg
        var av: String { self == .pq ? AVVideoTransferFunction_SMPTE_ST_2084_PQ : AVVideoTransferFunction_ITU_R_2100_HLG }
        var cv: CFString { self == .pq ? kCVImageBufferTransferFunction_SMPTE_ST_2084_PQ : kCVImageBufferTransferFunction_ITU_R_2100_HLG }
        var space: CGColorSpace { CGColorSpace(name: self == .pq ? CGColorSpace.itur_2020_PQ : CGColorSpace.itur_2100_HLG)! }
    }

    static func transfer(_ body: [String: Any]) throws -> Transfer? {
        guard body.flag("hdr") || body["hdr"] is String else { return nil }
        let value = (body["hdr"] as? String ?? body.string("transfer", "pq")).lowercased()
        switch value { case "pq", "hdr10": return .pq; case "hlg": return .hlg; default: throw ReelRenderingError("HDR transfer must be pq, hdr10 or hlg") }
    }

    static func settings(_ original: [String: Any], transfer: Transfer, body: [String: Any]) throws -> [String: Any] {
        var result = original, compression = original[AVVideoCompressionPropertiesKey] as? [String: Any] ?? [:]
        let codec = original[AVVideoCodecKey] as? AVVideoCodecType
        guard codec == .hevc || codec == .proRes422 || codec == .proRes422HQ || codec == .proRes4444 else { throw ReelRenderingError("HDR requires HEVC or Apple ProRes") }
        result[AVVideoColorPropertiesKey] = [AVVideoColorPrimariesKey: AVVideoColorPrimaries_ITU_R_2020, AVVideoTransferFunctionKey: transfer.av, AVVideoYCbCrMatrixKey: AVVideoYCbCrMatrix_ITU_R_2020]
        if codec == .hevc { compression[AVVideoProfileLevelKey] = kVTProfileLevel_HEVC_Main10_AutoLevel }
        let peak = body.number("maxLuminance", 1000), minimum = body.number("minLuminance", 0.005)
        guard peak.isFinite, minimum.isFinite, peak >= 100, peak <= 10000, minimum >= 0, minimum < peak else { throw ReelRenderingError("Invalid HDR mastering luminance") }
        if transfer == .pq {
            var mastering = Data()
            for xy: UInt16 in [8500, 39850, 6550, 2300, 35400, 14600, 15635, 16450] { append(xy, to: &mastering) }
            append(UInt32((peak * 10000).rounded()), to: &mastering); append(UInt32((minimum * 10000).rounded()), to: &mastering)
            var light = Data(); append(UInt16(peak.rounded()), to: &light); append(UInt16(peak.rounded()), to: &light)
            compression[kVTCompressionPropertyKey_MasteringDisplayColorVolume as String] = mastering
            compression[kVTCompressionPropertyKey_ContentLightLevelInfo as String] = light
        }
        result[AVVideoCompressionPropertiesKey] = compression
        return result
    }

    private static func append<T: FixedWidthInteger>(_ value: T, to data: inout Data) {
        var big = value.bigEndian; withUnsafeBytes(of: &big) { data.append(contentsOf: $0) }
    }

    static func tag(_ buffer: CVPixelBuffer) {
        CVBufferSetAttachment(buffer, kCVImageBufferCGColorSpaceKey, workingSpace, .shouldPropagate)
        CVBufferSetAttachment(buffer, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_2020, .shouldPropagate)
        CVBufferSetAttachment(buffer, kCVImageBufferTransferFunctionKey, kCVImageBufferTransferFunction_Linear, .shouldPropagate)
    }

    static func relativeMaximum(nits: Double, context: CIContext) -> Double {
        let power = pow(nits / 10000, 2610.0 / 16384)
        let pq = pow((3424.0 / 4096 + 2413.0 / 128 * power) / (1 + 2392.0 / 128 * power), 2523.0 / 32)
        let color = CGColor(colorSpace: Transfer.pq.space, components: [pq, pq, pq, 1])!
        let image = CIImage(color: CIColor(cgColor: color))
        var values = [Float](repeating: 0, count: 4)
        values.withUnsafeMutableBytes { context.render(image, toBitmap: $0.baseAddress!, rowBytes: 16, bounds: CGRect(x: 0, y: 0, width: 1, height: 1), format: .RGBAf, colorSpace: workingSpace) }
        return Double(values[0])
    }

    static func encode(_ buffer: CVPixelBuffer, transfer: Transfer, maximum: Double, context: CIContext, alpha: Bool = false, pool: CVPixelBufferPool? = nil) throws -> CVPixelBuffer {
        var result: CVPixelBuffer?
        if let pool {
            guard CVPixelBufferPoolCreatePixelBuffer(nil, pool, &result) == kCVReturnSuccess else {
                throw ReelRenderingError("could not allocate ten-bit HDR output")
            }
        } else {
            let attributes: [String: Any] = [kCVPixelBufferMetalCompatibilityKey as String: true, kCVPixelBufferIOSurfacePropertiesKey as String: [:]]
            guard CVPixelBufferCreate(nil, CVPixelBufferGetWidth(buffer), CVPixelBufferGetHeight(buffer), alpha ? kCVPixelFormatType_64RGBAHalf : kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange, attributes as CFDictionary, &result) == kCVReturnSuccess else {
                throw ReelRenderingError("could not allocate ten-bit HDR output")
            }
        }
        guard let result else { throw ReelRenderingError("could not allocate ten-bit HDR output") }
        CVBufferSetAttachment(result, kCVImageBufferColorPrimariesKey, kCVImageBufferColorPrimaries_ITU_R_2020, .shouldPropagate)
        CVBufferSetAttachment(result, kCVImageBufferTransferFunctionKey, transfer.cv, .shouldPropagate)
        CVBufferSetAttachment(result, kCVImageBufferYCbCrMatrixKey, kCVImageBufferYCbCrMatrix_ITU_R_2020, .shouldPropagate)
        CVBufferSetAttachment(result, kCVImageBufferCGColorSpaceKey, transfer.space, .shouldPropagate)
        let image = CIImage(cvPixelBuffer: buffer).applyingFilter("CIColorClamp", parameters: ["inputMinComponents": CIVector(x: 0, y: 0, z: 0, w: 0), "inputMaxComponents": CIVector(x: maximum, y: maximum, z: maximum, w: 1)])
        let destination = CIRenderDestination(pixelBuffer: result); destination.colorSpace = transfer.space
        let task = try context.startTask(toRender: image, from: image.extent, to: destination, at: .zero)
        _ = try task.waitUntilCompleted()
        return result
    }

    static func linear(_ rgba: [Float]) -> [Float] {
        guard rgba.count >= 4 else { return [0, 0, 0, 0] }
        let alpha = rgba[3].isFinite ? max(0, min(1, rgba[3])) : 0
        let components = rgba.prefix(3).map { CGFloat($0.isFinite ? $0 : 0) } + [CGFloat(alpha)]
        guard let color = CGColor(colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!, components: components),
              let converted = color.converted(to: workingSpace, intent: .relativeColorimetric, options: nil)?.components,
              converted.count >= 3 else { return [0, 0, 0, alpha] }
        return converted.prefix(3).map { Float($0) * alpha } + [alpha]
    }

    static func upload(_ image: CIImage, texture: MTLTexture, context: CIContext) throws {
        let bounds = CGRect(x: 0, y: 0, width: texture.width, height: texture.height)
        let topLeft = image.transformed(by: CGAffineTransform(translationX: 0, y: bounds.height).scaledBy(x: 1, y: -1))
        let destination = CIRenderDestination(mtlTexture: texture, commandBuffer: nil); destination.colorSpace = workingSpace
        let task = try context.startTask(toRender: topLeft, from: bounds, to: destination, at: .zero)
        _ = try task.waitUntilCompleted()
    }

    static var shaderSource: String {
        let hdrCurves = """
        if (uCurvesOn == 1) {
              const float d = 8.0 / 255.0;
              float4 s0 = uCurves.sample(reelSampler, float2(1.0 - d, 0.5));
              float4 s1 = uCurves.sample(reelSampler, float2(1.0, 0.5));
              float3 slope = select(max(float3(0.0), (s1.rgb - s0.rgb) / d), float3(1.0), min(s1.rgb, s0.rgb) >= 0.996);
              float3 lo = float3(
                uCurves.sample(reelSampler, float2(clamp(c.r, 0.0, 1.0), 0.5)).r,
                uCurves.sample(reelSampler, float2(clamp(c.g, 0.0, 1.0), 0.5)).g,
                uCurves.sample(reelSampler, float2(clamp(c.b, 0.0, 1.0), 0.5)).b
              );
              c = select(lo, s1.rgb + (c - 1.0) * slope, c > 1.0);
            }
        """
        let hdrLUT = """
        if (uLutOn == 1) {
              float headroom = 1.0;
              float3 lutInput;
              if (uLutSpace == 1) {
                headroom = max(1.0, max(c.r, max(c.g, c.b)));
                lutInput = workingToLut(c / headroom);
              } else if (all(uLutDomainMax > float3(0.0))) {
                float3 ratio = c / uLutDomainMax;
                headroom = max(1.0, max(ratio.r, max(ratio.g, ratio.b)));
                lutInput = c / headroom;
              } else {
                lutInput = c;
              }
              float3 inputCoordinate = clamp((lutInput - uLutDomainMin) / max(uLutDomainMax - uLutDomainMin, float3(1e-5)), 0.0, 1.0);
              float3 lc = (inputCoordinate * (uLutSize - 1.0) + 0.5) / uLutSize;
              float3 lutOutput = uLut.sample(reelSampler, lc).rgb;
              float3 graded = (uLutSpace == 1 ? lutToWorking(lutOutput) : lutOutput) * headroom;
              c = mix(c, graded, uLutMix);
            }
        """
        let hdrScreen = "if (m == 2) { float3 bp = max(b, float3(0.0)), sp = max(s, float3(0.0)); return bp + sp - min(bp, float3(1.0)) * min(sp, float3(1.0)); }"
        let hdrOverlay = "if (m == 4) { float3 bc = clamp(b, 0.0, 1.0), sc = clamp(s, 0.0, 1.0); float3 sdr = mix(2.0 * bc * sc, 1.0 - 2.0 * (1.0 - bc) * (1.0 - sc), step(0.5, bc)); return sdr + max(b - 1.0, float3(0.0)) * (2.0 * sc) + max(s - 1.0, float3(0.0)) * (2.0 * bc); }"
        let hdrSoftLight = "if (m == 5) { float3 bc = clamp(b, 0.0, 1.0), sc = clamp(s, 0.0, 1.0); float3 sdr = mix(2.0 * bc * sc + bc * bc * (1.0 - 2.0 * sc), sqrt(max(bc, float3(0.0))) * (2.0 * sc - 1.0) + 2.0 * bc * (1.0 - sc), step(0.5, sc)); return sdr + max(b - 1.0, float3(0.0)) * (0.5 + sc) + max(s - 1.0, float3(0.0)) * bc; }"
        let hdrColorDodge = "if (m == 9) return min(float3(65504.0), max(b, float3(0.0)) / max(float3(0.001), 1.0 - clamp(s, 0.0, 0.999)));"
        return MetalShaders.source
            .replacingOccurrences(of: "0.2126, 0.7152, 0.0722", with: "0.2627, 0.6780, 0.0593")
            .replacingOccurrences(of: "c = clamp(c, 0.0, 1.0);", with: "c = max(c, float3(0.0));")
            .replacingOccurrences(of: "if (uCurvesOn == 1) c = float3(uCurves.sample(reelSampler, float2(c.r, 0.5)).r, uCurves.sample(reelSampler, float2(c.g, 0.5)).g, uCurves.sample(reelSampler, float2(c.b, 0.5)).b);", with: hdrCurves)
            .replacingOccurrences(of: """
            if (uLutOn == 1) {
                  float3 lutInput = uLutSpace == 1 ? workingToLut(c) : c;
                  float3 inputCoordinate = clamp((lutInput - uLutDomainMin) / (uLutDomainMax - uLutDomainMin), 0.0, 1.0);
                  float3 lc = (inputCoordinate * (uLutSize - 1.0) + 0.5) / uLutSize;
                  float3 lutOutput = uLut.sample(reelSampler, lc).rgb;
                  c = mix(c, uLutSpace == 1 ? lutToWorking(lutOutput) : lutOutput, uLutMix);
                }
            """, with: hdrLUT)
            .replacingOccurrences(of: "if (uInvert == 1) c = 1.0 - c;", with: "if (uInvert == 1) c = max(float3(0.0), 1.0 - c);")
            .replacingOccurrences(of: "return float4(clamp(c, 0.0, 1.0) * a, a);", with: "return float4(max(c, float3(0.0)) * a, a);")
            .replacingOccurrences(of: "return min(float3(1.0), b + s);", with: "return b + s;")
            .replacingOccurrences(of: "if (m == 2) return 1.0 - (1.0 - b) * (1.0 - s);", with: hdrScreen)
            .replacingOccurrences(of: "if (m == 4) return mix(2.0 * b * s, 1.0 - 2.0 * (1.0 - b) * (1.0 - s), step(0.5, b));", with: hdrOverlay)
            .replacingOccurrences(of: "if (m == 5) return mix(2.0 * b * s + b * b * (1.0 - 2.0 * s), sqrt(b) * (2.0 * s - 1.0) + 2.0 * b * (1.0 - s), step(0.5, s));", with: hdrSoftLight)
            .replacingOccurrences(of: "if (m == 9) return min(float3(1.0), b / max(float3(0.001), 1.0 - s));", with: hdrColorDodge)
            .replacingOccurrences(of: "min(float3(1.0), a.rgb + b.rgb * uAmount)", with: "a.rgb + b.rgb * uAmount")
            .replacingOccurrences(of: "clamp(a.rgb + (a.rgb - b.rgb) * uAmount * 2.0, 0.0, a.a)", with: "max(a.rgb + (a.rgb - b.rgb) * uAmount * 2.0, float3(0.0))")
    }
}

final class NativeHDRDecoder {
    let asset: AVURLAsset, track: AVAssetTrack, transform: CGAffineTransform
    let alpha: Bool
    private let sampleReader: NativeVideoSampleReader

    init(asset: AVURLAsset, track: AVAssetTrack, transform: CGAffineTransform, alpha: Bool, trackEnd: Double? = nil, nominalFrameRate: Float = 30) {
        self.asset = asset
        self.track = track
        self.transform = transform
        self.alpha = alpha
        self.sampleReader = NativeVideoSampleReader(
            asset: asset,
            track: track,
            outputSettings: [
                kCVPixelBufferPixelFormatTypeKey as String: alpha ? kCVPixelFormatType_64RGBAHalf : kCVPixelFormatType_420YpCbCr10BiPlanarVideoRange,
                AVVideoAllowWideColorKey: true,
            ],
            trackEnd: trackEnd,
            nominalFrameRate: nominalFrameRate,
            decodeErrorMessage: "could not decode HDR source",
            emptyErrorMessage: { _ in "HDR source has no frame" }
        )
    }

    static func make(url: URL) async throws -> NativeHDRDecoder {
        let asset = AVURLAsset(url: url)
        guard let track = try await asset.loadTracks(withMediaType: .video).first else { throw ReelRenderingError("source has no video track") }
        let timing = try await NativeVideoSampleReader.trackTiming(for: track)
        return try await NativeHDRDecoder(asset: asset, track: track, transform: track.load(.preferredTransform), alpha: track.load(.mediaCharacteristics).contains(.containsAlphaChannel), trackEnd: timing.end, nominalFrameRate: timing.nominalFrameRate)
    }

    func image(at time: Double) throws -> CIImage {
        let buffer = try sampleReader.pixelBuffer(at: time)
        let image = CIImage(cvPixelBuffer: buffer).transformed(by: transform.coreImageDisplay)
        return image.transformed(by: CGAffineTransform(translationX: -image.extent.minX, y: -image.extent.minY))
    }
}

extension ReelMetalRenderer {
    public func renderHDR(project: String, at: Double, comp: String? = nil, width: Int? = nil, height: Int? = nil) async throws -> ReelRenderedFrame {
        try await NativeHDR.$rendering.withValue(true) { try await render(project: project, at: at, comp: comp, width: width, height: height) }
    }

    public func renderHDRPreview(project: String, operations: String, at: Double, comp: String? = nil, width: Int? = nil) async throws -> ReelRenderedFrame {
        try await NativeHDR.$rendering.withValue(true) { try await renderPreview(project: project, operations: operations, at: at, comp: comp, width: width) }
    }

    func hdrPipeline(_ name: String) throws -> MTLComputePipelineState {
        if let pipeline = hdrPipelines[name] { return pipeline }
        let library = try device.makeLibrary(source: NativeHDR.shaderSource, options: nil)
        for field in MetalShaders.fields.keys {
            guard let function = library.makeFunction(name: "reel_\(field)") else { throw ReelRenderingError("missing HDR Metal kernel") }
            hdrPipelines[field] = try device.makeComputePipelineState(function: function)
        }
        guard let pipeline = hdrPipelines[name] else { throw ReelRenderingError("missing HDR Metal kernel \(name)") }
        return pipeline
    }

    func hdrVideo(_ src: String, url: URL, time: Double, maximum: Int, sampling: NativeSourceSampling? = nil) async throws -> MTLTexture {
        let key = mediaCacheKey(src, url: url)
        let decoder: NativeHDRDecoder
        if let cached = hdrDecoders[key] { decoder = cached } else { decoder = try await NativeHDRDecoder.make(url: url); if hdrDecoders.count >= 4 { hdrDecoders.removeAll() }; hdrDecoders[key] = decoder }
        var image = try decoder.image(at: time)
        let requested = try sampling?.maximum(sourceWidth: image.extent.width, sourceHeight: image.extent.height, baseline: maximum) ?? maximum
        let scale = min(1, Double(requested) / max(image.extent.width, image.extent.height))
        if scale < 1 { image = image.transformed(by: CGAffineTransform(scaleX: scale, y: scale)) }
        guard image.extent.width.isFinite, image.extent.height.isFinite,
              image.extent.width > 0, image.extent.height > 0,
              image.extent.width <= 16384, image.extent.height <= 16384 else {
            throw ReelRenderingError("invalid HDR video dimensions")
        }
        let result = try texture(Int(image.extent.width.rounded()), Int(image.extent.height.rounded()))
        try NativeHDR.upload(image, texture: result, context: hdrContext)
        return result
    }
}
