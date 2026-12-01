import Foundation
import XCTest
@testable import ReelKit

final class ReviewPromptTests: XCTestCase {
    private let start = Date(timeIntervalSince1970: 1_770_000_000)
    private let day: TimeInterval = 24 * 60 * 60
    private let firstSession = "session-1"
    private let laterSession = "session-2"

    /// Three exports, the first one `age` before `start`, all in `firstSession`.
    private func usedState(age: TimeInterval = 4 * 24 * 60 * 60) -> ReviewPromptState {
        var state = ReviewPromptState()
        for offset in 0..<3 {
            ReviewPromptPolicy.recordSuccessfulExport(&state, now: start - age + TimeInterval(offset), session: firstSession)
        }
        return state
    }

    private func can(_ state: ReviewPromptState, now: Date? = nil, version: String = "1.4.1", session: String? = nil,
                     channel: Bool = true, support: Bool = false) -> Bool {
        ReviewPromptPolicy.canRequest(state: state, now: now ?? start, version: version, session: session ?? laterSession,
                                      channelAvailable: channel, supportPromptActive: support)
    }

    func testFreshInstallNeverAsks() {
        XCTAssertFalse(can(ReviewPromptState()))
    }

    func testNeverAsksInTheSessionOfTheFirstExport() {
        var state = ReviewPromptState()
        for offset in 0..<10 {
            ReviewPromptPolicy.recordSuccessfulExport(&state, now: start + TimeInterval(offset) * day, session: firstSession)
        }
        // A long-lived first session stays ineligible even after many exports and days.
        XCTAssertFalse(can(state, now: start + 30 * day, session: firstSession))
        XCTAssertTrue(can(state, now: start + 30 * day, session: laterSession))
    }

    func testNeedsMinimumExportsAndAge() {
        var state = ReviewPromptState()
        ReviewPromptPolicy.recordSuccessfulExport(&state, now: start - 10 * day, session: firstSession)
        ReviewPromptPolicy.recordSuccessfulExport(&state, now: start - 9 * day, session: firstSession)
        XCTAssertFalse(can(state), "two exports are not enough")
        ReviewPromptPolicy.recordSuccessfulExport(&state, now: start, session: laterSession)
        XCTAssertTrue(can(state))
        XCTAssertEqual(state.successfulExports, 3)
        XCTAssertEqual(state.firstExport, start - 10 * day)
        XCTAssertEqual(state.firstExportSession, firstSession)

        XCTAssertFalse(can(usedState(age: 2 * day)), "first export under three days ago")
        XCTAssertTrue(can(usedState(age: 3 * day)))
    }

    func testCanRequestIsReadOnlyUntilRecordRequestIsCalled() {
        var state = usedState()
        XCTAssertTrue(can(state))
        XCTAssertNil(state.lastRequested)
        XCTAssertNil(state.lastVersion)
        ReviewPromptPolicy.recordRequest(&state, now: start, version: "1.4.1")
        XCTAssertEqual(state.lastVersion, "1.4.1")
        XCTAssertEqual(state.lastRequested, start)
        XCTAssertFalse(can(state, now: start + 200 * day, version: "1.4.1"))
    }

    func testDoesNotFireWhenSupportPromptIsVisibleOrPending() {
        let state = usedState()
        XCTAssertFalse(can(state, support: true))
        XCTAssertTrue(can(state, support: false))
    }

    func testWaits120DaysEvenAcrossVersions() {
        var state = usedState()
        ReviewPromptPolicy.recordRequest(&state, now: start, version: "1.4.1")
        XCTAssertFalse(can(state, now: start + 119 * day, version: "1.4.2"))
        XCTAssertTrue(can(state, now: start + 120 * day, version: "1.4.2"))
    }

    func testUnavailableChannelOrEmptyVersionNeverAsks() {
        let state = usedState()
        XCTAssertFalse(can(state, channel: false))
        XCTAssertFalse(can(state, version: "   "))
    }

    func testSavedStateRoundTripsAndDamagedDataStartsFresh() {
        let state = ReviewPromptState(lastRequested: start, lastVersion: "1.4.1", successfulExports: 4,
                                      firstExport: start - day, firstExportSession: firstSession)
        XCTAssertEqual(ReviewPromptPolicy.decode(ReviewPromptPolicy.encode(state)), state)
        XCTAssertEqual(ReviewPromptPolicy.decode(Data("{".utf8)), ReviewPromptState())
        XCTAssertEqual(ReviewPromptPolicy.decode(nil), ReviewPromptState())
    }

    func testStateSavedBeforeTheExportCountKeepsItsCooldown() throws {
        let legacy = try JSONEncoder().encode(LegacyState(lastRequested: start, lastVersion: "1.4.1"))
        let state = ReviewPromptPolicy.decode(legacy)
        XCTAssertEqual(state.lastRequested, start)
        XCTAssertEqual(state.lastVersion, "1.4.1")
        XCTAssertEqual(state.successfulExports, 0)
        XCTAssertNil(state.firstExport)
        XCTAssertFalse(can(state, now: start + 200 * day, version: "1.5.0"), "existing installs count exports again from zero")
    }

    private struct LegacyState: Encodable {
        var lastRequested: Date?
        var lastVersion: String?
    }
}
