import ReelKit
import SwiftUI
import UIKit
import UniformTypeIdentifiers
import WebKit

// BEGIN PROJECT PICKER OUTCOME
/// Cancelling the picker is expected; access/provider failures need a visible outcome.
enum NativeProjectPickerOutcome {
    static func folder(_ result: Result<URL, Error>) throws -> URL? {
        switch result {
        case .success(let url): return url
        case .failure(let error):
            let cocoa = error as NSError
            if error is CancellationError || (cocoa.domain == NSCocoaErrorDomain && cocoa.code == NSUserCancelledError) { return nil }
            throw error
        }
    }
}
// END PROJECT PICKER OUTCOME

// BEGIN MOBILE PRESENTATION REQUESTS
/// A callback can finish only the presentation that started it.
struct NativeMobilePresentation {
    struct PickerRequest: Equatable {
        let id = UUID()
        let sessionID: String
    }
    struct SheetRequest: Identifiable, Equatable {
        enum Kind: Equatable { case newProject, assistantSettings, gettingStarted, whatsNew, support, feedback }
        let id = UUID()
        let kind: Kind
    }
    private(set) var picker: PickerRequest?
    private(set) var pickerPresented = false
    private(set) var sheet: SheetRequest?

    mutating func presentPicker(sessionID: String) {
        sheet = nil
        picker = PickerRequest(sessionID: sessionID)
        pickerPresented = true
    }
    mutating func setPickerPresented(_ presented: Bool, request: PickerRequest?) {
        guard let request, picker?.id == request.id else { return }
        pickerPresented = presented
        // SwiftUI may dismiss before delivering the result. Retain its request until completion.
    }
    func isCurrentPicker(_ request: PickerRequest?) -> Bool {
        guard let request else { return false }
        return picker?.id == request.id
    }
    mutating func finishPicker(_ request: PickerRequest?, sessionID: String) -> Bool {
        guard let request, picker?.id == request.id else { return false }
        picker = nil; pickerPresented = false
        return request.sessionID == sessionID
    }
    mutating func presentSheet(_ kind: SheetRequest.Kind) {
        picker = nil; pickerPresented = false
        if kind == .assistantSettings, sheet?.kind == .assistantSettings { return }
        sheet = SheetRequest(kind: kind)
    }
    func isCurrentSheet(_ request: SheetRequest) -> Bool { sheet?.id == request.id }
    mutating func dismissSheet(_ request: SheetRequest?) {
        guard let request, sheet?.id == request.id else { return }
        sheet = nil
    }
    mutating func projectRouteChanged() {
        picker = nil; pickerPresented = false
        if sheet?.kind == .newProject { sheet = nil }
    }
    mutating func invalidateStalePicker(sessionID: String) {
        if let picker, picker.sessionID != sessionID { self.picker = nil; pickerPresented = false }
    }
}
// END MOBILE PRESENTATION REQUESTS

/// Keep the originating request on the importer instance, including a late result.
private struct NativeMobileProjectPicker: View {
    let request: NativeMobilePresentation.PickerRequest
    @Binding var isPresented: Bool
    var completed: @MainActor (NativeMobilePresentation.PickerRequest, Result<URL, Error>) -> Void

    var body: some View {
        Color.clear
            .fileImporter(isPresented: $isPresented, allowedContentTypes: [.folder]) { result in
                completed(request, result)
            }
            .allowsHitTesting(false)
    }
}

/// Rotates the active session ID across long iOS suspend/resume cycles (4h gap or new calendar day).
/// Only the App Store target builds this ledger.
@MainActor
enum NativeReviewPromptLedger {
    private static let key = "review.prompt.state"
    private static var sessionTracker = ReviewPromptSession()
    static var session: String { sessionTracker.id }
    private static var paywalls = 0
    private static var dismissedPaywall = false
    private static let suppressed = ReviewPromptPolicy.suppressed(
        arguments: CommandLine.arguments, environment: ProcessInfo.processInfo.environment
    )

    static func appDidBecomeActive(now: Date = Date()) {
        if sessionTracker.rotateIfNeeded(now: now) {
            dismissedPaywall = false
        }
    }

