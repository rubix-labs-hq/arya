import Foundation

/// Fixed flags only. No dates, device ID, filenames, content or network transport.
/// The user can inspect them and explicitly include them in a feedback message.
@MainActor
public final class EditingMilestones {
    public static let shared = EditingMilestones()
    public enum Step: String, CaseIterable {
        case imported = "Imported media"
        case edited = "Edited timeline"
        case exported = "Exported video"
        case returned = "Edited on another launch"
        case paywall = "Viewed Pro"
    }
    private let defaults: UserDefaults
    private let previouslyEdited: Bool
    private static func key(_ step: Step) -> String { "editing.milestone.\(step)" }

    public init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        previouslyEdited = defaults.bool(forKey: Self.key(.edited))
    }

    public func mark(_ step: Step) {
        if !defaults.bool(forKey: Self.key(step)) { defaults.set(true, forKey: Self.key(step)) }
        if step == .edited && previouslyEdited { mark(.returned) }
    }

    public var summary: String {
        Step.allCases.map { "\($0.rawValue): \(defaults.bool(forKey: Self.key($0)) ? "yes" : "no")" }.joined(separator: "\n")
    }
}
