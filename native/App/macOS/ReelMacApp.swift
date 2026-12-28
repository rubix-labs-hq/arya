import AppKit
import ReelKit
import SwiftUI
import UniformTypeIdentifiers

@main
struct ReelMacApp: App {
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var appDelegate
    @StateObject private var session = EditorSession(platform: MacPlatform())
    @Environment(\.openWindow) private var openWindow
    @FocusedValue(\.panelOwnsEditingKeys) private var panelOwnsEditingKeys
    /// Option reveals the developer entries of the View menu, as it does in the workspace menu.
    @ObservedObject private var optionKey = NativeOptionKey.shared
    /// The same stored flag the editor reads, so the menu item names what it will do.
    @AppStorage("editor.layout.assistantVisible") private var assistantVisible = false

    #if DEBUG
    init() {
        // AppKit reads a launch argument that follows a flag with no value as a file to open
        // (the size in `--assistant-panel --window-size 1440x900`), and an app launched to open
        // a file gets no window. The automation flags are never files.
        UserDefaults.standard.register(defaults: ["NSTreatUnknownArgumentsAsOpen": "NO"])
    }
    #endif

    var body: some Scene {
        Window("Arya", id: "main") {
            ContentView(session: session, openFolder: openFolder, newProject: newProject)
                .frame(minWidth: 960, minHeight: 600)
                .background(MacEditorWindowAnchor {
                    appDelegate.editorWindow = $0
                    #if DEBUG
                    NativeEditorSmoke.registerFirstUseWindow($0, session: session)
                    #endif
                })
                .onAppear(perform: launch)
                .onOpenURL { url in if url.isFileURL { session.open(url) } else { _ = session.assistant.acceptPairingURL(url) } }
                .onContinueUserActivity(NativeHandoff.type) { session.continueProject($0) }
                .navigationTitle(session.folder?.lastPathComponent ?? "Arya")
        }
        .defaultSize(width: 1440, height: 900)
        .commands { commands }
        Window("Getting started", id: "getting-started") {
            NavigationStack { NativeGettingStartedView() }
                .frame(minWidth: 420, minHeight: 360)
                .preferredColorScheme(.dark).tint(NativeEditorStyle.accent)
        }
        .defaultSize(width: 640, height: 680)
        Window("Send Feedback", id: "feedback") {
            NavigationStack { NativeFeedbackView() }
                .frame(minWidth: 440, minHeight: 500)
                .preferredColorScheme(.dark).tint(NativeEditorStyle.accent)
        }
        .defaultSize(width: 560, height: 620)
        Window("What's New", id: "whats-new") {
            NavigationStack { NativeWhatsNewView() }
                .frame(minWidth: 480, minHeight: 420)
                .preferredColorScheme(.dark).tint(NativeEditorStyle.accent)
        }
        .defaultSize(width: 600, height: 560)
        #if ARYA_DIRECT_DISTRIBUTION
        Window("Software Update", id: "software-update") {
            NavigationStack { NativeMacUpdateWindowView(updater: NativeMacUpdater.shared) }
                .frame(minWidth: 460, minHeight: 340)
                .preferredColorScheme(.dark).tint(NativeEditorStyle.accent)
        }
        .defaultSize(width: 540, height: 460)
        #endif
        Settings {
            TabView {
                NativeAssistantSettings(assistant: session.assistant).tabItem { Label("Assistant", systemImage: "text.bubble") }
                NativeFigmaSettings(figma: session.figma).tabItem { Label("Figma", systemImage: "square.stack") }
                NavigationStack { NativeGettingStartedView() }.tabItem { Label("Getting started", systemImage: "questionmark.circle") }
                NavigationStack { NativeFeedbackView() }.tabItem { Label("Feedback", systemImage: "bubble.left.and.text.bubble.right") }
                #if ARYA_DIRECT_DISTRIBUTION
                NativeUpdatesSettingsView(updater: NativeMacUpdater.shared, openUpdateWindow: { openWindow(id: "software-update") })
                    .tabItem { Label("Updates", systemImage: "arrow.down.circle") }
                NativeSupportLinkView().tabItem { Label("Support Arya", systemImage: "heart") }
                #endif
            }.frame(width: 600, height: 500)
            // The accent is a light gold. Keep Settings dark like the editor so its text stays readable.
            .preferredColorScheme(.dark)
            .tint(NativeEditorStyle.accent)
        }
    }