    static func appWillLeaveForeground(now: Date = Date()) {
        sessionTracker.noteActivity(at: now)
    }

    static func paywallOpened() { paywalls += 1 }
    static func paywallClosed(purchased: Bool) {
        paywalls = max(0, paywalls - 1)
        if !purchased { dismissedPaywall = true }
    }

    private static var state: ReviewPromptState {
        ReviewPromptPolicy.decode(UserDefaults.standard.data(forKey: key))
    }

    private static func save(_ state: ReviewPromptState) -> Bool {
        guard let data = try? JSONEncoder().encode(state) else { return false }
        UserDefaults.standard.set(data, forKey: key)
        return true
    }

    static func successfulExport(output: String) -> Bool {
        guard !suppressed, NativeProStore.shared.isProductionAppStore else { return false }
        var state = state
        guard ReviewPromptPolicy.recordVideoExport(&state, session: session, succeeded: true, output: output) else { return false }
        return save(state)
    }

    /// Claim and invoke synchronously on the main actor so two windows cannot spend the same request.
    static func requestIfEligible(_ request: () -> Void) {
        let store = NativeProStore.shared
        guard !suppressed, store.isProductionAppStore, !store.isBusy, store.pendingIntent == nil,
              paywalls == 0, !dismissedPaywall,
              let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String else { return }
        var state = state
        let now = Date()
        guard ReviewPromptPolicy.canRequest(state: state, session: session, now: now, version: version) else { return }
        ReviewPromptPolicy.recordRequest(&state, now: now, version: version)
        if save(state) { request() }
    }
}

@main
struct ReelIOSApp: App {
    @UIApplicationDelegateAdaptor(NativeMobileAppDelegate.self) private var appDelegate
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var session = EditorSession(platform: nil)
    @State private var presentation = NativeMobilePresentation()
    /// The same stored flag the editor reads, so the View menu names what it will do.
    @AppStorage("editor.layout.assistantVisible") private var assistantVisible = false

    init() {
        // Turns on the App Store export rule and starts the purchase listener. StoreKit delivers
        // unfinished transactions only to a listener running at launch.
        NativeProStore.shared.start()
    }

