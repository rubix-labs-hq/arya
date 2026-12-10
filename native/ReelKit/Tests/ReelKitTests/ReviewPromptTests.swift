import Foundation
import XCTest
@testable import ReelKit

final class ReviewPromptTests: XCTestCase {
    private let start = Date(timeIntervalSince1970: 1_770_000_000)
    private let days90: TimeInterval = 90 * 24 * 60 * 60

    private func can(_ state: ReviewPromptState, session: String = "second", version: String = "2", at: Date? = nil) -> Bool {
        ReviewPromptPolicy.canRequest(state: state, session: session, now: at ?? start, version: version)
    }

    private func export(_ state: inout ReviewPromptState, session: String, output: String = "renders/movie.mp4") {
        XCTAssertTrue(ReviewPromptPolicy.recordVideoExport(&state, session: session, succeeded: true, output: output))
    }

    private func eligible() -> ReviewPromptState {
        var state = ReviewPromptState()
        export(&state, session: "first")
        export(&state, session: "second", output: "renders/master.MOV")
        return state
    }

    func testFirstLaunchAndRepeatExportsInOneLaunchNeverQualify() {
        var state = ReviewPromptState()
        XCTAssertFalse(can(state, session: "first"))
        export(&state, session: "first")
        XCTAssertFalse(can(state, session: "first"))
        export(&state, session: "first")
        XCTAssertFalse(can(state, session: "first"))
        XCTAssertFalse(can(state), "Launching again without exporting must stay quiet")
    }

    func testTwoVideoExportSessionsQualifyOnlyOnFreshCompletion() {
        let state = eligible()
        XCTAssertTrue(can(state))
        XCTAssertFalse(can(state, session: "third"))
        XCTAssertFalse(can(state, version: "  "))
    }

    func testFailedCancelledAndNonMovieReceiptsDoNotCount() {
        var state = ReviewPromptState()
        export(&state, session: "first")
        let original = state
        for (succeeded, output) in [(false, "failed.mp4"), (false, "cancelled.mov"), (true, ""),
                                    (true, "mix.m4a"), (true, "mix.wav"), (true, "loop.gif"), (true, "sequence.frames")] {
            XCTAssertFalse(ReviewPromptPolicy.recordVideoExport(&state, session: "second", succeeded: succeeded, output: output))
            XCTAssertEqual(state, original)
            XCTAssertFalse(can(state))
        }
    }

    func testOncePerVersionSurvivesRelaunchAndVersionRollback() throws {
        var state = eligible()
        ReviewPromptPolicy.recordRequest(&state, now: start, version: " 2 ")
        state = ReviewPromptPolicy.decode(try JSONEncoder().encode(state))
        XCTAssertFalse(can(state, at: start + days90 * 2))
        ReviewPromptPolicy.recordRequest(&state, now: start + days90, version: "3")
        XCTAssertFalse(can(state, at: start + days90 * 3))
    }

    func testCooldownAcrossVersionsAtExactBoundaryAndAfterClockRollback() {
        var state = eligible()
        ReviewPromptPolicy.recordRequest(&state, now: start, version: "1")
        XCTAssertFalse(can(state, at: start - 1))
        XCTAssertFalse(can(state, at: start + days90 - 1))
        XCTAssertTrue(can(state, at: start + days90))
    }

    func testLegacyLedgerPreservesRequestButDoesNotAssumePriorExportsWereMovies() throws {
        let old = Data(#"{"lastVersion":"1","lastRequested":0,"successfulExports":8,"firstExportSession":"old","meaningfulSessions":3}"#.utf8)
        var state = ReviewPromptPolicy.decode(old)
        XCTAssertEqual(state.lastRequested, Date(timeIntervalSinceReferenceDate: 0))
        XCTAssertEqual(state.requestedVersions, ["1"])
        export(&state, session: "first")
        XCTAssertFalse(can(state, session: "first"))
        export(&state, session: "second")
        XCTAssertTrue(can(state))
        XCTAssertFalse(can(state, version: "1"))
        XCTAssertEqual(ReviewPromptPolicy.decode(nil), .init())
        XCTAssertEqual(ReviewPromptPolicy.decode(Data("{".utf8)), .init())
    }

    func testUnitUITestAutomationAndPreviewLaunchesAreSuppressed() {
        for key in ["XCTestConfigurationFilePath", "XCTestBundlePath", "XCTestSessionIdentifier", "XCInjectBundleInto"] {
            XCTAssertTrue(ReviewPromptPolicy.suppressed(arguments: [], environment: [key: "test"]), key)
        }
        XCTAssertTrue(ReviewPromptPolicy.suppressed(arguments: [], environment: ["XCODE_RUNNING_FOR_PREVIEWS": "1"]))
        for arg in ["--ui-testing", "-XCTestSessionIdentifier", "--automation", "--native-smoke", "--assistant-fixture"] {
            XCTAssertTrue(ReviewPromptPolicy.suppressed(arguments: [arg], environment: [:]), arg)
        }
        XCTAssertFalse(ReviewPromptPolicy.suppressed(arguments: ["Arya"], environment: [:]))
    }
}
