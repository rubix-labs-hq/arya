import Foundation

/// The previous ledger counted audio, image and movie exports together. Keep its request
/// history, but start the two-session movie count with the first confirmed video receipt.
public struct ReviewPromptState: Codable, Equatable, Sendable {
    public var lastRequested: Date?
    public var lastVersion: String?
    public var requestedVersions: Set<String> = []
    public var firstVideoSession: String?
    public var lastVideoSession: String?

    public init() {}

    private enum CodingKeys: String, CodingKey {
        case lastRequested, lastVersion, requestedVersions, firstVideoSession, lastVideoSession
    }

    public init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        lastRequested = try values.decodeIfPresent(Date.self, forKey: .lastRequested)
        lastVersion = try values.decodeIfPresent(String.self, forKey: .lastVersion)
        requestedVersions = try values.decodeIfPresent(Set<String>.self, forKey: .requestedVersions) ?? []
        if let lastVersion { requestedVersions.insert(lastVersion) }
        firstVideoSession = try values.decodeIfPresent(String.self, forKey: .firstVideoSession)
        lastVideoSession = try values.decodeIfPresent(String.self, forKey: .lastVideoSession)
    }
}

public enum ReviewPromptPolicy {
    public static let minimumGap: TimeInterval = 90 * 24 * 60 * 60
    /// Minimum time away before resuming a suspended app starts a new review-prompt session.
    public static let sessionRotationGap: TimeInterval = 4 * 60 * 60

    /// True when resuming at `now` after `lastActive` should start a new review-prompt session:
    /// either at least 4 hours have passed, or a new calendar day has begun. Backwards clock
    /// adjustments never trigger rotation.
    public static func shouldRotateSession(since lastActive: Date, now: Date, calendar: Calendar = .current) -> Bool {
        let elapsed = now.timeIntervalSince(lastActive)
        guard elapsed >= 0 else { return false }
        if elapsed >= sessionRotationGap { return true }
        return calendar.startOfDay(for: now) > calendar.startOfDay(for: lastActive)
    }

    public static func suppressed(arguments: [String], environment: [String: String]) -> Bool {
        environment["XCODE_RUNNING_FOR_PREVIEWS"] == "1"
            || environment.keys.contains { $0.hasPrefix("XCTest") || $0.hasPrefix("XCUI") || $0 == "XCInjectBundleInto" }
            || arguments.contains { $0.hasPrefix("--automation") || $0.hasPrefix("--native-")
                || $0.hasPrefix("--assistant-") || $0 == "--ui-testing" || $0.hasPrefix("-XCTest") }
    }

    /// Called for a user-owned export receipt. Only Arya's finished movie formats qualify.
    @discardableResult
    public static func recordVideoExport(_ state: inout ReviewPromptState, session: String,
                                         succeeded: Bool, output: String) -> Bool {
        guard succeeded, !session.isEmpty,
              ["mp4", "mov"].contains((output as NSString).pathExtension.lowercased()) else { return false }
        if state.firstVideoSession == nil { state.firstVideoSession = session }
        state.lastVideoSession = session
        return true
    }

    public static func canRequest(state: ReviewPromptState, session: String, now: Date, version: String) -> Bool {
        let version = version.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !session.isEmpty, let first = state.firstVideoSession, !first.isEmpty, first != session,
              state.lastVideoSession == session, !version.isEmpty, !state.requestedVersions.contains(version),
              state.lastVersion != version else { return false }
        return state.lastRequested.map { now.timeIntervalSince($0) >= minimumGap } ?? true
    }

    public static func recordRequest(_ state: inout ReviewPromptState, now: Date, version: String) {
        let version = version.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !version.isEmpty else { return }
        state.lastRequested = now
        state.lastVersion = version
        state.requestedVersions.insert(version)
    }

    public static func decode(_ data: Data?) -> ReviewPromptState {
        guard let data, let state = try? JSONDecoder().decode(ReviewPromptState.self, from: data) else { return .init() }
        return state
    }
}

/// Tracks the active session identifier across iOS suspend/resume cycles so long-lived
/// suspended processes rotate to a new session after 4 hours away or on a new calendar day.
public struct ReviewPromptSession: Equatable, Sendable {
    public private(set) var id: String
    public private(set) var lastActive: Date

    public init(id: String = UUID().uuidString, now: Date = Date()) {
        self.id = id
        self.lastActive = now
    }

    /// Record foreground activity or the moment the app resigns active / enters background.
    public mutating func noteActivity(at now: Date = Date()) {
        lastActive = now
    }

    /// Call when the app returns to the foreground. Rotates `id` and returns `true` when at
    /// least `ReviewPromptPolicy.sessionRotationGap` (4 hours) has elapsed or a new calendar
    /// day has begun since `lastActive`.
    @discardableResult
    public mutating func rotateIfNeeded(now: Date = Date(),
                                        calendar: Calendar = .current,
                                        makeID: () -> String = { UUID().uuidString }) -> Bool {
        let rotated = ReviewPromptPolicy.shouldRotateSession(since: lastActive, now: now, calendar: calendar)
        if rotated {
            id = makeID()
        }
        lastActive = now
        return rotated
    }
}
