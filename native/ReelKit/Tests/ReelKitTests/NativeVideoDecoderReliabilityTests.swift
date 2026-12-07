import AVFoundation
import CoreGraphics
import CoreImage
import Foundation
import XCTest
@testable import ReelKit

final class NativeVideoDecoderReliabilityTests: XCTestCase {
    private func fill(_ buffer: CVPixelBuffer, r: UInt8, g: UInt8, b: UInt8) {
        CVPixelBufferLockBaseAddress(buffer, [])
        defer { CVPixelBufferUnlockBaseAddress(buffer, []) }
        let width = CVPixelBufferGetWidth(buffer)
        let height = CVPixelBufferGetHeight(buffer)
        let stride = CVPixelBufferGetBytesPerRow(buffer)
        let pixels = CVPixelBufferGetBaseAddress(buffer)!.assumingMemoryBound(to: UInt8.self)
        for y in 0..<height {
            for x in 0..<width {
                let offset = y * stride + x * 4
                pixels[offset] = b
                pixels[offset + 1] = g
                pixels[offset + 2] = r
                pixels[offset + 3] = 255
            }
        }
    }

    private func writeVFRMovie(
        to url: URL,
        frames: [(seconds: Double, rgb: (UInt8, UInt8, UInt8))],
        endSeconds: Double,
        audioDuration: Double? = nil
    ) async throws {
        let width = 64, height = 64
        let writer = try AVAssetWriter(outputURL: url, fileType: .mov)
        let videoInput = AVAssetWriterInput(mediaType: .video, outputSettings: [
            AVVideoCodecKey: AVVideoCodecType.proRes422,
            AVVideoWidthKey: width,
            AVVideoHeightKey: height,
        ])
        videoInput.expectsMediaDataInRealTime = false
        let adaptor = AVAssetWriterInputPixelBufferAdaptor(
            assetWriterInput: videoInput,
            sourcePixelBufferAttributes: [
                kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
                kCVPixelBufferWidthKey as String: width,
                kCVPixelBufferHeightKey as String: height,
                kCVPixelBufferIOSurfacePropertiesKey as String: [:],
            ]
        )
        writer.add(videoInput)

        var audioInput: AVAssetWriterInput?
        if audioDuration != nil {
            let input = AVAssetWriterInput(mediaType: .audio, outputSettings: [
                AVFormatIDKey: kAudioFormatLinearPCM,
                AVSampleRateKey: 48000,
                AVNumberOfChannelsKey: 2,
                AVLinearPCMBitDepthKey: 16,
                AVLinearPCMIsFloatKey: false,
                AVLinearPCMIsBigEndianKey: false,
                AVLinearPCMIsNonInterleaved: false,
            ])
            input.expectsMediaDataInRealTime = false
            writer.add(input)
            audioInput = input
        }

        guard writer.startWriting() else { throw writer.error ?? ReelRenderingError("writer could not start") }
        writer.startSession(atSourceTime: .zero)

        for entry in frames {
            while !videoInput.isReadyForMoreMediaData { try await Task.sleep(nanoseconds: 1_000_000) }
            var raw: CVPixelBuffer?
            CVPixelBufferPoolCreatePixelBuffer(nil, try XCTUnwrap(adaptor.pixelBufferPool), &raw)
            let buffer = try XCTUnwrap(raw)
            fill(buffer, r: entry.rgb.0, g: entry.rgb.1, b: entry.rgb.2)
            XCTAssertTrue(adaptor.append(buffer, withPresentationTime: CMTime(seconds: entry.seconds, preferredTimescale: 600)))
        }
        videoInput.markAsFinished()

        if let audioDuration, let audioInput {
            let sampleRate = 48000
            let totalSamples = Int((audioDuration * Double(sampleRate)).rounded())
            var asbd = AudioStreamBasicDescription(
                mSampleRate: Double(sampleRate),
                mFormatID: kAudioFormatLinearPCM,
                mFormatFlags: kAudioFormatFlagIsSignedInteger | kAudioFormatFlagIsPacked,
                mBytesPerPacket: 4,
                mFramesPerPacket: 1,
                mBytesPerFrame: 4,
                mChannelsPerFrame: 2,
                mBitsPerChannel: 16,
                mReserved: 0
            )
            var format: CMAudioFormatDescription?
            XCTAssertEqual(CMAudioFormatDescriptionCreate(allocator: nil, asbd: &asbd, layoutSize: 0, layout: nil, magicCookieSize: 0, magicCookie: nil, extensions: nil, formatDescriptionOut: &format), noErr)
            let audioFormat = try XCTUnwrap(format)

            var written = 0
            let chunk = 4800
            while written < totalSamples {
                let count = min(chunk, totalSamples - written)
                let byteCount = count * 4
                var block: CMBlockBuffer?
                XCTAssertEqual(CMBlockBufferCreateWithMemoryBlock(allocator: nil, memoryBlock: nil, blockLength: byteCount, blockAllocator: nil, customBlockSource: nil, offsetToData: 0, dataLength: byteCount, flags: 0, blockBufferOut: &block), noErr)
                let blockBuffer = try XCTUnwrap(block)
                XCTAssertEqual(CMBlockBufferFillDataBytes(with: 0, blockBuffer: blockBuffer, offsetIntoDestination: 0, dataLength: byteCount), noErr)
                var sampleBuffer: CMSampleBuffer?
                var timing = CMSampleTimingInfo(
                    duration: CMTime(value: 1, timescale: Int32(sampleRate)),
                    presentationTimeStamp: CMTime(value: Int64(written), timescale: Int32(sampleRate)),
                    decodeTimeStamp: .invalid
                )
                XCTAssertEqual(CMSampleBufferCreate(allocator: nil, dataBuffer: blockBuffer, dataReady: true, makeDataReadyCallback: nil, refcon: nil, formatDescription: audioFormat, sampleCount: count, sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleSizeEntryCount: 0, sampleSizeArray: nil, sampleBufferOut: &sampleBuffer), noErr)
                while !audioInput.isReadyForMoreMediaData { try await Task.sleep(nanoseconds: 1_000_000) }
                XCTAssertTrue(audioInput.append(try XCTUnwrap(sampleBuffer)))
                written += count
            }
            audioInput.markAsFinished()
        }

        writer.endSession(atSourceTime: CMTime(seconds: max(endSeconds, audioDuration ?? 0), preferredTimescale: 600))
        await writer.finishWriting()
        XCTAssertEqual(writer.status, .completed, "writer failed: \(String(describing: writer.error))")
    }

