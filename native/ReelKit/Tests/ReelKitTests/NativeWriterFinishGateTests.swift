import Foundation
import XCTest
@testable import ReelKit

/// The native exporter finishes its AVAssetWriter inside a cancellation handler. A task that is
/// already cancelled runs the handler before the operation, and finishWriting on a cancelled
/// writer raises "Cannot call method when status is 4", which ended the app (seen 2026-12-02).
final class NativeWriterFinishGateTests: XCTestCase {
    private final class Log: @unchecked Sendable {
        private let lock = NSLock()
        private var items: [String] = []
        func add(_ item: String) { lock.withLock { items.append(item) } }
        var all: [String] { lock.withLock { items } }
    }

    func testCancelBeforeBeginCancelsTheWriterAndRefusesToFinish() {
        let log = Log()
        let gate = NativeWriterFinishGate { log.add("cancelWriting") }
        gate.cancel()
        XCTAssertFalse(gate.begin())
        XCTAssertEqual(log.all, ["cancelWriting"])
    }

    func testCancelAfterBeginLeavesTheWriterToFinish() {
        let log = Log()
        let gate = NativeWriterFinishGate { log.add("cancelWriting") }
        XCTAssertTrue(gate.begin())
        gate.cancel()
        gate.cancel()
        XCTAssertEqual(log.all, [])
    }

    func testAnAlreadyCancelledTaskNeverStartsFinishing() async {
        let log = Log()
        let task = Task {
            while !Task.isCancelled { await Task.yield() }
            let gate = NativeWriterFinishGate { log.add("cancelWriting") }
            try await withTaskCancellationHandler {
                guard gate.begin() else { throw CancellationError() }
                log.add("finishWriting")
            } onCancel: { gate.cancel() }
        }
        task.cancel()
        do {
            try await task.value
            XCTFail("an already cancelled export must not finish")
        } catch {
            XCTAssertTrue(error is CancellationError)
        }
        XCTAssertEqual(log.all, ["cancelWriting"])
    }

    func testAlreadyCancelledNativeVideoProcessingRenderAndMuxThrowCancellation() async throws {
        let root = try Support.tempFolder("writer-gate-video-proc")
        defer { try? FileManager.default.removeItem(at: root.deletingLastPathComponent()) }
        let source = root.appendingPathComponent("clip.mp4")
        try FileManager.default.copyItem(at: Support.fixture("clip.mp4"), to: source)
        let audio = root.appendingPathComponent("tone.wav")
        let tone = [Float](repeating: 0.1, count: 4800)
        try NativeAudioProcessing.write(.init(channels: [tone, tone], rate: 48000), to: audio)

        let renderTask = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            _ = try await NativeVideoProcessing.render(
                file: source,
                output: root.appendingPathComponent("out.mp4"),
                mode: "denoise",
                spec: .init(duration: 0.2, fps: 10, denoise: .init(quality: "fast", strength: 0))
            )
        }
        do {
            try await renderTask.value
            XCTFail("Already-cancelled render must throw CancellationError")
        } catch {
            XCTAssertTrue(error is CancellationError)
        }

        let muxTask = Task {
            withUnsafeCurrentTask { $0?.cancel() }
            try await NativeVideoProcessing.mux(
                video: source,
                audio: audio,
                to: root.appendingPathComponent("muxed.mp4"),
                duration: 0.1
            )
        }
        do {
            try await muxTask.value
            XCTFail("Already-cancelled mux must throw CancellationError")
        } catch {
            XCTAssertTrue(error is CancellationError)
        }
    }
}
