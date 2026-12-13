import Foundation

// BEGIN PRO PROMPT
/// When App Store builds may suggest Arya Pro after a successful export.
///
/// The card appears only right after a user-started export finishes successfully, never on the
/// first export, at most four times ever and at least 14 days apart. Choosing "Don't ask again"
/// ends it for good. Tapping "See Arya Pro" does not permanently finish the prompt because
/// purchasing Pro already suppresses it through `channelAvailable` (`!isPro`), while someone
/// who browses plans without buying can still be reminded after the 14-day cooldown.
public struct ProPromptState: Codable, Equatable, Sendable {
    public var successfulExports: Int
    public var timesShown: Int
    public var lastShown: Date?
    public var finished: Bool

    public init(successfulExports: Int = 0, timesShown: Int = 0, lastShown: Date? = nil, finished: Bool = false) {
        self.successfulExports = successfulExports
        self.timesShown = timesShown
        self.lastShown = lastShown
        self.finished = finished
    }
}

public enum ProPromptPolicy {
    public static let firstExport = 2
    public static let maximumShows = 4
    public static let minimumGap: TimeInterval = 14 * 24 * 60 * 60

    /// Counts one successful export and says whether to show the Pro prompt now. When it returns
    /// true it has already recorded the showing. `channelAvailable` is false when the user
    /// already has Pro or purchases are restricted; the export still counts.
    public static func successfulExport(_ state: inout ProPromptState, now: Date, channelAvailable: Bool) -> Bool {
        state.successfulExports = max(0, state.successfulExports) + 1
        guard channelAvailable, !state.finished, state.successfulExports >= firstExport,
              state.timesShown < maximumShows else { return false }
        if let last = state.lastShown, now.timeIntervalSince(last) < minimumGap { return false }
        state.timesShown += 1
        state.lastShown = now
        return true
    }

    /// Only `.never` ("Don't ask again") permanently ends the prompt. Tapping "See Arya Pro"
    /// (`.support`) does not set `finished = true` because purchasing Pro already suppresses
    /// future prompts via `channelAvailable`.
    public static func record(_ choice: SupportPromptChoice, in state: inout ProPromptState) {
        if choice == .never { state.finished = true }
    }

    /// Reads saved state. Damaged or missing data starts fresh.
    public static func decode(_ data: Data?) -> ProPromptState {
        guard let data, let state = try? JSONDecoder().decode(ProPromptState.self, from: data) else { return ProPromptState() }
        return state
    }

    public static func encode(_ state: ProPromptState) -> Data? { try? JSONEncoder().encode(state) }
}
// END PRO PROMPT
