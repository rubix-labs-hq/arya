import Foundation
import XCTest
@testable import ReelKit

final class ReviewPromptTests: XCTestCase {
    private let start = Date(timeIntervalSince1970: 1_770_000_000)
    private let day: TimeInterval = 24 * 60 * 60
    private let first = ReviewPromptSession(id: "session-1")
    private let second = ReviewPromptSession(id: "session-2")

    private func can(_ state: ReviewPromptState, _ trigger: ReviewPromptTrigger, session: ReviewPromptSession? = nil,
                     now: Date? = nil, version: String = "1.4.4", channel: Bool = true, support: Bool = false) -> Bool {
        ReviewPromptPolicy.canRequest(state: state, now: now ?? start, version: version, session: session ?? first,
                                      trigger: trigger, channelAvailable: channel, supportPromptActive: support)
    }

    /// One successful export in `session`.
    private func exported(_ state: ReviewPromptState = ReviewPromptState(), in session: ReviewPromptSession? = nil) -> ReviewPromptState {
        var state = state
        ReviewPromptPolicy.recordSuccessfulExport(&state, now: start, session: (session ?? first).id)
        return state
    }

    /// Meaningful edits in the first session and then the second session.
    private func twoMeaningfulSessions() -> ReviewPromptState {
        var state = ReviewPromptState()
        ReviewPromptPolicy.recordMeaningfulSession(&state, session: first.id)
        ReviewPromptPolicy.recordMeaningfulSession(&state, session: second.id)
        return state
    }

    // MARK: Path (a): a successful export

    func testFirstSessionSuccessfulExportCanAsk() {
        let state = exported()
        XCTAssertEqual(state.successfulExports, 1)
        XCTAssertTrue(can(state, .export))
    }

    func testLaunchNeverAsks() {
        // A fresh launch with nothing done in it has no moment to ask at, on either path.
        XCTAssertFalse(can(ReviewPromptState(), .export))
        XCTAssertFalse(can(ReviewPromptState(), .meaningfulSession))
        // An export from an earlier launch does not make the next launch eligible.
        let earlier = exported(in: first)
        XCTAssertFalse(can(earlier, .export, session: second))
        // Nor does a meaningful edit from an earlier launch.
        var state = ReviewPromptState()
        ReviewPromptPolicy.recordMeaningfulSession(&state, session: first.id)
        XCTAssertFalse(can(state, .meaningfulSession, session: second))
    }

    func testFailedOrCancelledExportNeverAsks() {
        // Failures are never recorded as exports, so there is nothing to ask after.
        var session = first
        ReviewPromptPolicy.exportFinished(&session, succeeded: false)
        XCTAssertFalse(can(ReviewPromptState(), .export, session: session))
        // A failure after an earlier success in the same session blocks both paths until another success.
        let state = exported()
        XCTAssertFalse(can(state, .export, session: session))
        var meaningful = twoMeaningfulSessions()
        var secondFailed = second
        ReviewPromptPolicy.exportFinished(&secondFailed, succeeded: false)
        XCTAssertFalse(can(meaningful, .meaningfulSession, session: secondFailed))
        ReviewPromptPolicy.exportFinished(&secondFailed, succeeded: true)
        XCTAssertTrue(can(meaningful, .meaningfulSession, session: secondFailed))
        meaningful = exported(meaningful, in: secondFailed)
        XCTAssertTrue(can(meaningful, .export, session: secondFailed))
    }

    // MARK: Path (b): a second meaningful session

    func testFirstMeaningfulSessionAloneDoesNotAsk() {
        var state = ReviewPromptState()
        XCTAssertTrue(ReviewPromptPolicy.recordMeaningfulSession(&state, session: first.id))
        XCTAssertFalse(ReviewPromptPolicy.recordMeaningfulSession(&state, session: first.id), "counted once per session")
        XCTAssertEqual(state.meaningfulSessions, 1)
        XCTAssertFalse(can(state, .meaningfulSession))
        // An export in that same first session can still ask.
        state = exported(state)
        XCTAssertTrue(can(state, .export))
    }

    func testSecondMeaningfulSessionAsksOnce() {
        var state = twoMeaningfulSessions()
        XCTAssertEqual(state.meaningfulSessions, 2)
        XCTAssertTrue(can(state, .meaningfulSession, session: second))
        XCTAssertFalse(can(state, .meaningfulSession, session: first), "only the session that was just counted")
        ReviewPromptPolicy.recordRequest(&state, now: start, version: "1.4.4")
        XCTAssertFalse(can(state, .meaningfulSession, session: second))
        // A third meaningful session soon after is still inside the cooldown.
        let third = ReviewPromptSession(id: "session-3")
        ReviewPromptPolicy.recordMeaningfulSession(&state, session: third.id)
        XCTAssertFalse(can(state, .meaningfulSession, session: third, now: start + 10 * day))
        XCTAssertFalse(can(exported(state, in: third), .export, session: third, now: start + 10 * day), "whichever comes first, then neither")
    }

    func testEmptySessionIDIsIgnored() {
        var state = ReviewPromptState()
        XCTAssertFalse(ReviewPromptPolicy.recordMeaningfulSession(&state, session: ""))
        XCTAssertEqual(state.meaningfulSessions, 0)
        XCTAssertFalse(can(exported(in: ReviewPromptSession(id: "")), .export, session: ReviewPromptSession(id: "")))
    }

    // MARK: Paywall

    func testPaywallVisibleSuppresses() {
        var session = first
        ReviewPromptPolicy.paywallOpened(&session)
        XCTAssertFalse(can(exported(), .export, session: session))
        var meaningfulSecond = second
        ReviewPromptPolicy.paywallOpened(&meaningfulSecond)
        XCTAssertFalse(can(twoMeaningfulSessions(), .meaningfulSession, session: meaningfulSecond))
    }

