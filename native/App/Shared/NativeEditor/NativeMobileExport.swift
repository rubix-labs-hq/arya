#if os(iOS)
import BackgroundTasks
import Foundation
import ReelKit
import UIKit

/// Owns a user-started export across foreground and supported background execution.
@MainActor
final class NativeMobileExport: ObservableObject {
    static let shared = NativeMobileExport()
    static let identifier = (Bundle.main.bundleIdentifier ?? "app.reel.ios") + ".export"
    static let minimumExportHeadroomBytes: Int64 = 64 * 1024 * 1024
    private static let continuationGraceSeconds: UInt64 = 15

    @Published private(set) var message = ""
    @Published private(set) var pending = false
    @Published private(set) var running = false
    @Published private(set) var starting = false
    @Published private(set) var scheduledContinuation = false

    private final class WeakSession {
        weak var value: EditorSession?
        init(_ value: EditorSession) { self.value = value }
    }
    private struct TerminalExportFailure: Error {
        let message: String
    }

    /// Multi-window registry keyed by backend identity (plus attached sessions before a project opens)
    /// so iPadOS / Mac Catalyst windows do not overwrite each other's export owner.
    private var sessionsByBackend: [ObjectIdentifier: WeakSession] = [:]
    private var attachedSessions: [ObjectIdentifier: WeakSession] = [:]
    private var worker: Task<Void, Never>?
    private var continuationGraceTask: Task<Void, Never>?
    private var leases: [String: UIBackgroundTaskIdentifier] = [:]
    private var registered: Set<String> = []
    private var fallbackJobs: [String: ReelBackend] = [:]
    private var workerUsesGPU = false
    /// Jobs the person cancelled from the Render queue. Their stored request is discarded.
    private var userCancels: Set<String> = []
    /// Jobs Arya stopped itself (background, expired time). Their stored request stays resumable.
    private var systemStops: Set<String> = []
    private var workerJob: String?
    private var backgroundObserver: NSObjectProtocol?
    #if DEBUG
    var forceForegroundForTesting = false
    #endif
    private struct Request: Codable {
        let id: String
        let bookmark: Data
        let project: String
        let body: String
    }
    private var request: Request?
    private var file: URL {
        let base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        return base.appendingPathComponent("Reel/mobile-export.json")
    }

    private init() {
        request = (try? Data(contentsOf: file)).flatMap { try? JSONDecoder().decode(Request.self, from: $0) }
        pending = request != nil
        if pending { message = "An interrupted export can be resumed from Deliver." }
        #if !targetEnvironment(macCatalyst)
        backgroundObserver = NotificationCenter.default.addObserver(forName: UIApplication.didEnterBackgroundNotification, object: nil, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated { self?.suspendForegroundGPU() }
        }
        #endif
    }

    var supportsGPU: Bool {
        #if DEBUG
        if forceForegroundForTesting { return false }
        #endif
        #if !targetEnvironment(macCatalyst)
        if #available(iOS 26, *) { return BGTaskScheduler.supportedResources.contains(.gpu) }
        #endif
        return false
    }
    private var canRunExport: Bool {
        #if targetEnvironment(macCatalyst)
        // Mac exports continue while another window or application has focus.
        return true
        #else
        return UIApplication.shared.applicationState != .background
        #endif
    }
    var canResume: Bool { pending && !starting && !running && !scheduledContinuation && worker == nil && fallbackJobs.isEmpty }

    func attach(_ session: EditorSession) {
        pruneSessions()
        attachedSessions[ObjectIdentifier(session)] = WeakSession(session)
        if let backend = session.backend {
            sessionsByBackend[ObjectIdentifier(backend)] = WeakSession(session)
        }
    }

    private func registerSession(_ session: EditorSession, for backend: ReelBackend) {
        pruneSessions()
        attachedSessions[ObjectIdentifier(session)] = WeakSession(session)
        sessionsByBackend[ObjectIdentifier(backend)] = WeakSession(session)
    }

    private func pruneSessions() {
        sessionsByBackend = sessionsByBackend.filter { $0.value.value != nil }
        attachedSessions = attachedSessions.filter { $0.value.value != nil }
    }

