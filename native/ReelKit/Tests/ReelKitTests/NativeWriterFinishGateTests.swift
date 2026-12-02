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
}
