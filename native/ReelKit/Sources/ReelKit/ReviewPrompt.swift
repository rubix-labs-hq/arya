import Foundation

// BEGIN REVIEW PROMPT
/// Decides when App Store builds may invoke Apple's native in-app rating prompt. Apple applies
/// its own system rate limit (at most 3 requests per 365 days) on top of these guards, and the
/// system prompt is always dismissible. Direct-download Mac builds, TestFlight installs and
/// automation launches never request App Store reviews. Nothing is ever offered for a rating.
///
/// A request can follow one of two moments, whichever comes first:
/// - `.export`: an export the person started finished with a file in this session. This can be
///   the very first session. Failed and cancelled exports never count.
/// - `.meaningfulSession`: the person's second (or later) meaningful session. A session is one
///   app launch. It becomes meaningful at its first committed timeline edit (the project version
///   went up and its contents changed) while the timeline holds at least one clip. Opening the
///   app, importing alone, undo, redo and assistant edits do not count.
///
/// Neither moment exists at launch: both need something the person did in this session.
/// After any request, `minimumGap` and the once-per-version rule block both paths.
public struct ReviewPromptState: Codable, Equatable, Sendable {
    public var lastRequested: Date?
    public var lastVersion: String?
    /// Successful exports counted on this device, whether or not a prompt followed.
    public var successfulExports: Int
    /// When the first counted export finished. Kept for saved-state compatibility.
    public var firstExport: Date?
    /// The app session that produced the first counted export. Kept for saved-state compatibility.
    public var firstExportSession: String?
    /// The app session that produced the most recent successful export.
    public var lastExportSession: String?
    /// How many separate sessions included a meaningful edit.
    public var meaningfulSessions: Int
    /// The most recent session counted in `meaningfulSessions`.
    public var lastMeaningfulSession: String?

    public init(lastRequested: Date? = nil, lastVersion: String? = nil, successfulExports: Int = 0,
                firstExport: Date? = nil, firstExportSession: String? = nil, lastExportSession: String? = nil,
                meaningfulSessions: Int = 0, lastMeaningfulSession: String? = nil) {
        self.lastRequested = lastRequested
        self.lastVersion = lastVersion
        self.successfulExports = successfulExports
        self.firstExport = firstExport
        self.firstExportSession = firstExportSession
        self.lastExportSession = lastExportSession
        self.meaningfulSessions = meaningfulSessions
        self.lastMeaningfulSession = lastMeaningfulSession
    }

    private enum CodingKeys: String, CodingKey {
        case lastRequested, lastVersion, successfulExports, firstExport, firstExportSession
        case lastExportSession, meaningfulSessions, lastMeaningfulSession
    }

    /// State saved by earlier builds (before the export count, or before the session fields)
    /// still decodes, so its cooldown and once-per-version record are kept.
    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        lastRequested = try container.decodeIfPresent(Date.self, forKey: .lastRequested)
        lastVersion = try container.decodeIfPresent(String.self, forKey: .lastVersion)
        successfulExports = try container.decodeIfPresent(Int.self, forKey: .successfulExports) ?? 0
        firstExport = try container.decodeIfPresent(Date.self, forKey: .firstExport)
        firstExportSession = try container.decodeIfPresent(String.self, forKey: .firstExportSession)
        lastExportSession = try container.decodeIfPresent(String.self, forKey: .lastExportSession)
        meaningfulSessions = try container.decodeIfPresent(Int.self, forKey: .meaningfulSessions) ?? 0
        lastMeaningfulSession = try container.decodeIfPresent(String.self, forKey: .lastMeaningfulSession)
    }
}

/// The moment that may lead to a review request.
public enum ReviewPromptTrigger: String, Equatable, Sendable {
    case export
    case meaningfulSession
}

/// Facts about the current launch that are never saved.
public struct ReviewPromptSession: Equatable, Sendable {
    /// A random ID made once per launch.
    public var id: String
    /// The Arya Pro paywall is on screen.
    public var paywallVisible: Bool
    /// The paywall was opened and closed without a purchase in this launch.
    public var paywallDismissed: Bool
    /// The most recent export in this launch failed or was cancelled.
    public var lastExportFailed: Bool