    @CommandsBuilder private var commands: some Commands {
        #if ARYA_DIRECT_DISTRIBUTION
        CommandGroup(after: .appInfo) {
            Button("Check for Updates…") {
                openWindow(id: "software-update")
                NativeMacUpdater.shared.checkNow()
            }
        }
        #endif
        CommandGroup(replacing: .help) {
            Button("Arya Getting started") { openWindow(id: "getting-started") }
            Button("What's New in Arya…") { openWindow(id: "whats-new") }
            Button("Send Feedback…") { openWindow(id: "feedback") }
            #if ARYA_DIRECT_DISTRIBUTION
            Button("Support Arya…") { NativeSupportLink.open() }
            #endif
        }
        CommandGroup(replacing: .newItem) {
            Button("New Project…", action: newProject).keyboardShortcut("n")
            Button("Open Project Folder…", action: openFolder).keyboardShortcut("o")
            Menu("Open Recent") {
                ForEach(session.recents) { recent in
                    Button(recent.name) { session.open(recent: recent) }
                }
            }
            .disabled(session.recents.isEmpty)
            Divider()
            Button("Import Media…", action: importMedia).keyboardShortcut("i", modifiers: [.command, .shift])
                .disabled(session.folder == nil)
            Button("Show Project in Finder") {
                if let folder = session.folder { NSWorkspace.shared.activateFileViewerSelecting([folder]) }
            }
            .disabled(session.folder == nil)
            Button("Recover Saved Project…") { session.offerProjectRecovery() }.disabled(session.folder == nil)
            Button("Close Project") { session.close() }
                .keyboardShortcut("w", modifiers: [.command, .shift])
                .disabled(session.folder == nil)
        }
        CommandGroup(replacing: .undoRedo) {
            Button("Undo") { session.undo(redo: false) }.keyboardShortcut("z")
                .disabled(session.folder == nil)
            Button("Redo") { session.undo(redo: true) }.keyboardShortcut("z", modifiers: [.command, .shift])
                .disabled(session.folder == nil)
        }
        CommandGroup(after: .toolbar) {
            // Option-Command-A lives here, not on the toolbar button, so it works after a click on that button.
            Button(assistantVisible ? "Hide Assistant" : "Show Assistant", action: toggleAssistant)
                .keyboardShortcut(editorShortcut("a", modifiers: [.command, .option]))
                .disabled(session.folder == nil || session.useWebEditor)
            Divider()
            ForEach(NativePanel.workflow) { page in
                Button("\(page.name) Page") { session.showPage(page.rawValue) }.disabled(session.folder == nil)
            }
            // The browser editor is a development aid, under the same rule as the workspace menu.
            if NativeDeveloperOptions.visible(optionHeld: optionKey.held, webEditorInUse: session.useWebEditor) {
                Toggle("Web Editor", isOn: $session.useWebEditor).disabled(session.folder == nil)
                Divider()
                Button("Reload Editor") { session.reloadEditor() }
                    .keyboardShortcut("r", modifiers: [.command, .option])
                    .disabled(session.folder == nil)
            }
        }
        CommandMenu("Timeline") {
            Group {
                Button("Play or Pause") { performEditorCommand(.playPause) }.keyboardShortcut(editorShortcut(.space, modifiers: []))
                Button("Split at Playhead") { performEditorCommand(.split) }.keyboardShortcut(editorShortcut("b", modifiers: [.command]))
                Button("Delete Selected Clip") { performEditorCommand(.delete) }.keyboardShortcut(timelineKeyShortcut(.delete, modifiers: []))
                    .disabled(!session.useWebEditor && !session.nativeMenu.hasSelection)
                Button("Ripple Delete") { performEditorCommand(.rippleDelete) }.keyboardShortcut(timelineKeyShortcut(.delete, modifiers: [.shift]))
                    .disabled(!session.useWebEditor && !session.nativeMenu.hasSelection)
                Button("Previous Frame") { performEditorCommand(.previousFrame) }.keyboardShortcut(timelineKeyShortcut(.leftArrow, modifiers: []))
                Button("Next Frame") { performEditorCommand(.nextFrame) }.keyboardShortcut(timelineKeyShortcut(.rightArrow, modifiers: []))
                Divider()
                Button("Duplicate Selected Clips") { performEditorCommand(.duplicate) }.keyboardShortcut(editorShortcut("d", modifiers: [.command]))
                    .disabled(!session.useWebEditor && !session.nativeMenu.hasSelection)
                Button("Export…") { performEditorCommand(.export) }.keyboardShortcut(editorShortcut("e", modifiers: [.command]))
                Divider()
                // The standard Edit menu and its Cmd-C/X/V shortcuts remain responder-owned.
                Button("Copy Timeline Selection") { performEditorCommand(.copy) }
                    .disabled(!session.useWebEditor && !session.nativeMenu.canCopy)
                Button("Cut Timeline Selection") { performEditorCommand(.cut) }
                    .disabled(!session.useWebEditor && !session.nativeMenu.canCopy)
                Button("Paste Timeline Clips") { performEditorCommand(.paste) }
                    .disabled(!session.useWebEditor && !session.nativeMenu.canPaste)
                Button("Match Frame") { performEditorCommand(.matchFrame) }
                    .disabled(!session.useWebEditor && !session.nativeMenu.canMatchFrame)
                Divider()
                // The native timeline only. S is the skimming key, as in Final Cut Pro.
                Button("Turn Skimming On or Off") { performEditorCommand(.skimming) }.keyboardShortcut(timelineKeyShortcut("s", modifiers: []))
                    .disabled(session.useWebEditor)
                Button("Turn Magnetic Timeline On or Off") { performEditorCommand(.magneticTimeline) }
                    .disabled(session.useWebEditor)
            }
            .disabled(session.folder == nil)
        }
    }