    private func centerRGB(_ image: CGImage) -> (r: UInt8, g: UInt8, b: UInt8) {
        var pixel = [UInt8](repeating: 0, count: 4)
        let context = CGContext(
            data: &pixel,
            width: 1,
            height: 1,
            bitsPerComponent: 8,
            bytesPerRow: 4,
            space: CGColorSpace(name: CGColorSpace.sRGB)!,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        )!
        context.draw(image, in: CGRect(x: -(image.width / 2), y: -(image.height / 2), width: image.width, height: image.height))
        return (pixel[0], pixel[1], pixel[2])
    }

    private func assertRed(_ rgb: (r: UInt8, g: UInt8, b: UInt8), _ label: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertGreaterThan(rgb.r, 180, "\(label): expected red, got \(rgb)", file: file, line: line)
        XCTAssertLessThan(rgb.b, 80, "\(label): expected red, got \(rgb)", file: file, line: line)
    }

    private func assertBlue(_ rgb: (r: UInt8, g: UInt8, b: UInt8), _ label: String, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertGreaterThan(rgb.b, 180, "\(label): expected blue, got \(rgb)", file: file, line: line)
        XCTAssertLessThan(rgb.r, 80, "\(label): expected blue, got \(rgb)", file: file, line: line)
    }

    func testVFRGapAndTailDecodeActiveFrameInSDRAndHDR() async throws {
        let dir = try Support.tempFolder("vfr-decoder")
        defer { try? FileManager.default.removeItem(at: dir) }
        let url = dir.appendingPathComponent("vfr.mov")
        // Frame 0 is red at 0.0s, frame 1 is blue at 1.5s, movie ends at 2.2s.
        try await writeVFRMovie(
            to: url,
            frames: [(0.0, (255, 0, 0)), (1.5, (0, 0, 255))],
            endSeconds: 2.2
        )

        let ciContext = CIContext()

        // Cold seek into the middle of the 1.5s VFR gap must return the active red frame, not blue.
        let coldGapSDR = try await NativeVideoDecoder.make(url: url).frame(at: 0.9, maximum: 256)
        assertRed(centerRGB(coldGapSDR), "SDR cold gap seek")
        let coldGapHDR = try await NativeHDRDecoder.make(url: url).image(at: 0.9)
        assertRed(centerRGB(try XCTUnwrap(ciContext.createCGImage(coldGapHDR, from: coldGapHDR.extent, format: .RGBA8, colorSpace: CGColorSpace(name: CGColorSpace.sRGB)))), "HDR cold gap seek")

        // Cold seek past the last frame (tail of clip) must return the last blue frame without throwing.
        let coldTailSDR = try await NativeVideoDecoder.make(url: url).frame(at: 2.0, maximum: 256)
        assertBlue(centerRGB(coldTailSDR), "SDR cold tail seek")
        let coldTailHDR = try await NativeHDRDecoder.make(url: url).image(at: 2.0)
        assertBlue(centerRGB(try XCTUnwrap(ciContext.createCGImage(coldTailHDR, from: coldTailHDR.extent, format: .RGBA8, colorSpace: CGColorSpace(name: CGColorSpace.sRGB)))), "HDR cold tail seek")

        // Reversed playback across tail -> blue -> gap -> red must decode cleanly without throwing.
        let reverseSDR = try await NativeVideoDecoder.make(url: url)
        for t in [2.15, 1.85, 1.55] {
            assertBlue(centerRGB(try reverseSDR.frame(at: t, maximum: 256)), "SDR reverse at \(t)")
        }
        for t in [1.2, 0.5, 0.0] {
            assertRed(centerRGB(try reverseSDR.frame(at: t, maximum: 256)), "SDR reverse at \(t)")
        }

        // Negative and non-finite times clamp safely instead of throwing.
        assertRed(centerRGB(try reverseSDR.frame(at: -0.5, maximum: 256)), "SDR negative time")
        assertRed(centerRGB(try reverseSDR.frame(at: .nan, maximum: 256)), "SDR NaN time")
    }