    public init(id: String, paywallVisible: Bool = false, paywallDismissed: Bool = false, lastExportFailed: Bool = false) {
        self.id = id
        self.paywallVisible = paywallVisible
        self.paywallDismissed = paywallDismissed
        self.lastExportFailed = lastExportFailed
    }
}

public enum ReviewPromptPolicy {
    public static let minimumGap: TimeInterval = 120 * 24 * 60 * 60
    /// Meaningful sessions needed for the `.meaningfulSession` path.
    public static let meaningfulSessionsNeeded = 2

    /// Counts one export the person started that finished with a file. Call it on every
    /// successful export, including ones followed by the tip card, and never on failures.
    public static func recordSuccessfulExport(_ state: inout ReviewPromptState, now: Date, session: String) {
        state.successfulExports = max(0, state.successfulExports) &+ 1
        state.lastExportSession = session
        if state.firstExport == nil {
            state.firstExport = now
            state.firstExportSession = session
        }
    }

    /// Counts this session as meaningful once. Returns true when the count changed.
    @discardableResult
    public static func recordMeaningfulSession(_ state: inout ReviewPromptState, session: String) -> Bool {
        guard !session.isEmpty, state.lastMeaningfulSession != session else { return false }
        state.meaningfulSessions = max(0, state.meaningfulSessions) &+ 1
        state.lastMeaningfulSession = session
        return true
    }

    /// An export in this session finished: success clears the failure mark, failure or cancel sets it.
    public static func exportFinished(_ session: inout ReviewPromptSession, succeeded: Bool) {
        session.lastExportFailed = !succeeded
    }

    public static func paywallOpened(_ session: inout ReviewPromptSession) {
        session.paywallVisible = true
    }

    /// Closing the paywall without buying suppresses review requests for the rest of the launch.
    public static func paywallClosed(_ session: inout ReviewPromptSession, purchased: Bool) {
        session.paywallVisible = false
        if !purchased { session.paywallDismissed = true }
    }

    /// Pure eligibility check. Call `recordRequest` only after an active scene actually
    /// invokes Apple's review prompt so cancelled or backgrounded moments never burn the cooldown.
    public static func canRequest(
        state: ReviewPromptState,
        now: Date,
        version: String,
        session: ReviewPromptSession,
        trigger: ReviewPromptTrigger,
        channelAvailable: Bool,
        supportPromptActive: Bool
    ) -> Bool {
        let trimmedVersion = version.trimmingCharacters(in: .whitespacesAndNewlines)
        guard channelAvailable,
              !supportPromptActive,
              !session.id.isEmpty,
              !session.paywallVisible,
              !session.paywallDismissed,
              !trimmedVersion.isEmpty,
              state.lastVersion != trimmedVersion else { return false }
        if let last = state.lastRequested, now.timeIntervalSince(last) < minimumGap { return false }
        switch trigger {
        case .export:
            // The export that just finished must be this session's, and it must have succeeded.
            return state.successfulExports >= 1 && state.lastExportSession == session.id && !session.lastExportFailed
        case .meaningfulSession:
            return state.meaningfulSessions >= meaningfulSessionsNeeded
                && state.lastMeaningfulSession == session.id
                && !session.lastExportFailed
        }
    }

    /// Persists the request date and marketing version once the review prompt is invoked.
    public static func recordRequest(_ state: inout ReviewPromptState, now: Date, version: String) {
        let trimmedVersion = version.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmedVersion.isEmpty else { return }
        state.lastRequested = now
        state.lastVersion = trimmedVersion
    }

    public static func decode(_ data: Data?) -> ReviewPromptState {
        guard let data, let state = try? JSONDecoder().decode(ReviewPromptState.self, from: data) else {
            return ReviewPromptState()
        }
        return state
    }

    public static func encode(_ state: ReviewPromptState) -> Data? {
        try? JSONEncoder().encode(state)
    }
}
// END REVIEW PROMPT