    private func editorShortcut(_ key: KeyEquivalent, modifiers: EventModifiers) -> KeyboardShortcut? {
        // WebKit receives real key events, including text editing and browser selection.
        session.useWebEditor ? nil : KeyboardShortcut(key, modifiers: modifiers)
    }

    /// Menu shortcuts run before the focused view sees a key. Bare Delete and arrows stay with
    /// a panel that handles them, so Delete in the Color graph unlinks a node, not a clip.
    private func timelineKeyShortcut(_ key: KeyEquivalent, modifiers: EventModifiers) -> KeyboardShortcut? {
        panelOwnsEditingKeys == true ? nil : editorShortcut(key, modifiers: modifiers)
    }

    /// Unlike the Timeline commands this runs while a text field has focus, so the key also
    /// closes the assistant from its own draft. It waits while a sheet, a modal or Settings is up.
    private func toggleAssistant() {
        guard session.folder != nil, session.error == nil, !session.useWebEditor,
              MacEditorTextCommandGuard.permitsWindowCommand(
                editorWindowIsKey: appDelegate.editorWindow != nil && NSApp.keyWindow === appDelegate.editorWindow,
                hasModal: NSApp.modalWindow != nil, hasSheet: appDelegate.editorWindow?.attachedSheet != nil) else { return }
        session.nativeEditor.assistantToggleRequests += 1
    }

    private func performEditorCommand(_ command: MacEditorCommand) {
        guard session.folder != nil, session.error == nil,
              MacEditorTextCommandGuard.permitsTimelineAction(
                editorWindowIsKey: appDelegate.editorWindow != nil && NSApp.keyWindow === appDelegate.editorWindow,
                hasModal: NSApp.modalWindow != nil, hasSheet: appDelegate.editorWindow?.attachedSheet != nil,
                textSelectable: (NSApp.keyWindow?.firstResponder as? NSTextView)?.isSelectable == true,
                textEditable: (NSApp.keyWindow?.firstResponder as? NSTextView)?.isEditable == true) else { return }
        if session.useWebEditor {
            // The browser editor has no skimmer or magnetic timeline.
            if command == .skimming || command == .magneticTimeline { return }
            session.evaluate("const { runEditorCommand } = await import('/ui/keys.js'); return runEditorCommand(\(JSON.string(command.rawValue).text))")
            return
        }
        switch command {
        case .playPause: session.nativeEditor.togglePlayback()
        case .split: session.nativeEditor.split()
        case .delete: session.nativeEditor.delete()
        case .rippleDelete: session.nativeEditor.delete(ripple: true)
        case .previousFrame: session.nativeEditor.step(-1)
        case .nextFrame: session.nativeEditor.step(1)
        case .duplicate:
            session.nativeEditor.duplicate()
        case .export: session.nativeEditor.requestedWorkspace = .deliver
        case .copy, .cut, .paste:
            guard let capture = session.nativeEditor.clipboardActionCapture() else { return }
            if command == .paste { session.nativeEditor.pasteTimelineClipboard(expected: capture) }
            else { session.nativeEditor.copyTimelineSelection(cut: command == .cut, expected: capture) }
        case .matchFrame:
            do {
                let capture = try session.nativeEditor.captureMatchFrame()
                session.nativeEditor.matchFrame(capture)
            } catch { session.nativeEditor.status = error.localizedDescription }
        case .skimming:
            session.nativeEditor.skimmingEnabled.toggle()
            session.nativeEditor.status = session.nativeEditor.skimmingEnabled ? "Skimming is on" : "Skimming is off"
        case .magneticTimeline:
            session.nativeEditor.magneticTimeline.toggle()
            session.nativeEditor.status = session.nativeEditor.magneticTimeline ? "Magnetic timeline is on" : "Magnetic timeline is off"
        }
    }