    private func session(for backend: ReelBackend) -> EditorSession? {
        let key = ObjectIdentifier(backend)
        if let owner = sessionsByBackend[key]?.value, owner.backend === backend {
            return owner
        }
        if let matched = attachedSessions.values.compactMap(\.value).first(where: { $0.backend === backend }) {
            sessionsByBackend[key] = WeakSession(matched)
            return matched
        }
        return nil
    }

    private func session(forFolder folder: URL) -> EditorSession? {
        let target = folder.standardizedFileURL
        for candidate in sessionsByBackend.values.compactMap(\.value) where candidate.backend != nil && candidate.folder?.standardizedFileURL == target {
            return candidate
        }
        for candidate in attachedSessions.values.compactMap(\.value) where candidate.backend != nil && candidate.folder?.standardizedFileURL == target {
            return candidate
        }
        return nil
    }

    private var anyAttachedSession: EditorSession? {
        sessionsByBackend.values.compactMap(\.value).first ?? attachedSessions.values.compactMap(\.value).first
    }

    private func cancelAllReviewOpportunities() {
        var seen = Set<ObjectIdentifier>()
        for candidate in sessionsByBackend.values.compactMap(\.value) + attachedSessions.values.compactMap(\.value) {
            if seen.insert(ObjectIdentifier(candidate)).inserted {
                candidate.nativeEditor.cancelReviewOpportunity()
            }
        }
    }

    /// Estimates output + temporary audio mix buffer headroom (minimum 64 MB).
    static func requiredDiskSpaceBytes(for body: [String: Any]) -> Int64 {
        let from = body.number("from", 0)
        let to = body.number("to", from)
        let duration = (from.isFinite && to.isFinite && to > from) ? min(to - from, 24 * 3600) : 0
        let preset = body.string("preset", "h264-high")
        let width = max(0, min(16_384, body.number("width", 1920)))
        let height = max(0, min(16_384, body.number("height", 1080)))
        let pixelScale = max(0.25, (width * height) / (1920.0 * 1080.0))
        let bytesPerSecond: Double
        switch preset {
        case "prores-4444": bytesPerSecond = 45_000_000 * pixelScale
        case "prores-422hq": bytesPerSecond = 28_000_000 * pixelScale
        case "prores-422": bytesPerSecond = 19_000_000 * pixelScale
        case "png-seq": bytesPerSecond = 25_000_000 * pixelScale
        case "hevc": bytesPerSecond = 2_000_000 * pixelScale
        case "h264-high": bytesPerSecond = 2_500_000 * pixelScale
        case "h264": bytesPerSecond = 1_500_000 * pixelScale
        case "h264-web", "h264-fast": bytesPerSecond = 1_000_000 * pixelScale
        case "gif": bytesPerSecond = 1_200_000 * min(pixelScale, 1)
        case "audio-wav": bytesPerSecond = 384_000
        case "audio-m4a": bytesPerSecond = 32_000
        default: bytesPerSecond = 2_000_000 * pixelScale
        }
        let tempAudioBytes = duration * 384_000
        let estimated = (duration * bytesPerSecond + tempAudioBytes) * 1.15
        guard estimated.isFinite, estimated > 0 else { return minimumExportHeadroomBytes }
        let capped = min(estimated, Double(Int64.max / 2))
        return max(minimumExportHeadroomBytes, Int64(capped.rounded(.up)))
    }

