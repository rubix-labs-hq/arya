import Foundation

// BEGIN REVIEW PROMPT
/// Decides when App Store builds may invoke Apple's native in-app rating prompt after a
/// successful export. Apple applies its own system rate limit (at most 3 requests per 365 days)
/// on top of these guards. Direct-download Mac builds and TestFlight installs never request
/// App Store reviews.
///
/// The prompt never appears in the first session or for a first-time user: it needs
/// `minimumExports` successful exports, the first of them at least `minimumAge` ago and in an
/// earlier app session than the current one.
public struct ReviewPromptState: Codable, Equatable, Sendable {
    public var lastRequested: Date?
    public var lastVersion: String?
    /// Successful exports counted on this device, whether or not a prompt followed.
    public var successfulExports: Int
    /// When the first counted export finished.
    public var firstExport: Date?
    /// The app session (one process launch) that produced the first counted export.
    public var firstExportSession: String?

    public init(lastRequested: Date? = nil, lastVersion: String? = nil, successfulExports: Int = 0,
                firstExport: Date? = nil, firstExportSession: String? = nil) {
        self.lastRequested = lastRequested
        self.lastVersion = lastVersion
        self.successfulExports = successfulExports
        self.firstExport = firstExport
        self.firstExportSession = firstExportSession
    }

    private enum CodingKeys: String, CodingKey {
        case lastRequested, lastVersion, successfulExports, firstExport, firstExportSession
    }

    /// State saved before the export count existed still decodes, so its cooldown is kept.
    public init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        lastRequested = try container.decodeIfPresent(Date.self, forKey: .lastRequested)
        lastVersion = try container.decodeIfPresent(String.self, forKey: .lastVersion)
        successfulExports = try container.decodeIfPresent(Int.self, forKey: .successfulExports) ?? 0
        firstExport = try container.decodeIfPresent(Date.self, forKey: .firstExport)
        firstExportSession = try container.decodeIfPresent(String.self, forKey: .firstExportSession)
    }
}

public enum ReviewPromptPolicy {
    public static let minimumGap: TimeInterval = 120 * 24 * 60 * 60
    public static let minimumExports = 3
    public static let minimumAge: TimeInterval = 3 * 24 * 60 * 60

    /// Counts one export the person started that finished with a file. Call it on every
    /// successful export, including ones followed by the tip card, and never on failures.
    public static func recordSuccessfulExport(_ state: inout ReviewPromptState, now: Date, session: String) {
        state.successfulExports = max(0, state.successfulExports) &+ 1
        if state.firstExport == nil {
            state.firstExport = now
            state.firstExportSession = session
        }
    }

    /// Pure eligibility check. Call `recordRequest` only after an active scene actually
    /// invokes Apple's review prompt so cancelled or backgrounded exports never burn the cooldown.
    public static func canRequest(
        state: ReviewPromptState,
        now: Date,
        version: String,
        session: String,
        channelAvailable: Bool,
        supportPromptActive: Bool
    ) -> Bool {
        let trimmedVersion = version.trimmingCharacters(in: .whitespacesAndNewlines)
        guard channelAvailable,
              !supportPromptActive,
              !trimmedVersion.isEmpty,
              state.lastVersion != trimmedVersion else { return false }
        // Repeat use, across more than one session, before Apple's prompt can appear.
        guard state.successfulExports >= minimumExports,
              let first = state.firstExport,
              now.timeIntervalSince(first) >= minimumAge,
              let firstSession = state.firstExportSession,
              firstSession != session else { return false }
        if let last = state.lastRequested, now.timeIntervalSince(last) < minimumGap { return false }
        return true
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