    private func launch() {
        NSApp.setActivationPolicy(.regular)
        #if DEBUG
        // Screenshot runs launch in the background so they never take focus from the person at the Mac.
        if !CommandLine.arguments.contains("--no-activate") { NSApp.activate(ignoringOtherApps: true) }
        #else
        NSApp.activate(ignoringOtherApps: true)
        #endif
        appDelegate.installTextCommandGuard(session: session)
        if NativeWhatsNewTracker.shouldPresentAfterUpgrade() {
            openWindow(id: "whats-new")
        }
        #if ARYA_DIRECT_DISTRIBUTION
        NativeMacUpdater.shared.checkAutomaticallyOnLaunch {
            openWindow(id: "software-update")
        }
        #endif
        #if DEBUG
        Automation.start(session) { NSApp.terminate(nil) }
        NativeEditorSmoke.start(session) { NSApp.terminate(nil) }
        #endif
    }

    private func openFolder() {
        let panel = NSOpenPanel()
        panel.title = "Open Project Folder"
        panel.message = "Choose a folder with an Arya project, or a folder of media to start one in."
        panel.prompt = "Open"
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.canCreateDirectories = true
        panel.allowsMultipleSelection = false
        guard panel.runModal() == .OK, let url = panel.url else { return }
        session.open(url)
    }

    private func newProject() {
        let panel = NSSavePanel()
        panel.title = "New Project"
        panel.message = "Choose where to save the project and its media."
        panel.prompt = "Create"
        panel.nameFieldLabel = "Project:"
        panel.nameFieldStringValue = "Untitled Arya"
        panel.canCreateDirectories = true
        // Frame size for the new project. 4K choices match the iPhone and iPad new-project sheet.
        let formats: [(String, Int, Int)] = [("Landscape HD, 1920 × 1080", 1920, 1080), ("Portrait HD, 1080 × 1920", 1080, 1920),
                                              ("Square, 1080 × 1080", 1080, 1080), ("Landscape 4K, 3840 × 2160", 3840, 2160),
                                              ("Portrait 4K, 2160 × 3840", 2160, 3840)]
        let popup = NSPopUpButton(frame: .zero, pullsDown: false)
        popup.addItems(withTitles: formats.map(\.0))
        popup.setAccessibilityIdentifier("newProject.frameSize")
        let label = NSTextField(labelWithString: "Frame size:")
        let frameRates: [(String, Double)] = [("24 fps", 24), ("25 fps", 25), ("30 fps", 30), ("60 fps", 60)]
        let fpsPopup = NSPopUpButton(frame: .zero, pullsDown: false)
        fpsPopup.addItems(withTitles: frameRates.map(\.0))
        fpsPopup.selectItem(at: 2)
        fpsPopup.setAccessibilityIdentifier("newProject.frameRate")
        let fpsLabel = NSTextField(labelWithString: "Frame rate:")
        let row = NSStackView(views: [label, popup, fpsLabel, fpsPopup])
        row.orientation = .horizontal
        row.spacing = 10
        row.edgeInsets = NSEdgeInsets(top: 8, left: 12, bottom: 8, right: 12)
        panel.accessoryView = row
        guard panel.runModal() == .OK, let url = panel.url else { return }
        let format = formats[max(0, popup.indexOfSelectedItem)]
        let fps = frameRates[max(0, fpsPopup.indexOfSelectedItem)].1
        session.create(at: url, width: format.1, height: format.2, fps: fps)
    }

    private func importMedia() {
        let panel = NSOpenPanel()
        panel.title = "Import Media"
        panel.message = "Files are copied into the project's media folder."
        panel.prompt = "Import"
        panel.canChooseFiles = true
        panel.canChooseDirectories = false
        panel.allowsMultipleSelection = true
        panel.allowedContentTypes = [.movie, .audio, .image]
        guard panel.runModal() == .OK else { return }
        session.importFiles(panel.urls)
    }
}

enum MacEditorCommand: String {
    case playPause, split, delete, rippleDelete, previousFrame, nextFrame, duplicate, export, copy, cut, paste, matchFrame
    case skimming, magneticTimeline
}

