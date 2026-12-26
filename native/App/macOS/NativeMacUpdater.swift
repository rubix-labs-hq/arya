import AppKit
import CryptoKit
import ReelKit
import SwiftUI

// Direct-download Mac builds check editwitharya.app/config.json for signed, notarized updates,
// verify each DMG's SHA-256 checksum locally, and mount the verified disk image. App Store targets
// update through Apple and compile none of this file.
#if ARYA_DIRECT_DISTRIBUTION
@MainActor
final class NativeMacUpdater: ObservableObject {
    enum State: Equatable {
        case idle
        case checking
        case upToDate(version: String)
        case available(DirectMacReleaseInfo)
        case downloading(DirectMacReleaseInfo, progress: Double)
        case readyToInstall(DirectMacReleaseInfo, dmgURL: URL)
        case failed(String)
    }

    static let shared = NativeMacUpdater()
    static let feedURL = URL(string: "https://editwitharya.app/config.json")!
    private static let autoCheckKey = "arya.updates.automaticCheck"
    private static let lastCheckKey = "arya.updates.lastCheckTimestamp"
    private static let skippedVersionKey = "arya.updates.skippedVersion"
    private static let minimumAutoCheckInterval: TimeInterval = 12 * 60 * 60

    @Published private(set) var state: State = .idle
    @Published var automaticChecksEnabled: Bool {
        didSet { UserDefaults.standard.set(automaticChecksEnabled, forKey: Self.autoCheckKey) }
    }
    @Published private(set) var lastChecked: Date?
    private var downloadTask: Task<Void, Never>?
    private var checkTask: Task<Void, Never>?
    private var startedLaunchCheck = false