    func testReversedAndStillExportSucceedWhenAudioExtendsPastVideoTrack() async throws {
        let dir = try Support.tempFolder("audio-tail-export")
        defer { try? FileManager.default.removeItem(at: dir) }
        let folder = ProjectFolder(root: dir)
        try FileManager.default.createDirectory(at: folder.mediaDir, withIntermediateDirectories: true)

        let sourceURL = folder.mediaDir.appendingPathComponent("tail.mov")
        // Video has frames at 0.0s (red) and 0.2s (blue), while audio continues to 1.0s.
        try await writeVFRMovie(
            to: sourceURL,
            frames: [(0.0, (255, 0, 0)), (0.2, (0, 0, 255))],
            endSeconds: 0.4,
            audioDuration: 1.0
        )

        let asset = parse(try await MediaProbe.probe(sourceURL).text)
        let duration = try XCTUnwrap(asset["duration"] as? Double)
        XCTAssertGreaterThan(duration, 0.8)

        let project: [String: Any] = [
            "name": "TailTest",
            "width": 64,
            "height": 64,
            "fps": 10,
            "background": "#000000",
            "assets": ["media/tail.mov": asset],
            "tracks": [[
                "id": "V1",
                "kind": "video",
                "name": "V1",
                "clips": [[
                    "id": "c1",
                    "kind": "video",
                    "src": "media/tail.mov",
                    "start": 0,
                    "dur": duration,
                    "in": 0,
                    "reverse": true,
                ]],
            ]],
        ]
        let projectJSON = JSON(any: project).text
        let renderer = try ReelMetalRenderer(folder: folder, coreScriptURL: Support.core())

        // Still export at the tail (where reversed sourceTime is near 0 or forward is near duration).
        let stillURL = try await renderer.still(project: projectJSON, at: 0.05, width: 64, name: "tail-still.png")
        let stillSource = try XCTUnwrap(CGImageSourceCreateWithURL(stillURL as CFURL, nil))
        let stillImage = try XCTUnwrap(CGImageSourceCreateImageAtIndex(stillSource, 0, nil))
        assertBlue(centerRGB(stillImage), "reversed still near start should show source tail (blue)")

        // Full native H.264 export of the reversed clip with audio longer than video.
        let spec = try ReelNativeExportSpec(body: JSON(any: [
            "preset": "h264-high",
            "width": 64,
            "height": 64,
            "fps": 10,
            "from": 0,
            "to": duration,
            "name": "reversed-tail",
        ]).text)
        let exportURL = try await renderer.export(project: projectJSON, spec: spec)
        let exportedDecoder = try await NativeVideoDecoder.make(url: exportURL)
        assertBlue(centerRGB(try exportedDecoder.frame(at: 0.05, maximum: 256)), "reversed export start should be blue")
        assertRed(centerRGB(try exportedDecoder.frame(at: duration - 0.05, maximum: 256)), "reversed export end should be red")
    }

    func testVideoSampleTimeSanitizesInvalidFPSAndSrcTime() {
        let zeroFPS = ReelMetalRenderer.videoSampleTime(
            clip: ["srcTime": 0.5, "asset": ["fps": 0]],
            view: ["fps": 24]
        )
        XCTAssertTrue(zeroFPS.isFinite)
        XCTAssertEqual(zeroFPS, (floor(0.5 * 24 + 0.001) + 0.5) / 24, accuracy: 1e-9)

        let invalidBoth = ReelMetalRenderer.videoSampleTime(
            clip: ["srcTime": Double.nan, "asset": ["fps": -10]],
            view: ["fps": 0]
        )
        XCTAssertTrue(invalidBoth.isFinite)
        XCTAssertGreaterThan(invalidBoth, 0)
    }
}
