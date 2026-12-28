import AVFoundation
import Foundation
import XCTest
@testable import ReelKit

final class NLEHardeningTests: XCTestCase {
    private var root: URL!

    override func setUp() {
        super.setUp()
        root = FileManager.default.temporaryDirectory.appendingPathComponent("reel-nle-hardening-\(UUID().uuidString)")
        try? FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
    }

    override func tearDown() {
        if let root { try? FileManager.default.removeItem(at: root) }
        super.tearDown()
    }

    func testEstimatedExportBytesScalesAcrossPresetsAndResolution() {
        let web = ReelMetalRenderer.estimatedExportBytes(preset: "h264-web", width: 1920, height: 1080, fps: 30, duration: 60)
        let prores4k = ReelMetalRenderer.estimatedExportBytes(preset: "prores-4444", width: 3840, height: 2160, fps: 60, duration: 60)
        XCTAssertGreaterThan(web, 16 * 1024 * 1024)
        XCTAssertGreaterThan(prores4k, web * 10)
    }

    func testMetalRendererSupportsGammaCrossBlurDissolveAndGPUClear() async throws {
        let folder = ProjectFolder(root: root)
        let renderer = try ReelMetalRenderer(folder: folder, coreScriptURL: Support.core())
        let project: [String: Any] = [
            "version": 3, "name": "Transitions", "width": 320, "height": 180, "fps": 30, "background": "#000000",
            "tracks": [[
                "id": "V1", "kind": "video", "name": "Video 1",
                "clips": [
                    ["id": "c1", "kind": "color", "color": "#ff0000", "start": 0.0, "dur": 2.0],
                    ["id": "c2", "kind": "color", "color": "#00ff00", "start": 2.0, "dur": 2.0, "transitionIn": ["type": "gammaCross", "dur": 1.0]],
                    ["id": "c3", "kind": "color", "color": "#0000ff", "start": 4.0, "dur": 2.0, "transitionIn": ["type": "blurDissolve", "dur": 1.0]],
                ],
            ]],
            "assets": [:], "markers": [], "comps": [:],
        ]
        let json = JSON(any: project).text
        let gammaFrame = try await renderer.render(project: json, at: 2.0, width: 160)
        XCTAssertEqual(gammaFrame.width, 160)
        // At midpoint of gammaCross between pure red (1,0,0) and pure green (0,1,0),
        // linear-light mixing yields ~0.73 in sRGB (brighter than 0.50 sRGB linear blend).
        let img = try gammaFrame.cgImage()
        var pixel = [UInt8](repeating: 0, count: 4)
        let ctx = CGContext(data: &pixel, width: 1, height: 1, bitsPerComponent: 8, bytesPerRow: 4,
                            space: CGColorSpace(name: CGColorSpace.sRGB)!,
                            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
        ctx.draw(img, in: CGRect(x: -80, y: -45, width: 160, height: 90))
        XCTAssertGreaterThan(Int(pixel[0]), 165, "gammaCross red channel at midpoint should exceed sRGB 128")
        XCTAssertGreaterThan(Int(pixel[1]), 165, "gammaCross green channel at midpoint should exceed sRGB 128")

        let blurFrame = try await renderer.render(project: json, at: 4.0, width: 160)
        XCTAssertEqual(blurFrame.width, 160)
        await renderer.releaseCaches()
    }

    func testNativeAudioMixerDisjointSpansAndAntiAliasedSpeedUp() async throws {
        // Generate a 12-second stereo WAV with a 15 kHz sine wave (which would alias at 2x speed without anti-aliasing).
        let wavURL = root.appendingPathComponent("tone.wav")
        let sampleRate = 48000.0
        let totalFrames = AVAudioFrameCount(12 * 48000)
        let format = AVAudioFormat(standardFormatWithSampleRate: sampleRate, channels: 2)!
        let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: totalFrames)!
        buffer.frameLength = totalFrames
        let left = buffer.floatChannelData![0], right = buffer.floatChannelData![1]
        for i in 0..<Int(totalFrames) {
            let s = Float(0.5 * sin(2.0 * Double.pi * 15000.0 * Double(i) / sampleRate))
            left[i] = s; right[i] = s
        }
        let wavSettings: [String: Any] = [
            AVFormatIDKey: kAudioFormatLinearPCM,
            AVSampleRateKey: sampleRate,
            AVNumberOfChannelsKey: 2,
            AVLinearPCMBitDepthKey: 16,
            AVLinearPCMIsFloatKey: false,
            AVLinearPCMIsBigEndianKey: false,
            AVLinearPCMIsNonInterleaved: false,
        ]
        do {
            let file = try AVAudioFile(forWriting: wavURL, settings: wavSettings)
            try file.write(from: buffer)
        }

        let folder = ProjectFolder(root: root)
        // Two disjoint 0.5 s cuts separated by 10 seconds (0.0..0.5 and 10.5..11.0), played at 2x speed.
        let plan: [String: Any] = [
            "from": 0.0, "to": 1.0, "rate": 48000,
            "buses": [[
                "id": "A1", "gain": 1.0, "pan": 0.0, "chain": [],
                "items": [
                    ["id": "c1", "kind": "leaf", "src": "tone.wav", "from": 0.0, "to": 0.25, "sourceIn": 0.0, "speed": 2.0, "chain": [], "gain": ["from": 0.0, "step": 0.02, "values": [1.0]], "pan": ["from": 0.0, "step": 0.02, "values": [0.0]]],
                    ["id": "c2", "kind": "leaf", "src": "tone.wav", "from": 0.5, "to": 0.75, "sourceIn": 10.5, "speed": 2.0, "chain": [], "gain": ["from": 0.5, "step": 0.02, "values": [1.0]], "pan": ["from": 0.5, "step": 0.02, "values": [0.0]]],
                ],
            ]],
            "master": ["gain": 1.0, "chain": []],
        ]
        let pcm = try await NativeAudioMixer.render(plan: JSON(any: plan), folder: folder)
        XCTAssertEqual(pcm.count, 48000)
        // At 2x speed, a 15 kHz tone maps to 30 kHz (above 24 kHz Nyquist). Windowed-sinc anti-aliasing
        // must strongly attenuate the aliased energy (RMS well below raw 0.354 of unattenuated 0.5 sine).
        var sumSq = 0.0
        for i in 1000..<10000 { sumSq += Double(pcm.channels[0][i]) * Double(pcm.channels[0][i]) }
        let rms = sqrt(sumSq / 9000.0)
        XCTAssertLessThan(rms, 0.12, "windowed-sinc anti-aliasing should attenuate above-Nyquist 15kHz tone at 2x speed (rms=\(rms))")
        // Verify the silent middle section (0.30..0.45 s) stays silent.
        let midPeak = pcm.channels[0][15000..<20000].map { abs($0) }.max() ?? 0
        XCTAssertLessThan(midPeak, 1e-4)

        // Verify estimatedMemoryBytes also coalesces disjoint slices rather than bounding-box (min, max):
        // two 1s cuts 30 minutes apart should stay well under a 64 MB budget.
        let farPlan: [String: Any] = [
            "from": 0.0, "to": 2.0, "rate": 48000,
            "buses": [[
                "id": "A1", "gain": 1.0, "pan": 0.0, "chain": [],
                "items": [
                    ["id": "c1", "kind": "leaf", "src": "tone.wav", "from": 0.0, "to": 1.0, "sourceIn": 0.0, "speed": 1.0, "chain": [], "gain": ["from": 0.0, "step": 0.02, "values": [1.0]], "pan": ["from": 0.0, "step": 0.02, "values": [0.0]]],
                    ["id": "c2", "kind": "leaf", "src": "tone.wav", "from": 1.0, "to": 2.0, "sourceIn": 1800.0, "speed": 1.0, "chain": [], "gain": ["from": 1.0, "step": 0.02, "values": [1.0]], "pan": ["from": 1.0, "step": 0.02, "values": [0.0]]],
                ],
            ]],
            "master": ["gain": 1.0, "chain": []],
        ]
        let bytes = try NativeAudioMixer.estimatedMemoryBytes(plan: JSON(any: farPlan))
        XCTAssertLessThan(bytes, 32 * 1024 * 1024, "disjoint cuts 30 min apart must not estimate 30 min of PCM")
    }
}