    var currentVersion: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0.0.0"
    }

    var currentBuild: String {
        Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? ""
    }

    private init() {
        let defaults = UserDefaults.standard
        if defaults.object(forKey: Self.autoCheckKey) == nil {
            defaults.set(true, forKey: Self.autoCheckKey)
        }
        automaticChecksEnabled = defaults.bool(forKey: Self.autoCheckKey)
        let stamp = defaults.double(forKey: Self.lastCheckKey)
        lastChecked = stamp > 0 ? Date(timeIntervalSince1970: stamp) : nil
    }

    func checkAutomaticallyOnLaunch(openWindow: @escaping () -> Void) {
        guard !startedLaunchCheck else { return }
        startedLaunchCheck = true
        guard automaticChecksEnabled, !WhatsNewUpgradeGate.suppressed() else { return }
        if let lastChecked, Date().timeIntervalSince(lastChecked) < Self.minimumAutoCheckInterval { return }
        Task { [weak self] in
            try? await Task.sleep(for: .seconds(4))
            await self?.performCheck(userInitiated: false, openWindow: openWindow)
        }
    }

    func checkNow(openWindow: (() -> Void)? = nil) {
        checkTask?.cancel()
        checkTask = Task { [weak self] in
            await self?.performCheck(userInitiated: true, openWindow: openWindow)
        }
    }

    func skip(_ version: String) {
        UserDefaults.standard.set(version, forKey: Self.skippedVersionKey)
        state = .idle
    }

    func cancelDownload() {
        downloadTask?.cancel()
        downloadTask = nil
        if case let .downloading(info, _) = state {
            state = .available(info)
        }
    }

    func downloadAndInstall(_ info: DirectMacReleaseInfo) {
        downloadTask?.cancel()
        state = .downloading(info, progress: 0)
        downloadTask = Task { [weak self] in
            guard let self else { return }
            do {
                var request = URLRequest(url: info.macURL)
                request.cachePolicy = .reloadIgnoringLocalCacheData
                request.timeoutInterval = 120
                let (bytes, response) = try await URLSession.shared.bytes(for: request)
                guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
                    throw NSError(domain: "AryaUpdater", code: 1, userInfo: [NSLocalizedDescriptionKey: "The update download did not succeed. Try downloading from the release page instead."])
                }
                let expectedLength = http.expectedContentLength > 0 ? Double(http.expectedContentLength) : nil
                let stagingDir = FileManager.default.temporaryDirectory
                    .appendingPathComponent("AryaUpdate-\(info.version)-\(UUID().uuidString)", isDirectory: true)
                try FileManager.default.createDirectory(at: stagingDir, withIntermediateDirectories: true)
                let filename = info.macURL.lastPathComponent.hasSuffix(".dmg") ? info.macURL.lastPathComponent : "Arya-\(info.version).dmg"
                let destination = stagingDir.appendingPathComponent(filename)
                FileManager.default.createFile(atPath: destination.path, contents: nil)
                let handle = try FileHandle(forWritingTo: destination)
                var hasher = SHA256()
                var received: Int64 = 0
                var chunk = Data()
                chunk.reserveCapacity(65_536)
                var lastProgressUpdate = ContinuousClock.now
                do {
                    for try await byte in bytes {
                        try Task.checkCancellation()
                        chunk.append(byte)
                        if chunk.count >= 65_536 {
                            try handle.write(contentsOf: chunk)
                            hasher.update(data: chunk)
                            received += Int64(chunk.count)
                            chunk.removeAll(keepingCapacity: true)
                            if let expectedLength, ContinuousClock.now - lastProgressUpdate >= .milliseconds(100) {
                                lastProgressUpdate = .now
                                state = .downloading(info, progress: min(0.99, Double(received) / expectedLength))
                            }
                        }
                    }
                    if !chunk.isEmpty {
                        try handle.write(contentsOf: chunk)
                        hasher.update(data: chunk)
                        received += Int64(chunk.count)
                    }
                    try handle.close()
                } catch {
                    try? handle.close()
                    try? FileManager.default.removeItem(at: stagingDir)
                    throw error
                }
                let actualDigest = hasher.finalize().map { String(format: "%02x", $0) }.joined()
                guard actualDigest == info.sha256 else {
                    try? FileManager.default.removeItem(at: stagingDir)
                    throw NSError(domain: "AryaUpdater", code: 2, userInfo: [NSLocalizedDescriptionKey: "The downloaded installer failed SHA-256 verification and was removed. Download Arya directly from the official release page."])
                }
                state = .readyToInstall(info, dmgURL: destination)
                NSWorkspace.shared.open(destination)
            } catch is CancellationError {
                state = .available(info)
            } catch {
                state = .failed(error.localizedDescription)
            }
        }
    }

    private func performCheck(userInitiated: Bool, openWindow: (() -> Void)?) async {
        if userInitiated { state = .checking }
        do {
            var request = URLRequest(url: Self.feedURL)
            request.cachePolicy = .reloadIgnoringLocalCacheData
            request.timeoutInterval = 20
            let (data, response) = try await URLSession.shared.data(for: request)
            guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
                throw NSError(domain: "AryaUpdater", code: 3, userInfo: [NSLocalizedDescriptionKey: "Could not reach the Arya update service right now."])
            }
            let now = Date()
            UserDefaults.standard.set(now.timeIntervalSince1970, forKey: Self.lastCheckKey)
            lastChecked = now
            if let info = DirectMacReleaseFeed.parse(data: data, currentVersion: currentVersion) {
                let skipped = UserDefaults.standard.string(forKey: Self.skippedVersionKey)
                if !userInitiated && skipped == info.version { return }
                state = .available(info)
                openWindow?()
            } else if userInitiated {
                state = .upToDate(version: currentVersion)
            }
        } catch {
            if userInitiated {
                state = .failed(error.localizedDescription)
            }
        }
    }
}

