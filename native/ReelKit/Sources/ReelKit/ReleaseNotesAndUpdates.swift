import Foundation

/// Numeric dot-separated version comparison (for example, "1.6.0" > "1.5.2" and "1.10.0" > "1.9.9").
public enum AppVersionCompare {
    public static func components(_ version: String) -> [Int]? {
        let trimmed = version.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return nil }
        let parts = trimmed.split(separator: ".", omittingEmptySubsequences: false)
        guard !parts.isEmpty, parts.count <= 4 else { return nil }
        var numbers: [Int] = []
        numbers.reserveCapacity(parts.count)
        for part in parts {
            guard !part.isEmpty, part.allSatisfy(\.isASCII), part.allSatisfy(\.isNumber),
                  let value = Int(part), value >= 0 else { return nil }
            numbers.append(value)
        }
        return numbers
    }

    public static func compare(_ lhs: String, _ rhs: String) -> ComparisonResult? {
        guard let left = components(lhs), let right = components(rhs) else { return nil }
        let count = max(left.count, right.count)
        for index in 0..<count {
            let a = index < left.count ? left[index] : 0
            let b = index < right.count ? right[index] : 0
            if a < b { return .orderedAscending }
            if a > b { return .orderedDescending }
        }
        return .orderedSame
    }

    public static func isNewer(_ candidate: String, than current: String) -> Bool {
        compare(candidate, current) == .orderedDescending
    }
}

/// Public-facing release highlights parsed from a verified release feed.
public struct DirectMacWhatsNew: Equatable, Sendable {
    public let headline: String
    public let releaseDate: String?
    public let highlights: [String]

    public init(headline: String, releaseDate: String?, highlights: [String]) {
        self.headline = headline
        self.releaseDate = releaseDate
        self.highlights = highlights
    }
}

/// Validated metadata for an official notarized direct-Mac release.
public struct DirectMacReleaseInfo: Equatable, Sendable {
    public let version: String
    public let macURL: URL
    public let sha256: String
    public let size: String?
    public let minimumOS: String?
    public let notesURL: URL?
    public let whatsNew: DirectMacWhatsNew?

    public init(version: String, macURL: URL, sha256: String, size: String?, minimumOS: String?, notesURL: URL?, whatsNew: DirectMacWhatsNew?) {
        self.version = version
        self.macURL = macURL
        self.sha256 = sha256
        self.size = size
        self.minimumOS = minimumOS
        self.notesURL = notesURL
        self.whatsNew = whatsNew
    }
}

public enum DirectMacReleaseFeed {
    /// Parses a public release JSON payload, failing closed unless readiness, notarization,
    /// checksum format, and HTTPS host allowlist all pass.
    public static func parse(data: Data, currentVersion: String, allowedHosts: Set<String> = ["github.com"]) -> DirectMacReleaseInfo? {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let release = root["release"] as? [String: Any] else { return nil }
        guard release["ready"] as? Bool == true,
              release["notarized"] as? Bool == true,
              let version = release["version"] as? String,
              AppVersionCompare.isNewer(version, than: currentVersion),
              let rawURL = release["macURL"] as? String,
              let macURL = validatedHTTPSURL(rawURL, allowedHosts: allowedHosts),
              let sha256 = release["sha256"] as? String,
              isValidSHA256(sha256) else {
            return nil
        }

        let size = (release["size"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let minimumOS = (release["minimumOS"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)

        var notesURL: URL?
        if let rawNotes = release["notesURL"] as? String {
            notesURL = validatedHTTPSURL(rawNotes, allowedHosts: allowedHosts)
        } else if let publicSource = root["publicSourceURL"] as? String,
                  let sourceURL = validatedHTTPSURL(publicSource, allowedHosts: allowedHosts) {
            notesURL = sourceURL.appendingPathComponent("releases").appendingPathComponent("tag").appendingPathComponent("v\(version)")
        }

        var whatsNew: DirectMacWhatsNew?
        if let block = release["whatsNew"] as? [String: Any] {
            let headline = (block["headline"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
            let releaseDate = (block["releaseDate"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
            let highlights = (block["highlights"] as? [String] ?? [])
                .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
                .filter { !$0.isEmpty }
            if !headline.isEmpty || !highlights.isEmpty {
                whatsNew = DirectMacWhatsNew(headline: headline, releaseDate: releaseDate?.isEmpty == true ? nil : releaseDate, highlights: highlights)
            }
        }

        return DirectMacReleaseInfo(
            version: version,
            macURL: macURL,
            sha256: sha256.lowercased(),
            size: size?.isEmpty == true ? nil : size,
            minimumOS: minimumOS?.isEmpty == true ? nil : minimumOS,
            notesURL: notesURL,
            whatsNew: whatsNew
        )
    }

    public static func isValidSHA256(_ value: String) -> Bool {
        guard value.count == 64 else { return false }
        return value.unicodeScalars.allSatisfy { scalar in
            (scalar >= "0" && scalar <= "9") || (scalar >= "a" && scalar <= "f") || (scalar >= "A" && scalar <= "F")
        }
    }

    public static func validatedHTTPSURL(_ raw: String, allowedHosts: Set<String>) -> URL? {
        guard let components = URLComponents(string: raw),
              components.scheme?.lowercased() == "https",
              components.user == nil,
              components.password == nil,
              let host = components.host?.lowercased(),
              allowedHosts.contains(host),
              let url = components.url else {
            return nil
        }
        return url
    }
}

/// Decides whether to show the in-app What's New sheet automatically after an upgrade.
/// Fresh installs record the current version quietly so first-run onboarding stays uninterrupted.
public enum WhatsNewUpgradeGate {
    public static let defaultsKey = "arya.whatsNew.lastSeenVersion"

    public static func suppressed(arguments: [String] = CommandLine.arguments, environment: [String: String] = ProcessInfo.processInfo.environment) -> Bool {
        if environment["XCTestConfigurationFilePath"] != nil || environment["ARYA_DISABLE_WHATS_NEW"] == "1" {
            return true
        }
        let automationFlags: Set<String> = ["--no-activate", "--smoke", "--present", "--assistant-panel", "--window-size", "--automation"]
        return arguments.contains { automationFlags.contains($0) || $0.hasPrefix("--smoke") || $0.hasPrefix("--automation") }
    }

    public static func evaluate(currentVersion: String, lastSeenVersion: String?, suppressed: Bool) -> (shouldPresent: Bool, versionToStore: String?) {
        guard !suppressed, AppVersionCompare.components(currentVersion) != nil else {
            return (false, nil)
        }
        guard let lastSeenVersion, !lastSeenVersion.isEmpty else {
            return (false, currentVersion)
        }
        if AppVersionCompare.isNewer(currentVersion, than: lastSeenVersion) {
            return (true, currentVersion)
        }
        return (false, nil)
    }
}
