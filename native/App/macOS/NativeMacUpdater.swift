import AppKit
import CryptoKit
import ReelKit
import SwiftUI

// Direct-download Mac builds check editwitharya.app/config.json for signed, notarized updates,
// verify each DMG's SHA-256 checksum locally, and stage the signed app for installation on normal quit. App Store targets
// update through Apple and compile none of this file.
#if ARYA_DIRECT_DISTRIBUTION
@MainActor
final class NativeMacUpdater: ObservableObject {
    enum State: Equatable {
        case idle
        case checking
        case upToDate(version: String)
        case available(DirectMacReleaseInfo)
        case downloading(DirectMacReleaseInfo)
        case staged(DirectMacReleaseInfo)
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
        didSet {
            UserDefaults.standard.set(automaticChecksEnabled, forKey: Self.autoCheckKey)
            if !automaticChecksEnabled { postpone() }
        }
    }
    @Published private(set) var lastChecked: Date?
    private var downloadTask: Task<Void, Never>?
    private var checkTask: Task<Void, Never>?
    private var pending: MacUpdateInstaller?
    private static let installKey = "arya.updates.installOnQuit"
    @Published var automaticInstall = UserDefaults.standard.object(forKey: installKey) as? Bool ?? true {
        didSet {
            UserDefaults.standard.set(automaticInstall, forKey: Self.installKey)
            if !automaticInstall { postpone() }
        }
    }

    func postpone() {
        if case .downloading = state { cancelDownload() }
        pending?.discard()
        pending = nil
        if case let .staged(info) = state { state = .available(info) }
    }

    func installOnQuit() {
        guard let pending else { return }
        do {
            try pending.install()
            pending.preservePreviousCopy()
        } catch {
            pending.discard()
            UserDefaults.standard.removeObject(forKey: Self.lastCheckKey)
        }
    }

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
        checkTask = Task { [weak self] in
            try? await Task.sleep(for: .seconds(4))
            guard !Task.isCancelled, self?.automaticChecksEnabled == true else { return }
            await self?.performCheck(userInitiated: false, openWindow: openWindow)
        }
    }

    func checkNow(openWindow: (() -> Void)? = nil) {
        if pending != nil { openWindow?(); return }
        if case .downloading = state { openWindow?(); return }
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
        if case let .downloading(info) = state {
            state = .available(info)
        }
    }

    func downloadAndInstall(_ info: DirectMacReleaseInfo) {
        guard state == .available(info) else { return }
        state = .downloading(info)
        downloadTask = Task { [weak self] in
            guard let self else { return }
            let fm = FileManager.default
            let folder = fm.temporaryDirectory.appendingPathComponent("AryaUpdate-" + UUID().uuidString)
            let destination = folder.appendingPathComponent("Arya.dmg")
            var manual = false
            defer {
                if !manual {
                    try? fm.removeItem(at: destination)
                    if (try? fm.contentsOfDirectory(atPath: folder.path).isEmpty) == true { try? fm.removeItem(at: folder) }
                }
            }
            do {
                var request = URLRequest(url: info.macURL)
                request.cachePolicy = .reloadIgnoringLocalCacheData
                request.timeoutInterval = 120
                let (file, response) = try await URLSession.shared.download(for: request)
                try Task.checkCancellation()
                guard let http = response as? HTTPURLResponse, http.statusCode == 200 else { throw URLError(.badServerResponse) }
                try fm.createDirectory(at: folder, withIntermediateDirectories: false)
                try fm.moveItem(at: file, to: destination)
                let installed = Bundle.main.bundleURL
                let current = currentVersion
                let candidate = try await Task.detached(priority: .utility) { () -> MacUpdateInstaller? in
                    let bytes = try Data(contentsOf: destination, options: .mappedIfSafe)
                    let digest = SHA256.hash(data: bytes).map { String(format: "%02x", $0) }.joined()
                    guard digest == info.sha256 else {
                        throw NSError(domain: "AryaUpdater", code: 2, userInfo: [NSLocalizedDescriptionKey: "The installer checksum did not match. Arya removed the download."])
                    }
                    guard MacUpdateInstaller.eligible(installed) else { return nil }
                    return try MacUpdateInstaller.stage(dmg: destination, installed: installed, current: current, version: info.version)
                }.value
                if Task.isCancelled { candidate?.discard(); return }
                if let candidate {
                    pending = candidate
                    state = .staged(info)
                } else {
                    manual = true
                    state = .readyToInstall(info, dmgURL: destination)
                    NSWorkspace.shared.open(destination)
                }
            } catch {
                if !Task.isCancelled { state = .failed(error.localizedDescription) }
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
            guard !Task.isCancelled, userInitiated || automaticChecksEnabled else { return }
            let now = Date()
            UserDefaults.standard.set(now.timeIntervalSince1970, forKey: Self.lastCheckKey)
            lastChecked = now
            if let info = DirectMacReleaseFeed.parse(data: data, currentVersion: currentVersion) {
                let skipped = UserDefaults.standard.string(forKey: Self.skippedVersionKey)
                if !userInitiated && skipped == info.version { return }
                state = .available(info)
                if !userInitiated && automaticInstall && MacUpdateInstaller.eligible(Bundle.main.bundleURL) {
                    downloadAndInstall(info)
                } else { openWindow?() }
            } else if userInitiated {
                state = .upToDate(version: currentVersion)
            }
        } catch {
            if userInitiated && !Task.isCancelled {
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
                case .downloading(let info):
                    releaseDetails(info)
                    VStack(alignment: .leading, spacing: 8) {
                        ProgressView()
                        HStack {
                            Text("Downloading and verifying the update…")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                            Spacer()
                            Button("Cancel") { updater.cancelDownload() }
                        }
                    }
                case .staged(let info):
                    releaseDetails(info)
                    Text("Arya will install this update when you quit. Your projects stay open until you’re ready.")
                    Button("Postpone Update") { updater.postpone() }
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
                Toggle("Install updates when I quit Arya", isOn: $updater.automaticInstall)
                    .disabled(!updater.automaticChecksEnabled)
                Text("Arya verifies each update before installing it. Keep Arya in Applications to update automatically. Other locations may require a manual install.")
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