struct NativeMacUpdateWindowView: View {
    @ObservedObject var updater: NativeMacUpdater
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                switch updater.state {
                case .idle, .checking:
                    HStack(spacing: 12) {
                        ProgressView()
                        Text("Checking for Arya updates…").font(.headline)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                case .upToDate(let version):
                    VStack(alignment: .leading, spacing: 8) {
                        Label("Arya is up to date", systemImage: "checkmark.circle.fill")
                            .font(.title3.weight(.semibold))
                            .foregroundStyle(NativeEditorStyle.accent)
                        Text("You are running Arya \(version)\(updater.currentBuild.isEmpty ? "" : " (\(updater.currentBuild))"), the latest signed Mac release.")
                            .foregroundStyle(.secondary)
                        HStack {
                            Spacer()
                            Button("Check Again") { updater.checkNow() }
                            Button("Done") { dismiss() }
                                .buttonStyle(.borderedProminent)
                                .keyboardShortcut(.defaultAction)
                        }
                        .padding(.top, 8)
                    }
                case .available(let info):
                    releaseDetails(info)
                    HStack {
                        Button("Skip Version") {
                            updater.skip(info.version)
                            dismiss()
                        }
                        if let notesURL = info.notesURL {
                            Button("Release Page…") { NSWorkspace.shared.open(notesURL) }
                        }
                        Spacer()
                        Button("Later") { dismiss() }
                        Button("Download & Verify Update") { updater.downloadAndInstall(info) }
                            .buttonStyle(.borderedProminent)
                            .keyboardShortcut(.defaultAction)
                    }
                case .downloading(let info, let progress):
                    releaseDetails(info)
                    VStack(alignment: .leading, spacing: 8) {
                        ProgressView(value: progress)
                        HStack {
                            Text(progress > 0 ? "Downloading and verifying SHA-256… \(Int((progress * 100).rounded()))%" : "Starting download…")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            Spacer()
                            Button("Cancel") { updater.cancelDownload() }
                        }
                    }
                case .readyToInstall(let info, let dmgURL):
                    VStack(alignment: .leading, spacing: 10) {
                        Label("Arya \(info.version) verified and ready", systemImage: "checkmark.shield.fill")
                            .font(.title3.weight(.semibold))
                            .foregroundStyle(NativeEditorStyle.accent)
                        Text("Arya verified the installer's SHA-256 checksum and opened the disk image. Save your projects, drag Arya.app into Applications to replace this copy, and reopen Arya.")
                            .fixedSize(horizontal: false, vertical: true)
                            .foregroundStyle(.secondary)
                        HStack {
                            Button("Open Disk Image Again") { NSWorkspace.shared.open(dmgURL) }
                            Spacer()
                            Button("Later") { dismiss() }
                            Button("Quit Arya to Install") { NSApp.terminate(nil) }
                                .buttonStyle(.borderedProminent)
                        }
                        .padding(.top, 8)
                    }
                case .failed(let message):
                    VStack(alignment: .leading, spacing: 10) {
                        Label("Update check could not complete", systemImage: "exclamationmark.triangle.fill")
                            .font(.title3.weight(.semibold))
                            .foregroundStyle(NativeEditorStyle.warning)
                        Text(message)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                        HStack {
                            Spacer()
                            Button("Try Again") { updater.checkNow() }
                            Button("Close") { dismiss() }
                                .buttonStyle(.borderedProminent)
                        }
                    }
                }
            }
            .padding(24)
            .frame(maxWidth: 540, alignment: .leading)
        }
        .navigationTitle("Software Update")
    }

    @ViewBuilder
    private func releaseDetails(_ info: DirectMacReleaseInfo) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text("NEW VERSION AVAILABLE")
                .font(.caption.weight(.semibold))
                .foregroundStyle(NativeEditorStyle.accent)
            Text("Arya \(info.version) for Mac")
                .font(.title2.weight(.semibold))
            let meta = [info.size, info.minimumOS.map { "\($0) or later" }, info.whatsNew?.releaseDate]
                .compactMap { $0 }
                .joined(separator: " · ")
            if !meta.isEmpty {
                Text(meta).font(.caption).foregroundStyle(.secondary)
            }
        }
        if let whatsNew = info.whatsNew {
            Divider()
            VStack(alignment: .leading, spacing: 10) {
                if !whatsNew.headline.isEmpty {
                    Text(whatsNew.headline)
                        .font(.headline)
                        .fixedSize(horizontal: false, vertical: true)
                }
                ForEach(whatsNew.highlights, id: \.self) { item in
                    HStack(alignment: .top, spacing: 8) {
                        Text("•").foregroundStyle(NativeEditorStyle.accent)
                        Text(item)
                            .font(.subheadline)
                            .foregroundStyle(.secondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
        }
        Divider()
    }
}

struct NativeUpdatesSettingsView: View {
    @ObservedObject var updater: NativeMacUpdater
    var openUpdateWindow: () -> Void

    var body: some View {
        Form {
            Section("Installed version") {
                LabeledContent("Version", value: "\(updater.currentVersion)\(updater.currentBuild.isEmpty ? "" : " (\(updater.currentBuild))")")
                if let lastChecked = updater.lastChecked {
                    LabeledContent("Last checked", value: lastChecked.formatted(date: .abbreviated, time: .shortened))
                }
            }
            Section("Automatic updates") {
                Toggle("Automatically check for updates", isOn: $updater.automaticChecksEnabled)
                Text("Arya checks for signed, notarized Mac releases and verifies each installer's SHA-256 checksum before opening it.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                HStack {
                    Button("Check for Updates…") {
                        openUpdateWindow()
                        updater.checkNow()
                    }
                    if case .available(let info) = updater.state {
                        Button("Install Arya \(info.version)…") { openUpdateWindow() }
                            .buttonStyle(.borderedProminent)
                    }
                }
            }
        }
        .formStyle(.grouped)
    }
}
#endif