    static func checkAvailableDiskSpace(at folder: URL, for body: [String: Any], availableBytes: ((URL) -> Int64?)? = nil) throws {
        let available: Int64?
        if let availableBytes {
            available = availableBytes(folder)
        } else {
            let values = try? folder.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey, .volumeAvailableCapacityKey])
            let important = values?.volumeAvailableCapacityForImportantUsage
            let regular = values?.volumeAvailableCapacity.map(Int64.init)
            if let important, important > 0 { available = important }
            else if let regular, regular > 0 { available = regular }
            else if let important, important == 0 { available = 0 }
            else if let regular, regular == 0 { available = 0 }
            else { available = nil }
        }
        guard let available else { return }
        let required = requiredDiskSpaceBytes(for: body)
        guard available >= required else {
            let need = ByteCountFormatter.string(fromByteCount: required, countStyle: .file)
            let free = ByteCountFormatter.string(fromByteCount: max(0, available), countStyle: .file)
            throw ReelBackend.APIError("Not enough storage space to export. Need about \(need), with \(free) available. Free up space and try again.")
        }
    }

    static func registerPreflight() {
        #if !targetEnvironment(macCatalyst)
        BGTaskScheduler.shared.register(forTaskWithIdentifier: identifier, using: .main) { task in
            Task { @MainActor in shared.preflight(task) }
        }
        if #available(iOS 26, *), let request = shared.request {
            do { try shared.registerContinuation(request.id) }
            catch { BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: request.id); shared.message = "Background continuation is unavailable. Resume this export from Deliver." }
        }
        if shared.pending { shared.schedulePreflight() }
            #endif
    }

    func start(session: EditorSession, body: [String: Any]) async throws -> [String: Any] {
        session.nativeEditor.cancelReviewOpportunity()
        guard !starting, !pending else {
            // A running export also counts as pending here; only an interrupted one needs Resume or Discard.
            throw ReelBackend.APIError(starting || running || scheduledContinuation || worker != nil || !fallbackJobs.isEmpty
                ? "An export is already running. Start the next one when it finishes."
                : "Finish or discard the pending export before starting another.")
        }
        starting = true; defer { starting = false }
        guard canRunExport else { throw ReelBackend.APIError("Return to Arya before starting a GPU export on this device.") }
        guard !pending, let backend = session.backend, let folder = session.folder,
              let project = await backend.currentProject() else { throw ReelBackend.APIError("Finish or discard the pending export before starting another.") }
        guard session.backend === backend, canRunExport else { throw CancellationError() }
        try Self.checkAvailableDiskSpace(at: folder, for: body)
        registerSession(session, for: backend)
        #if !targetEnvironment(macCatalyst)
        if #available(iOS 26, *), supportsGPU {
            let request = Request(id: Self.identifier + "." + UUID().uuidString, bookmark: try ProjectBookmarks.makeBookmark(folder), project: project, body: JSON(any: body).text)
            try store(request)
            let task = BGContinuedProcessingTaskRequest(identifier: request.id, title: "Export Arya composition", subtitle: body.string("name", "Arya export"))
            task.requiredResources = .gpu; task.strategy = .queue
            do {
                try registerContinuation(request.id)
                try BGTaskScheduler.shared.submit(task)
                scheduledContinuation = true
                armContinuationGraceTimeout(for: request.id)
                message = "Export queued with background GPU support."
                return ["scheduled": true]
            } catch {
                clear()
                message = "Background GPU scheduling is unavailable. Keep Arya active while exporting."
            }
        } else { message = "Keep Arya active while exporting on this device." }
        #else
        message = "Exporting in Arya."
        #endif
        let fallback = Request(id: Self.identifier + "." + UUID().uuidString, bookmark: try ProjectBookmarks.makeBookmark(folder), project: project, body: JSON(any: body).text)
        try store(fallback)
        var spec = body; spec["expectedProject"] = project
        let fields: [String: Any]
        let jobID: String
        do {
            let result = try await backend.handle(method: "POST", path: "/api/export", body: JSON(any: spec).text)
            fields = try JSON.parse(result.text) as? [String: Any] ?? [:]
            jobID = fields.string("id")
            guard !jobID.isEmpty else { throw ReelBackend.APIError("The export did not return a job.") }
        } catch {
            if request?.id == fallback.id { clear() }
            throw error
        }
        guard session.backend === backend else {
            _ = try? await backend.handle(method: "POST", path: "/api/jobs/cancel", body: JSON(any: ["id": jobID]).text)
            if request?.id == fallback.id { clear() }
            throw CancellationError()
        }
        guard canRunExport else {
            _ = try? await backend.handle(method: "POST", path: "/api/jobs/cancel", body: JSON(any: ["id": jobID]).text)
            message = "Return to Arya to resume the export."; throw CancellationError()
        }
        session.nativeEditor.registerExportFeedback(fields)
        protectForegroundJob(backend, id: jobID, requestID: fallback.id)
        return fields
    }

    func resume() {
        guard canResume, let request else { return }
        cancelAllReviewOpportunities()
        guard canRunExport else { message = "Return to Arya to resume the export."; return }
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: request.id)
        running = true; worker = Task { await run(request, task: nil) }
    }

    func discard() {
        guard canResume, let request else { return }
        BGTaskScheduler.shared.cancel(taskRequestWithIdentifier: request.id)
        clear(); message = "Queued export discarded."
    }

    /// The Render queue calls this before it cancels a job, so a cancelled export is not kept
    /// as a pending one that blocks the next export until it is discarded.
    func userCancelled(_ id: String) {
        if fallbackJobs[id] != nil || workerJob == id { userCancels.insert(id) }
    }

    private func armContinuationGraceTimeout(for requestID: String) {
        continuationGraceTask?.cancel()
        continuationGraceTask = Task { [weak self] in
            try? await Task.sleep(nanoseconds: Self.continuationGraceSeconds * 1_000_000_000)
            guard !Task.isCancelled, let self, self.request?.id == requestID,
                  self.scheduledContinuation, !self.running, self.worker == nil else { return }
            self.scheduledContinuation = false
            self.continuationGraceTask = nil
            self.message = "Background GPU export is waiting to launch. Resume or discard it from Deliver."
        }
    }

    @available(iOS 26, *)
    private func registerContinuation(_ id: String) throws {
        guard !registered.contains(id) else { return }
        let accepted = BGTaskScheduler.shared.register(forTaskWithIdentifier: id, using: .main) { task in
            Task { @MainActor in
                guard let request = self.request, request.id == task.identifier, self.worker == nil else { task.setTaskCompleted(success: false); return }
                self.continuationGraceTask?.cancel()
                self.continuationGraceTask = nil
                self.scheduledContinuation = false
                self.running = true
                self.worker = Task { await self.run(request, task: task) }
                task.expirationHandler = { Task { @MainActor in self.worker?.cancel() } }
            }
        }
        guard accepted else { throw ReelBackend.APIError("The background GPU launch handler could not be registered.") }
        registered.insert(id)
    }

    private func run(_ request: Request, task: BGTask?) async {
        var backend: ReelBackend?, owned = false, scoped: URL?, jobID: String?, success = false
        workerUsesGPU = task != nil
        defer {
            continuationGraceTask?.cancel(); continuationGraceTask = nil; scheduledContinuation = false
            worker = nil; workerUsesGPU = false; workerJob = nil; running = false
            task?.setTaskCompleted(success: success)
            if let jobID { fallbackJobs[jobID] = nil; userCancels.remove(jobID); systemStops.remove(jobID) }
        }
        do {
            if task == nil, !canRunExport { throw ReelBackend.APIError("Return to Arya to resume a GPU export.") }
            var stale = false
            let folder = try ProjectBookmarks.resolveBookmark(request.bookmark, stale: &stale)
            if folder.startAccessingSecurityScopedResource() { scoped = folder }
            guard let core = anyAttachedSession?.editor.coreScript
                ?? Bundle.main.url(forResource: "editor", withExtension: nil)?.appendingPathComponent("reel-core.js") else {
                throw ReelBackend.APIError("Missing editor resources.")
            }
            if let matching = session(forFolder: folder), let current = matching.backend {
                backend = current
                registerSession(matching, for: current)
            } else {
                let fresh = try ReelBackend(folder: ProjectFolder(root: folder), coreScript: core) { name, json in
                    guard name == "job" else { return }
                    Task { @MainActor in self.updateProgress(json, requestID: request.id, task: task) }
                }
                backend = fresh; owned = true; try await fresh.start()
            }
            try Task.checkCancellation()
            guard let backend, let current = await backend.currentProject(), Self.sameProject(current, request.project) else { throw ReelBackend.APIError("The queued project changed. Discard this export and start it again with the current timeline.") }
            if task == nil, !canRunExport { throw CancellationError() }
            var spec = try JSON.parse(request.body) as? [String: Any] ?? [:]; spec["expectedProject"] = request.project
            try Self.checkAvailableDiskSpace(at: folder, for: spec)
            let result = try await backend.handle(method: "POST", path: "/api/export", body: JSON(any: spec).text)
            let started = try JSON.parse(result.text) as? [String: Any] ?? [:]
            jobID = started.string("id")
            do {
                let session = self.session(for: backend)
                if session?.backend === backend { session?.nativeEditor.registerExportFeedback(started) }
            }
            guard let jobID, !jobID.isEmpty else { throw ReelBackend.APIError("The export did not return a job.") }
            workerJob = jobID
            if task == nil, !canRunExport { throw CancellationError() }
            if task == nil { fallbackJobs[jobID] = backend }
            message = "Exporting in Arya"
            // Long 4K exports can run past 30 minutes. The background task's expiration ends
            // this loop through cancellation; otherwise it waits for the job to finish.
            while !success {
                try Task.checkCancellation()
                let job = try await backend.handle(method: "GET", path: nativeQuery("/api/jobs/wait", ["id": jobID, "timeout": "1000"]), body: nil)
                updateProgress(job.text, requestID: request.id, task: task)
                let fields = try JSON.parse(job.text) as? [String: Any] ?? [:]
                let state = fields.string("state")
                if state == "done" {
                    let session = self.session(for: backend)
                    if session?.backend === backend { session?.nativeEditor.confirmExportFeedback(fields) }
                    success = true; message = "Export saved to \(fields.string("output"))"; clear(); break
                }
                if state == "failed" || state == "cancelled" {
                    if systemStops.contains(jobID) { throw CancellationError() }
                    let reason = fields.string("error")
                    let fallbackMessage = state == "failed" ? "The export failed. Try again from Deliver." : "Export cancelled."
                    throw TerminalExportFailure(message: reason.isEmpty ? fallbackMessage : reason)
                }
            }
            if !success { throw ReelBackend.APIError("Export timed out. Resume it from Deliver.") }
        } catch {
            if let backend, let jobID { _ = try? await backend.handle(method: "POST", path: "/api/jobs/cancel", body: JSON(any: ["id": jobID]).text) }
            let byUser = jobID.map { userCancels.contains($0) } ?? false
            let bySystem = jobID.map { systemStops.contains($0) } ?? false
            if byUser, self.request?.id == request.id {
                clear(); message = "Export cancelled."
            } else if let failure = error as? TerminalExportFailure, !bySystem {
                if self.request?.id == request.id { clear() }
                message = failure.message
            } else {
                message = error is CancellationError ? "Background time expired. Resume the export from Deliver." : error.localizedDescription
                schedulePreflight()
            }
        }
        if owned { await backend?.stop() }
        scoped?.stopAccessingSecurityScopedResource()
    }

    private func updateProgress(_ json: String, requestID: String, task: BGTask?) {
        #if !targetEnvironment(macCatalyst)
        guard request?.id == requestID, let fields = try? JSON.parse(json) as? [String: Any] else { return }
        if #available(iOS 26, *), let task = task as? BGContinuedProcessingTask {
            task.progress.totalUnitCount = 1000
            task.progress.completedUnitCount = Int64(min(1, max(0, fields.number("progress"))) * 1000)
        }
            #endif
    }

    private func preflight(_ task: BGTask) {
        guard let request, worker == nil else { task.setTaskCompleted(success: true); return }
        let work = Task {
            var backend: ReelBackend?, scoped: URL?, success = false
            defer { task.setTaskCompleted(success: success) }
            do {
                var stale = false
                let folder = try ProjectBookmarks.resolveBookmark(request.bookmark, stale: &stale)
                if folder.startAccessingSecurityScopedResource() { scoped = folder }
                guard let root = Bundle.main.url(forResource: "editor", withExtension: nil) else { throw ReelBackend.APIError("Missing editor resources.") }
                let fresh = try ReelBackend(folder: ProjectFolder(root: folder), coreScript: root.appendingPathComponent("reel-core.js")) { _, _ in }
                backend = fresh; try await fresh.start(); try Task.checkCancellation()
                guard let current = await fresh.currentProject(), Self.sameProject(current, request.project) else { throw ReelBackend.APIError("The queued project changed.") }
                let body = try JSON.parse(request.body) as? [String: Any] ?? [:]
                let from = body.number("from"), to = min(body.number("to", from + 5), from + 5)
                let audio = try await fresh.renderAudio(from: from, to: max(from + 0.1, to), comp: body["comp"] as? String)
                try? FileManager.default.removeItem(at: audio)
                success = true; message = "Export sources checked. Resume the export from Deliver."
            } catch { message = error.localizedDescription }
            await backend?.stop(); scoped?.stopAccessingSecurityScopedResource()
        }
        task.expirationHandler = { work.cancel() }
    }

    private func protectForegroundJob(_ backend: ReelBackend, id: String, requestID: String) {
        guard !id.isEmpty else { return }
        fallbackJobs[id] = backend
        running = true
        #if !targetEnvironment(macCatalyst)
        leases[id] = UIApplication.shared.beginBackgroundTask(withName: "Arya export") {
            Task { @MainActor in
                self.systemStops.insert(id)
                _ = try? await backend.handle(method: "POST", path: "/api/jobs/cancel", body: JSON(any: ["id": id]).text)
                self.endLease(id); self.message = "Background time expired. Resume the export from Deliver."
            }
        }
        #endif
        Task {
            var completed = false, ended = false
            var terminalState = "", terminalError = ""
            // Wait as long as the job runs. The background-task expiration handler above cancels
            // the job if the system ends Arya's time.
            while true {
                guard let json = try? await backend.handle(method: "GET", path: nativeQuery("/api/jobs/wait", ["id": id, "timeout": "1000"]), body: nil),
                      let job = try? JSON.parse(json.text) as? [String: Any] else { break }
                let state = job.string("state")
                if state == "done" {
                    let session = self.session(for: backend)
                    if session?.backend === backend { session?.nativeEditor.confirmExportFeedback(job) }
                    completed = true
                    if request?.id == requestID { clear(); message = "Export saved to \(job.string("output"))" }
                    break
                }
                if !["queued", "running"].contains(state) {
                    ended = !state.isEmpty
                    terminalState = state
                    terminalError = job.string("error")
                    break
                }
            }
            if !completed { _ = try? await backend.handle(method: "POST", path: "/api/jobs/cancel", body: JSON(any: ["id": id]).text) }
            // Reserve resumable pending strictly for system/background interruptions (bySystem).
            // User cancels and terminal failures clear the stored request so future exports stay unblocked.
            let byUser = userCancels.remove(id) != nil, bySystem = systemStops.remove(id) != nil
            if !completed, request?.id == requestID {
                if byUser {
                    clear(); message = "Export cancelled."
                } else if !bySystem {
                    clear()
                    if terminalState == "failed" {
                        message = terminalError.isEmpty ? "The export failed. Try again from Deliver." : terminalError
                    } else if terminalState == "cancelled" {
                        message = terminalError.isEmpty ? "Export cancelled." : terminalError
                    } else if ended {
                        message = terminalError.isEmpty ? "The export did not finish. Try again from Deliver." : terminalError
                    }
                }
            }
            fallbackJobs[id] = nil
            running = false
            endLease(id)
        }
    }

    private func suspendForegroundGPU() {
        guard !fallbackJobs.isEmpty else { return }
        if !workerUsesGPU { worker?.cancel() }
        for (id, backend) in fallbackJobs {
            systemStops.insert(id)
            Task {
                _ = try? await backend.handle(method: "POST", path: "/api/jobs/cancel", body: JSON(any: ["id": id]).text)
                endLease(id)
            }
        }
        message = "Export paused when Arya entered the background. Resume it from Deliver."
        schedulePreflight()
    }

    private func endLease(_ id: String) { if let lease = leases.removeValue(forKey: id), lease != .invalid { UIApplication.shared.endBackgroundTask(lease) } }
    private func schedulePreflight() {
        #if !targetEnvironment(macCatalyst)
        guard pending else { return }
        let task = BGProcessingTaskRequest(identifier: Self.identifier)
        task.requiresExternalPower = true; task.requiresNetworkConnectivity = false
        task.earliestBeginDate = Date(timeIntervalSinceNow: 60)
        try? BGTaskScheduler.shared.submit(task)
            #endif
    }
    private func store(_ value: Request) throws {
        try FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
        try JSONEncoder().encode(value).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        request = value; pending = true
    }
    private func clear() {
        continuationGraceTask?.cancel(); continuationGraceTask = nil; scheduledContinuation = false
        try? FileManager.default.removeItem(at: file); request = nil; pending = false
    }
    private static func sameProject(_ a: String, _ b: String) -> Bool {
        guard let left = try? JSONSerialization.jsonObject(with: Data(a.utf8)) as? NSDictionary,
              let right = try? JSONSerialization.jsonObject(with: Data(b.utf8)) as? NSDictionary else { return false }
        return left == right
    }
}

final class NativeMobileAppDelegate: NSObject, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        NativeMobileExport.registerPreflight()
        DispatchQueue.global(qos: .utility).async {
            NativePhotosImportCleanup.pruneStaleTemporaryDirectories()
        }
        return true
    }
}
#endif