@MainActor
enum MacEditorTextCommandGuard {
    // Explicit Timeline menu admission, not a claim that the canvas owns keyboard focus.
    static func permitsTimelineAction(editorWindowIsKey: Bool, hasModal: Bool, hasSheet: Bool,
                                      textSelectable: Bool, textEditable: Bool) -> Bool {
        permitsWindowCommand(editorWindowIsKey: editorWindowIsKey, hasModal: hasModal, hasSheet: hasSheet) && !textSelectable && !textEditable
    }

    static func permitsWindowCommand(editorWindowIsKey: Bool, hasModal: Bool, hasSheet: Bool) -> Bool {
        editorWindowIsKey && !hasModal && !hasSheet
    }

    static func protects(keyCode: UInt16, characters: String, command: Bool, control: Bool) -> Bool {
        if command { return ["b", "d", "e"].contains(characters.lowercased()) }
        guard !control else { return false }
        return [49, 51, 117, 123, 124, 125, 126].contains(keyCode)
            || characters.unicodeScalars.contains { !CharacterSet.controlCharacters.contains($0) }
    }
}

@MainActor
final class AppDelegate: NSObject, NSApplicationDelegate {
    private var textCommandMonitor: Any?
    weak var editorWindow: NSWindow?

    func installTextCommandGuard(session: EditorSession) {
        guard textCommandMonitor == nil else { return }
        textCommandMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak session] event in
            MainActor.assumeIsolated {
                guard let session, !session.useWebEditor,
                      let editor = NSApp.keyWindow?.firstResponder as? NSTextView, editor.isEditable,
                      editor.window === event.window,
                      MacEditorTextCommandGuard.protects(keyCode: event.keyCode, characters: event.charactersIgnoringModifiers ?? "",
                                                        command: event.modifierFlags.contains(.command), control: event.modifierFlags.contains(.control)) else { return event }
                // Deliver typing to its field editor before any global editor shortcut.
                editor.keyDown(with: event)
                return nil
            }
        }
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }

    func applicationWillTerminate(_ notification: Notification) {
        if let textCommandMonitor { NSEvent.removeMonitor(textCommandMonitor) }
        textCommandMonitor = nil
        #if ARYA_DIRECT_DISTRIBUTION
        NativeMacUpdater.shared.installOnQuit()
        #endif
    }
}

/// Identifies the actual editor window without relying on window titles or text focus.
private struct MacEditorWindowAnchor: NSViewRepresentable {
    let onWindow: (NSWindow) -> Void

    func makeNSView(context: Context) -> WindowView {
        let view = WindowView()
        view.onWindow = onWindow
        return view
    }
    func updateNSView(_ view: WindowView, context: Context) {
        view.onWindow = onWindow
        view.reportWindow()
    }
    final class WindowView: NSView {
        var onWindow: ((NSWindow) -> Void)?
        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            reportWindow()
        }
        func reportWindow() { if let window { onWindow?(window) } }
    }
}

/// What ReelKit asks of macOS: showing and opening files.
struct MacPlatform: ReelPlatform {
    func reveal(_ url: URL, open: Bool) async throws {
        await MainActor.run {
            if open { NSWorkspace.shared.open(url) } else { NSWorkspace.shared.activateFileViewerSelecting([url]) }
        }
    }
}

/// Dialogs and links for the web view, macOS versions.
@MainActor
enum Platform {
    static func openExternal(_ url: URL) { NSWorkspace.shared.open(url) }

    static func alert(_ message: String, in view: NSView, done: @escaping () -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "OK")
        run(alert, in: view) { _ in done() }
    }

    static func confirm(_ message: String, in view: NSView, done: @escaping (Bool) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        run(alert, in: view) { done($0 == .alertFirstButtonReturn) }
    }

    static func prompt(_ message: String, defaultText: String, in view: NSView, done: @escaping (String?) -> Void) {
        let alert = NSAlert()
        alert.messageText = message
        let field = NSTextField(string: defaultText)
        field.frame = NSRect(x: 0, y: 0, width: 280, height: 24)
        alert.accessoryView = field
        alert.addButton(withTitle: "OK")
        alert.addButton(withTitle: "Cancel")
        alert.window.initialFirstResponder = field
        run(alert, in: view) { done($0 == .alertFirstButtonReturn ? field.stringValue : nil) }
    }

    private static func run(_ alert: NSAlert, in view: NSView, done: @escaping (NSApplication.ModalResponse) -> Void) {
        if let window = view.window { alert.beginSheetModal(for: window, completionHandler: done) } else { done(alert.runModal()) }
    }
}