    var body: some Scene {
        WindowGroup {
            let sheetRequest = presentation.sheet
            ContentView(session: session,
                        openFolder: { presentation.presentPicker(sessionID: session.sessionID) },
                        newProject: { presentation.presentSheet(.newProject) },
                        openAssistantSettings: { presentation.presentSheet(.assistantSettings) },
                        openSupport: { presentation.presentSheet(.support) })
                .background {
                    if let request = presentation.picker {
                        NativeMobileProjectPicker(request: request, isPresented: pickerBinding(request), completed: finishPicker)
                            .id(request.id)
                    }
                }
                .onOpenURL { url in
                    if url.isFileURL { presentation.projectRouteChanged(); session.open(url) }
                    else if url.scheme?.lowercased() == "reelcompanion" {
                        do {
                            try session.assistant.stageMobileCompanionOffer(url)
                            presentation.presentSheet(.assistantSettings)
                        } catch { session.error = error.localizedDescription }
                    }
                }
                .onContinueUserActivity(NativeHandoff.type) { activity in
                    guard NativeHandoff.folder(from: activity) != nil else { session.continueProject(activity); return }
                    presentation.projectRouteChanged()
                    session.continueProject(activity)
                }
                .onChange(of: session.sessionID) { _, value in
                    presentation.invalidateStalePicker(sessionID: value)
                    NativeMobileExport.shared.attach(session)
                }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active {
                        NativeReviewPromptLedger.appDidBecomeActive()
                        Task { await NativeProStore.shared.refreshAccess() }
                    } else {
                        NativeReviewPromptLedger.appWillLeaveForeground()
                    }
                }
                .onReceive(NativeProStore.shared.$pendingIntent) { intent in
                    if intent != nil { presentation.presentSheet(.support) }
                }
                .onAppear {
                    NativeMobileExport.shared.attach(session)
                    if NativeWhatsNewTracker.shouldPresentAfterUpgrade() {
                        presentation.presentSheet(.whatsNew)
                    }
                    #if DEBUG
                    Automation.start(session) {}
                    switch Automation.value("--present") {
                    case "pro": presentation.presentSheet(.support)
                    case "assistantSettings": presentation.presentSheet(.assistantSettings)
                    default: break
                    }
                    NativeEditorSmoke.start(session) {}
                    #endif
                }
                .overlay(alignment: .topTrailing) {
                    if session.folder != nil, session.useWebEditor {
                        Menu {
                            Button("Open Project Folder…") { presentation.presentPicker(sessionID: session.sessionID) }
                            Button("Close Project") { presentation.projectRouteChanged(); session.close() }
                            Button("Recover saved project…") { session.offerProjectRecovery() }
                            Button("Assistant settings") { presentation.presentSheet(.assistantSettings) }
                            Button("Getting started") { presentation.presentSheet(.gettingStarted) }
                            Button("What's New") { presentation.presentSheet(.whatsNew) }
                            Button("Arya Pro") { presentation.presentSheet(.support) }
                            Button("Send feedback") { presentation.presentSheet(.feedback) }
                            Button("Native editor") { session.useWebEditor = false }
                        } label: {
                            Image(systemName: "folder").padding(10)
                        }
                        .padding(.trailing, 64)
                    }
                }
                .sheet(item: sheetBinding(sheetRequest)) { route in
                    switch route.kind {
                    case .newProject:
                        NativeNewProjectSheet(session: session,
                            isPresented: { presentation.isCurrentSheet(route) },
                            onDismiss: { presentation.dismissSheet(route) })
                            .preferredColorScheme(.dark).tint(NativeEditorStyle.accent)
                            .id(route.id)
                    case .assistantSettings:
                        NavigationStack {
                            NativeAssistantSettings(assistant: session.assistant)
                                .navigationTitle("Assistant")
                                .toolbar { Button("Done") { presentation.dismissSheet(route) } }
                        }
                        .preferredColorScheme(.dark).tint(NativeEditorStyle.accent)
                        .id(route.id)
                    case .gettingStarted:
                        NativeGettingStartedSheet(onDismiss: { presentation.dismissSheet(route) })
                            .preferredColorScheme(.dark).tint(NativeEditorStyle.accent)
                            .id(route.id)
                    case .whatsNew:
                        NativeWhatsNewSheet(onDismiss: { presentation.dismissSheet(route) })
                            .id(route.id)
                    case .support:
                        NavigationStack {
                            NativeProView(store: .shared)
                                .toolbar { Button("Done") { presentation.dismissSheet(route) } }
                        }
                        .preferredColorScheme(.dark).tint(NativeEditorStyle.accent)
                        .id(route.id)
                    case .feedback:
                        NativeFeedbackSheet(onDismiss: { presentation.dismissSheet(route) })
                            .preferredColorScheme(.dark).tint(NativeEditorStyle.accent)
                            .id(route.id)
                    }
                }
        }
        .commands {
            CommandGroup(replacing: .help) {
                Button("Arya Getting started") { presentation.presentSheet(.gettingStarted) }
                Button("What's New in Arya…") { presentation.presentSheet(.whatsNew) }
                Button("Arya Pro") { presentation.presentSheet(.support) }
                Button("Send Feedback…") { presentation.presentSheet(.feedback) }
            }
            CommandGroup(replacing: .newItem) {
                Button("New Project…") { presentation.presentSheet(.newProject) }.keyboardShortcut("n")
                Button("Open Project Folder…") { presentation.presentPicker(sessionID: session.sessionID) }.keyboardShortcut("o")
                Menu("Open Recent") {
                    ForEach(session.recents) { recent in
                        Button(recent.name) { session.open(recent: recent) }
                    }
                }
                .disabled(session.recents.isEmpty)
                Divider()
                Button("Import Media…") { session.nativeEditor.showFiles = true }
                    .keyboardShortcut("i", modifiers: [.command, .shift])
                    .disabled(session.folder == nil || session.useWebEditor)
                Button("Recover Saved Project…") { session.offerProjectRecovery() }
                    .disabled(session.folder == nil)
                Button("Close Project") { presentation.projectRouteChanged(); session.close() }
                    .keyboardShortcut("w", modifiers: [.command, .shift])
                    .disabled(session.folder == nil)
            }
            CommandGroup(replacing: .undoRedo) {
                Button("Undo") { session.undo(redo: false) }.keyboardShortcut("z")
                    .disabled(session.folder == nil)
                Button("Redo") { session.undo(redo: true) }.keyboardShortcut("z", modifiers: [.command, .shift])
                    .disabled(session.folder == nil)
            }
            // On an iPad and on Mac Catalyst the View menu owns Option-Command-A, as on the Mac.
            // The toolbar button carries no second copy, which made the key do nothing after a click.
            CommandGroup(after: .toolbar) {
                Button(assistantVisible || session.nativeMenu.compactAssistantOpen ? "Hide Assistant" : "Show Assistant", action: toggleAssistant)
                    .keyboardShortcut(session.useWebEditor || !NativeAssistantShortcut.menuOwnsKey ? nil : NativeAssistantShortcut.key)
                    .disabled(session.folder == nil || session.useWebEditor)
                Divider()
                ForEach(NativePanel.workflow) { page in
                    Button("\(page.name) Page") { session.showPage(page.rawValue) }.disabled(session.folder == nil)
                }
            }
            CommandMenu("Timeline") {
                Group {
                    Button("Play or Pause") { runTimelineCommand { session.nativeEditor.togglePlayback() } }
                    Button("Split at Playhead") { runTimelineCommand { session.nativeEditor.split() } }
                        .keyboardShortcut(session.useWebEditor ? nil : KeyboardShortcut("b", modifiers: [.command]))
                    Button("Delete Selected Clip") { runTimelineCommand { session.nativeEditor.delete() } }
                        .disabled(!session.useWebEditor && !session.nativeMenu.hasSelection)
                    Button("Ripple Delete") { runTimelineCommand { session.nativeEditor.delete(ripple: true) } }
                        .disabled(!session.useWebEditor && !session.nativeMenu.hasSelection)
                    Button("Previous Frame") { runTimelineCommand { session.nativeEditor.step(-1) } }
                    Button("Next Frame") { runTimelineCommand { session.nativeEditor.step(1) } }
                    Divider()
                    Button("Duplicate Selected Clips") { runTimelineCommand { session.nativeEditor.duplicate() } }
                        .keyboardShortcut(session.useWebEditor ? nil : KeyboardShortcut("d", modifiers: [.command]))
                        .disabled(!session.useWebEditor && !session.nativeMenu.hasSelection)
                    Button("Export…") { runTimelineCommand { session.nativeEditor.requestedWorkspace = .deliver } }
                        .keyboardShortcut(session.useWebEditor ? nil : KeyboardShortcut("e", modifiers: [.command]))
                    Divider()
                    Button("Copy Timeline Selection") {
                        runTimelineCommand {
                            guard let capture = session.nativeEditor.clipboardActionCapture() else { return }
                            session.nativeEditor.copyTimelineSelection(cut: false, expected: capture)
                        }
                    }
                    .disabled(!session.useWebEditor && !session.nativeMenu.canCopy)
                    Button("Cut Timeline Selection") {
                        runTimelineCommand {
                            guard let capture = session.nativeEditor.clipboardActionCapture() else { return }
                            session.nativeEditor.copyTimelineSelection(cut: true, expected: capture)
                        }
                    }
                    .disabled(!session.useWebEditor && !session.nativeMenu.canCopy)
                    Button("Paste Timeline Clips") {
                        runTimelineCommand {
                            guard let capture = session.nativeEditor.clipboardActionCapture() else { return }
                            session.nativeEditor.pasteTimelineClipboard(expected: capture)
                        }
                    }
                    .disabled(!session.useWebEditor && !session.nativeMenu.canPaste)
                    Button("Match Frame") {
                        runTimelineCommand {
                            do {
                                let capture = try session.nativeEditor.captureMatchFrame()
                                session.nativeEditor.matchFrame(capture)
                            } catch { session.nativeEditor.status = error.localizedDescription }
                        }
                    }
                    .disabled(!session.useWebEditor && !session.nativeMenu.canMatchFrame)
                    Divider()
                    Button("Turn Skimming On or Off") {
                        runTimelineCommand {
                            session.nativeEditor.skimmingEnabled.toggle()
                            session.nativeEditor.status = session.nativeEditor.skimmingEnabled ? "Skimming is on" : "Skimming is off"
                        }
                    }
                    Button("Turn Magnetic Timeline On or Off") {
                        runTimelineCommand {
                            session.nativeEditor.magneticTimeline.toggle()
                            session.nativeEditor.status = session.nativeEditor.magneticTimeline ? "Magnetic timeline is on" : "Magnetic timeline is off"
                        }
                    }
                }
                .disabled(session.folder == nil || session.useWebEditor)
            }
        }
    }

    private func runTimelineCommand(_ action: () -> Void) {
        guard session.folder != nil, session.error == nil, !session.useWebEditor,
              presentation.sheet == nil, presentation.picker == nil,
              presentedControllers() == 0, !isTextInputActive() else { return }
        action()
    }

    private func isTextInputActive() -> Bool { EditorSession.focusedTextInput() != nil }

    /// Runs only with nothing presented over the editor, except the compact assistant's own sheet.
    private func toggleAssistant() {
        guard session.folder != nil, session.error == nil, !session.useWebEditor, presentation.sheet == nil, presentation.picker == nil,
              NativeAssistantShortcut.permits(presented: presentedControllers(), compactAssistantOpen: session.nativeMenu.compactAssistantOpen) else { return }
        session.nativeEditor.assistantToggleRequests += 1
    }

    private func presentedControllers() -> Int {
        let window = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }.flatMap(\.windows).first { $0.isKeyWindow }
        var count = 0
        var next = window?.rootViewController?.presentedViewController
        while let controller = next { count += 1; next = controller.presentedViewController }
        return count
    }

    private func pickerBinding(_ request: NativeMobilePresentation.PickerRequest?) -> Binding<Bool> {
        Binding(get: { presentation.isCurrentPicker(request) && presentation.pickerPresented },
                set: { presentation.setPickerPresented($0, request: request) })
    }
    private func sheetBinding(_ request: NativeMobilePresentation.SheetRequest?) -> Binding<NativeMobilePresentation.SheetRequest?> {
        Binding(get: { presentation.sheet }, set: { if $0 == nil { presentation.dismissSheet(request) } })
    }
    private func finishPicker(_ request: NativeMobilePresentation.PickerRequest, result: Result<URL, Error>) {
        guard presentation.finishPicker(request, sessionID: session.sessionID) else { return }
        do {
            guard let url = try NativeProjectPickerOutcome.folder(result) else { return }
            session.open(url)
        } catch {
            session.error = "Could not choose a project folder: \(error.localizedDescription)"
        }
    }
}

