import Foundation
import XCTest
@testable import ReelKit

final class ReleaseNotesAndUpdatesTests: XCTestCase {
    func testVersionComparison() {
        XCTAssertEqual(AppVersionCompare.compare("1.6.0", "1.5.2"), .orderedDescending)
        XCTAssertEqual(AppVersionCompare.compare("1.10.0", "1.9.9"), .orderedDescending)
        XCTAssertEqual(AppVersionCompare.compare("1.6", "1.6.0"), .orderedSame)
        XCTAssertEqual(AppVersionCompare.compare("1.5.2", "1.6.0"), .orderedAscending)
        XCTAssertTrue(AppVersionCompare.isNewer("1.6.0", than: "1.5.2"))
        XCTAssertFalse(AppVersionCompare.isNewer("1.6.0", than: "1.6.0"))
        XCTAssertNil(AppVersionCompare.compare("1.6.0-beta", "1.5.2"))
    }

    func testDirectReleaseFeedValidation() {
        let validSHA = String(repeating: "a", count: 64)
        let payload: [String: Any] = [
            "publicSourceURL": "https://github.com/rubix-labs-hq/arya",
            "release": [
                "ready": true,
                "notarized": true,
                "version": "1.6.0",
                "macURL": "https://github.com/rubix-labs-hq/arya/releases/download/v1.6.0/Arya-1.6.0.dmg",
                "sha256": validSHA,
                "size": "106 MB",
                "minimumOS": "macOS 14",
                "whatsNew": [
                    "releaseDate": "2026-12-26",
                    "headline": "Smoother playback and sharper editing tools",
                    "highlights": ["Gamma Cross transition", "Monitor Dim and Mute"],
                ],
            ],
        ]
        let data = try! JSONSerialization.data(withJSONObject: payload)
        let parsed = DirectMacReleaseFeed.parse(data: data, currentVersion: "1.5.2")
        XCTAssertNotNil(parsed)
        XCTAssertEqual(parsed?.version, "1.6.0")
        XCTAssertEqual(parsed?.sha256, validSHA)
        XCTAssertEqual(parsed?.whatsNew?.highlights, ["Gamma Cross transition", "Monitor Dim and Mute"])
        XCTAssertEqual(parsed?.notesURL?.absoluteString, "https://github.com/rubix-labs-hq/arya/releases/tag/v1.6.0")

        // Same version or older returns nil.
        XCTAssertNil(DirectMacReleaseFeed.parse(data: data, currentVersion: "1.6.0"))
        XCTAssertNil(DirectMacReleaseFeed.parse(data: data, currentVersion: "1.7.0"))

        // Fail closed when not notarized, wrong host, or bad checksum.
        for badPatch in [
            ["notarized": false],
            ["ready": false],
            ["sha256": "short"],
            ["macURL": "https://evil.example.com/Arya-1.6.0.dmg"],
            ["macURL": "http://github.com/rubix-labs-hq/arya/releases/download/v1.6.0/Arya-1.6.0.dmg"],
        ] as [[String: Any]] {
            var mutated = payload
            var rel = mutated["release"] as! [String: Any]
            for (k, v) in badPatch { rel[k] = v }
            mutated["release"] = rel
            let badData = try! JSONSerialization.data(withJSONObject: mutated)
            XCTAssertNil(DirectMacReleaseFeed.parse(data: badData, currentVersion: "1.5.2"))
        }
    }

    func testWhatsNewUpgradeGate() {
        // Fresh install records quietly without popping up.
        let fresh = WhatsNewUpgradeGate.evaluate(currentVersion: "1.6.0", lastSeenVersion: nil, suppressed: false)
        XCTAssertFalse(fresh.shouldPresent)
        XCTAssertEqual(fresh.versionToStore, "1.6.0")

        // Upgrade from previous version presents once and records new version.
        let upgrade = WhatsNewUpgradeGate.evaluate(currentVersion: "1.6.0", lastSeenVersion: "1.5.2", suppressed: false)
        XCTAssertTrue(upgrade.shouldPresent)
        XCTAssertEqual(upgrade.versionToStore, "1.6.0")

        // Already seen version does not re-present.
        let seen = WhatsNewUpgradeGate.evaluate(currentVersion: "1.6.0", lastSeenVersion: "1.6.0", suppressed: false)
        XCTAssertFalse(seen.shouldPresent)
        XCTAssertNil(seen.versionToStore)

        // Suppressed automation launch neither presents nor stores.
        let automation = WhatsNewUpgradeGate.evaluate(currentVersion: "1.6.0", lastSeenVersion: "1.5.2", suppressed: true)
        XCTAssertFalse(automation.shouldPresent)
        XCTAssertNil(automation.versionToStore)
        XCTAssertTrue(WhatsNewUpgradeGate.suppressed(arguments: ["Arya", "--no-activate"], environment: [:]))
    }
}