    func testPaywallDismissedThisSessionSuppresses() {
        var session = first
        ReviewPromptPolicy.paywallOpened(&session)
        ReviewPromptPolicy.paywallClosed(&session, purchased: false)
        XCTAssertFalse(session.paywallVisible)
        XCTAssertTrue(session.paywallDismissed)
        XCTAssertFalse(can(exported(), .export, session: session))
        // A new launch starts clean.
        XCTAssertTrue(can(exported(in: second), .export, session: second))
    }

    func testPaywallClosedAfterPurchaseDoesNotSuppress() {
        var session = first
        ReviewPromptPolicy.paywallOpened(&session)
        ReviewPromptPolicy.paywallClosed(&session, purchased: true)
        XCTAssertTrue(can(exported(), .export, session: session))
    }

    // MARK: Safeguards kept from #66

    func testOncePerVersion() {
        var state = exported()
        ReviewPromptPolicy.recordRequest(&state, now: start, version: "1.4.4")
        XCTAssertFalse(can(state, .export, now: start + 200 * day, version: "1.4.4"))
        XCTAssertFalse(can(state, .export, now: start + 200 * day, version: " 1.4.4 "))
        XCTAssertTrue(can(state, .export, now: start + 200 * day, version: "1.4.5"))
    }

    func testWaits120DaysEvenAcrossVersions() {
        var state = exported()
        ReviewPromptPolicy.recordRequest(&state, now: start, version: "1.4.4")
        XCTAssertFalse(can(state, .export, now: start + 119 * day, version: "1.4.5"))
        XCTAssertTrue(can(state, .export, now: start + 120 * day, version: "1.4.5"))
    }

    func testCanRequestIsReadOnlyUntilRecordRequestIsCalled() {
        var state = exported()
        XCTAssertTrue(can(state, .export))
        XCTAssertTrue(can(state, .export))
        XCTAssertNil(state.lastRequested)
        ReviewPromptPolicy.recordRequest(&state, now: start, version: "1.4.4")
        XCTAssertEqual(state.lastRequested, start)
        XCTAssertEqual(state.lastVersion, "1.4.4")
        ReviewPromptPolicy.recordRequest(&state, now: start + day, version: "  ")
        XCTAssertEqual(state.lastRequested, start, "an empty version records nothing")
    }

    func testTipCardVisibleOrPendingSuppresses() {
        XCTAssertFalse(can(exported(), .export, support: true))
        XCTAssertFalse(can(twoMeaningfulSessions(), .meaningfulSession, session: second, support: true))
    }

    func testTestFlightMacAndAutomationNeverAsk() {
        // The app passes channelAvailable false for TestFlight, sandbox, direct-download Mac,
        // Mac App Store and automation launches; the policy then never asks on either path.
        XCTAssertFalse(can(exported(), .export, channel: false))
        XCTAssertFalse(can(twoMeaningfulSessions(), .meaningfulSession, session: second, channel: false))
        XCTAssertFalse(can(exported(), .export, version: "   "))
    }

    // MARK: Saved state

    func testSavedStateRoundTripsAndDamagedDataStartsFresh() {
        let state = ReviewPromptState(lastRequested: start, lastVersion: "1.4.4", successfulExports: 4,
                                      firstExport: start - day, firstExportSession: first.id, lastExportSession: second.id,
                                      meaningfulSessions: 3, lastMeaningfulSession: second.id)
        XCTAssertEqual(ReviewPromptPolicy.decode(ReviewPromptPolicy.encode(state)), state)
        XCTAssertEqual(ReviewPromptPolicy.decode(Data("{".utf8)), ReviewPromptState())
        XCTAssertEqual(ReviewPromptPolicy.decode(nil), ReviewPromptState())
    }

    func testStateSavedBy66BuildsDecodesAndKeepsItsCooldown() throws {
        // Exactly the fields a #66 build saved.
        let saved = try JSONEncoder().encode(State66(lastRequested: start, lastVersion: "1.4.3", successfulExports: 5,
                                                     firstExport: start - 10 * day, firstExportSession: "old"))
        var state = ReviewPromptPolicy.decode(saved)
        XCTAssertEqual(state.lastRequested, start)
        XCTAssertEqual(state.lastVersion, "1.4.3")
        XCTAssertEqual(state.successfulExports, 5)
        XCTAssertEqual(state.firstExportSession, "old")
        XCTAssertNil(state.lastExportSession)
        XCTAssertEqual(state.meaningfulSessions, 0)
        // The old request still holds the 120-day gap for the new paths.
        state = exported(state)
        XCTAssertFalse(can(state, .export, now: start + 30 * day))
        XCTAssertTrue(can(state, .export, now: start + 120 * day))
    }

    func testStateSavedBeforeTheExportCountKeepsItsCooldown() throws {
        let legacy = try JSONEncoder().encode(LegacyState(lastRequested: start, lastVersion: "1.4.1"))
        var state = ReviewPromptPolicy.decode(legacy)
        XCTAssertEqual(state.lastRequested, start)
        XCTAssertEqual(state.successfulExports, 0)
        state = exported(state)
        XCTAssertFalse(can(state, .export, now: start + 100 * day))
    }

    private struct State66: Encodable {
        var lastRequested: Date?
        var lastVersion: String?
        var successfulExports: Int
        var firstExport: Date?
        var firstExportSession: String?
    }

    private struct LegacyState: Encodable {
        var lastRequested: Date?
        var lastVersion: String?
    }
}