/// The editor's web view; drops arrive in the page and upload through host.js.
final class ReelWebView: WKWebView {}

/// Dialogs and links for the web view, iOS versions.
@MainActor
enum Platform {
    static func openExternal(_ url: URL) { UIApplication.shared.open(url) }

    static func alert(_ message: String, in view: UIView, done: @escaping () -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in done() })
        present(alert, from: view) { done() }
    }

    static func confirm(_ message: String, in view: UIView, done: @escaping (Bool) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in done(false) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in done(true) })
        present(alert, from: view) { done(false) }
    }

    static func prompt(_ message: String, defaultText: String, in view: UIView, done: @escaping (String?) -> Void) {
        let alert = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        alert.addTextField { $0.text = defaultText }
        alert.addAction(UIAlertAction(title: "Cancel", style: .cancel) { _ in done(nil) })
        alert.addAction(UIAlertAction(title: "OK", style: .default) { _ in done(alert.textFields?.first?.text) })
        present(alert, from: view) { done(nil) }
    }

    private static func present(_ alert: UIAlertController, from view: UIView, otherwise: () -> Void) {
        var top = view.window?.rootViewController
        while let next = top?.presentedViewController { top = next }
        guard let top else { return otherwise() }
        top.present(alert, animated: true)
    }
}
