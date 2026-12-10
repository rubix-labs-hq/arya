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
