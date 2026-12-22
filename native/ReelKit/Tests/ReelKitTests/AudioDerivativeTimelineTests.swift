import AVFoundation
import Foundation
import XCTest
@testable import ReelKit

final class AudioDerivativeTimelineTests: XCTestCase {
    func testAudioRangePreservesMovieTailForReversedPlayback() async throws {
        let root = try Support.tempFolder("audio-derivative-timeline")
        defer { try? FileManager.default.removeItem(at: root.deletingLastPathComponent()) }
        let folder = ProjectFolder(root: root)
        let audioURL = root.appendingPathComponent("tone.wav")
        let movieURL = root.appendingPathComponent("delayed.mov")
        let rate = 48000
        let signal = (0..<rate).map { Float(0.25 * sin(2 * .pi * 440 * Double($0) / Double(rate))) }
        try NativeAudioProcessing.writeCleanup(.init(channels: [signal], rate: rate), to: audioURL)

        let audioAsset = AVURLAsset(url: audioURL)
        let videoAsset = AVURLAsset(url: Support.fixture("clip.mp4"))
        let audioTracks = try await audioAsset.loadTracks(withMediaType: .audio)
        let videoTracks = try await videoAsset.loadTracks(withMediaType: .video)
        let audioTrack = try XCTUnwrap(audioTracks.first)
        let videoTrack = try XCTUnwrap(videoTracks.first)
        let composition = AVMutableComposition()
        let video = try XCTUnwrap(composition.addMutableTrack(withMediaType: .video, preferredTrackID: kCMPersistentTrackID_Invalid))
        let sound = try XCTUnwrap(composition.addMutableTrack(withMediaType: .audio, preferredTrackID: kCMPersistentTrackID_Invalid))
        let pictureRange = try await videoTrack.load(.timeRange)
        try video.insertTimeRange(CMTimeRange(start: pictureRange.start, duration: CMTime(value: 2, timescale: 1)), of: videoTrack, at: .zero)
        try sound.insertTimeRange(CMTimeRange(start: .zero, duration: CMTime(value: 1, timescale: 1)), of: audioTrack, at: CMTime(value: 1, timescale: 2))
        let exporter = try XCTUnwrap(AVAssetExportSession(asset: composition, presetName: AVAssetExportPresetPassthrough))
        exporter.outputURL = movieURL
        exporter.outputFileType = .mov
        await withCheckedContinuation { continuation in exporter.exportAsynchronously { continuation.resume() } }
        XCTAssertEqual(exporter.status, .completed, exporter.error?.localizedDescription ?? "Fixture export failed")

        // Check the real encoded source before testing the derivative: picture lasts two
        // seconds, and its one-second audio track starts half a second into the movie.
        let original = try await NativeAudioProcessing.decode(movieURL)
        XCTAssertEqual(original.count, rate * 2)
        XCTAssertEqual(original.channels[0][0..<rate / 2].map(abs).max(), 0)
        XCTAssertGreaterThan(original.channels[0][rate / 2..<rate].map(abs).max() ?? 0, 0.1)
        XCTAssertEqual(original.channels[0][rate * 3 / 2..<rate * 2].map(abs).max(), 0)

        let output = try await MediaDerivatives.audioRange(file: movieURL, from: 0, dur: 2,
                                                          cacheDir: folder.cacheDir, projectFolder: folder)
        let derivative = try await NativeAudioProcessing.decode(output)
        XCTAssertEqual(derivative.count, rate * 2, "The requested movie range must retain its silent head and tail")
        // Reversed playback begins with the movie's silent half-second tail.
        XCTAssertEqual(derivative.channels[0].reversed().prefix(rate / 2).map(abs).max() ?? 0, 0,
                       accuracy: 1.0 / 32768, "Reversing the derivative must retain the movie's initial half-second of silence")

        // A range that starts inside the leading silence keeps its own offset.
        let inner = try await NativeAudioProcessing.decode(MediaDerivatives.audioRange(file: movieURL, from: 0.25, dur: 0.5,
                                                                                      cacheDir: folder.cacheDir, projectFolder: folder))
        XCTAssertEqual(inner.count, rate / 2)
        XCTAssertEqual(inner.channels[0][0..<rate / 4].map(abs).max() ?? 1, 0, accuracy: 1.0 / 32768)
        XCTAssertGreaterThan(inner.channels[0][rate / 4..<rate / 2].map(abs).max() ?? 0, 0.1)

        // The waveform and the speech samples use the same reader, so they need the same offset.
        let peaks = try await JSONSerialization.jsonObject(with: Data(MediaDerivatives.peaks(file: movieURL, cacheDir: folder.cacheDir, projectFolder: folder).text.utf8)) as? [String: Any]
        let levels = try XCTUnwrap(peaks?["peaks"] as? [Int])
        XCTAssertEqual(levels.prefix(49).max(), 0, "The waveform must show the silence before the audio track starts")
        XCTAssertGreaterThan(levels[55], 20)
        let speech = try await Transcriber.monoSamples(file: movieURL, rate: 16000, from: 0, duration: 2)
        XCTAssertEqual(speech.prefix(7900).map(abs).max() ?? 1, 0, "Caption times must count from the start of the movie")
        XCTAssertGreaterThan(speech[8100..<9000].map(abs).max() ?? 0, 0.1)
    }
}
