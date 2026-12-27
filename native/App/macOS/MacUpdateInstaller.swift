#if ARYA_DIRECT_DISTRIBUTION
import Foundation
import Darwin

/// Stages only the direct Developer ID edition. Never quit an editor to install an update.
struct MacUpdateInstaller: Sendable {
    let installed: URL
    let staged: URL
    let version: String
    let current: String

    static func eligible(_ app: URL) -> Bool {
        let directories = [URL(fileURLWithPath: "/Applications"), FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Applications")]
        return directories.contains { $0.appendingPathComponent("Arya.app").path == app.path }
            && app.resolvingSymlinksInPath().path == app.path
            && FileManager.default.isWritableFile(atPath: app.deletingLastPathComponent().path)
    }

    private static func run(_ path: String, _ arguments: [String]) throws {
        let task = Process()
        task.executableURL = URL(fileURLWithPath: path)
        task.arguments = arguments
        task.standardOutput = FileHandle.nullDevice
        task.standardError = FileHandle.nullDevice
        try task.run()
        task.waitUntilExit()
        guard task.terminationStatus == 0 else { throw CocoaError(.fileReadCorruptFile) }
    }

    private static func verify(_ app: URL, version: String) throws {
        let data = try Data(contentsOf: app.appendingPathComponent("Contents/Info.plist"))
        guard try app.resourceValues(forKeys: [.isSymbolicLinkKey]).isSymbolicLink == false,
              let plist = try PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
              plist["CFBundleShortVersionString"] as? String == version,
              plist["CFBundleIdentifier"] as? String == "app.reel.Reel" else { throw CocoaError(.fileReadCorruptFile) }
        let requirement = #"anchor apple generic and identifier "app.reel.Reel" and certificate leaf[subject.OU] = "N2UQ9LCAR6" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"#
        try run("/usr/bin/codesign", ["--verify", "--deep", "--strict", "-R=" + requirement, app.path])
    }

    static func stage(dmg: URL, installed: URL, current: String, version: String) throws -> Self {
        guard version.compare(current, options: .numeric) == .orderedDescending else { throw CocoaError(.fileReadCorruptFile) }
        try verify(installed, version: current)
        try run("/usr/sbin/spctl", ["--assess", "--type", "open", "--context", "context:primary-signature", dmg.path])
        let mount = dmg.deletingLastPathComponent().appendingPathComponent("image")
        try run("/usr/bin/hdiutil", ["attach", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", mount.path, dmg.path])
        defer { try? run("/usr/bin/hdiutil", ["detach", mount.path]) }
        let fm = FileManager.default
        let folder = try fm.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: installed, create: true)
        let staged = folder.appendingPathComponent("Arya.app")
        do {
            try fm.copyItem(at: mount.appendingPathComponent("Arya.app"), to: staged)
            try verify(staged, version: version)
            try run("/usr/sbin/spctl", ["--assess", "--type", "execute", staged.path])
            return Self(installed: installed, staged: staged, version: version, current: current)
        } catch {
            try? fm.removeItem(at: folder)
            throw error
        }
    }

    func discard() {
        try? FileManager.default.removeItem(at: staged)
    }

    func install() throws {
        // A manual upgrade while the editor was open must win. Revalidate both
        // copies, then exchange them in a single same-volume filesystem operation.
        try Self.verify(installed, version: current)
        try Self.verify(staged, version: version)
        guard renamex_np(installed.path, staged.path, UInt32(RENAME_SWAP)) == 0 else {
            throw POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO)
        }
    }

    func preservePreviousCopy() {
        // Keep the previous signed copy available for rollback.
        try? FileManager.default.trashItem(at: staged, resultingItemURL: nil)
    }
}
#endif
