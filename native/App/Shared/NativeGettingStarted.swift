import Foundation
import ReelKit
import SwiftUI
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// Local help stays available before a project or account is connected.
struct NativeGettingStartedView: View {
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                section("Installed version", [NativeInstalledVersion.label()])
                #if os(iOS)
                section("Edit without an account", [
                    "You can create a project, import media, edit by hand and export at 1080p without an AI account. Connecting an assistant is optional. Arya Pro does not include an AI provider subscription."
                ])
                #else
                section("Edit without an account", [
                    "You can create a project, import media, edit by hand and export without an AI account. Connecting an assistant is optional. An Arya contribution does not include an AI provider subscription."
                ])
                #endif
                #if os(macOS)
                section("Start a project on Mac", [
                    "Choose New Project on the start screen or in the File menu. Choose the name and location for its folder. To return to an existing project, choose Open Project and select its whole folder, or choose a recent project.",
                    "Choose File > Import Media to copy video, audio or images into the open project. In Media, preview a source and add it to the timeline. Select a clip to edit its properties. Use Undo and Redo to revise an edit, then use Deliver to export."
                ])
                #elseif targetEnvironment(macCatalyst)
                section("Start a project on Mac", [
                    "Choose New Project on the start screen or in the File menu. Enter a name, choose the video format and create the project. Open Project lets you select an existing project folder.",
                    "Choose File > Import Media or open Media to copy video, audio or images into the open project. Review the copied source in Media and add it to the timeline. Select a clip to edit its properties. Use Undo and Redo to revise an edit, then use Deliver to export."
                ])
                #else
                section("Start a project on iPhone or iPad", [
                    "Choose New Project on the start screen. Enter a name, choose the video format and create the project. Arya saves it in its Projects folder in Files. Open Project lets you select an existing project folder.",
                    "For a quick edit, choose Start with Photos from the welcome screen and select items in order. Keep full clips uses the first item’s format. Make a vertical short cuts the center of each clip to music and can caption speech on device. Use Try a sample edit to practice without choosing media.",
                    "Open Media to import from Files or Photos. Review the copied source in Media and add it to the timeline. Select a clip to edit its properties. Undo and the Assistant are at the top of the editor, with Settings and more beside them. Use Deliver to export."
                ])
                #endif
                section("Keep your project folder", [
                    "Arya writes successful edits to the project folder. Resolve any access or save error before leaving the project. Keep the whole folder with its media when you back it up or move it. An exported video is separate from the editable project.",
                    "Start with a copy of your media while you learn the editor. To check that your work is saved, close the project, reopen its folder and inspect your edit."
                ])
                #if os(macOS)
                section("Choose the editor interface", [
                    "The app starts with the native editor. Hold Option while opening the View menu to show Web Editor, which switches to the bundled web interface inside Arya. Both use the app's native project backend. Switching the interface does not install a server or expand the supported native export formats.",
                    "The separate browser development version uses a local server and a developer toolchain. Its setup and rendering requirements differ from this app. Use the native editor for the ordinary Mac installation journey."
                ])
                if NativeChatGPT.supported {
                    section("Connect ChatGPT when you need it", [
                        "Open Settings, choose Assistant accounts, then Continue with ChatGPT. Sign in on the OpenAI page in your browser. Arya uses eligible requests from your ChatGPT plan or credits balance, subject to your account's usage limits.",
                        "Return to Arya, choose an available model and review what you share before your first request. No command-line app or helper is needed for this connection. You can manage usage or sign out in the same settings."
                    ])
                }
                section("Other assistant connections", [
                    "Open Settings and choose Assistant accounts. Install Claude Code or Codex using the official provider links shown there, then use the provider's sign-in flow. These provider command-line apps are separate from Arya's companion.",
                    "Choose Turn on the assistant in Assistant settings. Arya opens the companion in a Terminal window and pairs with it. Arya supplies the companion. If Assistant settings reports a missing companion runtime, use the app's release support instructions. Starting Terminal does not confirm that an account or model is ready. Check the account and model results before sending a request.",
                    "The companion runs separately in Terminal. Quitting Arya does not stop it. To stop the companion you started, press Control-C in its Terminal window and wait for it to exit."
                ])
                #else
                if NativeChatGPT.supported {
                    section("Connect ChatGPT when you need it", [
                        "Choose Ask Arya, or Settings then Assistant accounts, and choose Continue with ChatGPT. Sign in on the OpenAI page that opens. Arya uses eligible requests from your ChatGPT plan or credits balance, subject to your account's usage limits.",
                        "Choose an available model and review what you share before your first request. Nothing else needs to be installed. You can manage usage or sign out in the same settings."
                    ])
                }
                #if targetEnvironment(macCatalyst)
                section("Other assistant connections", [
                    "Mac App Store builds do not launch local command-line tools directly. To use Claude Code or Codex subscriptions, connect to a companion on a trusted Mac with a reachable HTTPS address.",
                    "Ask that Mac owner for the full address and current pairing token. Review the address, enter the token privately and choose Connect companion in Assistant settings. An address link alone does not connect your Mac. Check the account and model results before sending a request.",
                    "Remote hosting is a separate setup. Starting a local companion does not create a remote HTTPS address. You can continue manual editing without connecting a companion."
                ])
                #else
                section("Other assistant connections", [
                    "Claude Code and Codex do not run on iPhone or iPad. To use those subscriptions, connect to a companion on a trusted Mac with a reachable HTTPS address.",
                    "Ask that Mac owner for the full address and current pairing token. Review the address, enter the token privately and choose Connect companion in Assistant settings. An address link alone does not connect your device. Check the account and model results before sending a request.",
                    "Remote hosting is a separate setup. Starting the local Mac companion does not create a remote HTTPS address. You can continue manual editing without connecting a companion."
                ])
                #endif
                #endif
                section("Review what you share", [
                    "Before Send, review the provider, model and project information in the AI sharing prompt. That information leaves your device for the selected provider or companion. Account access, remaining usage and charges depend on that service.",
                    "Use Stop to request cancellation. Completed edits remain in the project and can be reviewed or undone. Withdrawing sharing permission prevents further sends but cannot recall information already received."
                ])
                #if os(macOS)
                section("Install an update", [
                    "Back up the whole project folder before an update. Use the channel that supplied your copy. If you installed Arya through the Mac App Store, use the App Store for updates or reinstalling. The App Store may not offer an older version to download.",
                    "For a direct DMG download, get the new DMG from the official release page and check its version and checksum. Keep the previous approved installer. Finish or stop assistant runs, stop your companion if running, then quit all Arya copies.",
                    "For a direct DMG update, drag Arya.app onto Applications, choose Replace and wait for Finder to finish. Eject the image and open Arya from Applications. Check the installed version in Finder's Get Info. Start the companion again from that installed version if needed.",
                    "To roll back a direct DMG installation, use the previous approved installer after checking its checksum. Open a separate copy of your backup from before the update. Newer project saves may be incompatible. If macOS blocks a copy, use the release support instructions. Keep macOS verification enabled."
                ])
                #else
                section("Install an update", [
                    "If the App Store supplied this app, use the App Store for updates or reinstalling. If TestFlight supplied it, use TestFlight. Back up the whole project folder before updating. To return to your work, open its folder in Files. Keep that backup if a new version reports an access or compatibility error."
                ])
                #endif
                #if os(macOS)
                section("Uninstall the Mac app", [
                    "Save your work and finish or stop assistant runs. If your companion is running in Terminal, press Control-C in that window and wait for it to exit. Quitting Arya does not stop the companion. Quit all Arya copies, then move Arya.app from Applications to Trash in Finder.",
                    "Keep your project folders, media and exports. Removing the app leaves those files, preferences, account connections and companion support files in place. Use the channel that supplied your copy to reinstall. Keep your backup and approved direct installer if the release is no longer available."
                ])
                #elseif targetEnvironment(macCatalyst)
                section("Uninstall the Mac app", [
                    "Save your work and finish or stop assistant runs. Quit Arya before moving Arya.app from Applications to Trash in Finder.",
                    "Projects saved outside Arya's container stay where you placed them. Before removing Arya, copy any projects stored inside Arya's Projects folder to a separate backup location such as iCloud Drive or external storage. An exported video does not replace the editable project."
                ])
                #else
                section("Before deleting the app", [
                    "Deleting Arya from an iPhone or iPad removes its local app data, including projects created in Arya's Projects folder. Before deleting it, finish your edits and copy each whole project folder with its media to a location outside Arya's folder, such as your existing iCloud Drive or external storage. Confirm that the copy has finished. An exported video does not replace the editable project.",
                    "Offload App keeps documents and data, but it is not a separate backup. After reinstalling through the channel that supplied your copy, open a copy of your backed-up project folder. Store or TestFlight availability can change, so keep the backup independently of the app. Deleting Arya on this device does not stop a companion running on a Mac."
                ])
                #endif
                section("Optional Figma connection", [
                    "Manual editing does not require Figma. Public Figma sign-in is not available yet. To import frames now, connect a Figma personal access token in Settings under Figma."
                ])
                VStack(alignment: .leading, spacing: 12) {
                    Text("Licenses and notices").font(.title2).accessibilityAddTraits(.isHeader)
                    Text("Arya is open source under the MIT License at github.com/rubix-labs-hq/arya. These notices describe the included dependencies.")
                        .fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
                    noticeLink(.editor)
                    #if os(macOS)
                    Text("Mac companion runtime licenses are separate. They are available in builds that include that runtime.")
                        .font(.footnote).fixedSize(horizontal: false, vertical: true)
                    noticeLink(.nodeArm)
                    noticeLink(.nodeIntel)
                    #endif
                }
            }
            .frame(maxWidth: 680, alignment: .leading).padding(20)
            .frame(maxWidth: .infinity, alignment: .center)
        }
        .navigationTitle("Getting started")
        .accessibilityIdentifier("help.gettingStarted")
    }

    private func section(_ title: String, _ paragraphs: [String]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(title).font(.title2).accessibilityAddTraits(.isHeader)
            ForEach(paragraphs.indices, id: \.self) { index in
                Text(paragraphs[index]).fixedSize(horizontal: false, vertical: true).textSelection(.enabled)
            }
        }
    }

    private func noticeLink(_ document: NativeBundledNotice) -> some View {
        NavigationLink {
            NativeBundledNoticeView(document: document)
        } label: {
            Text(document.title).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
        }
    }
}

enum NativeInstalledVersion {
    static func label(bundle: Bundle = .main) -> String {
        func metadata(_ key: String) -> String {
            guard let value = bundle.object(forInfoDictionaryKey: key) as? String,
                  value.range(of: "^[A-Za-z0-9][A-Za-z0-9._+-]*$", options: .regularExpression) != nil else { return "unavailable" }
            return value
        }
        return "Version \(metadata("CFBundleShortVersionString")), build \(metadata("CFBundleVersion"))"
    }
}

struct NativeGettingStartedSheet: View {
    @Environment(\.dismiss) private var dismiss
    var onDismiss: (@MainActor () -> Void)? = nil

    var body: some View {
        NavigationStack {
            NativeGettingStartedView()
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") {
                            if let onDismiss { onDismiss() } else { dismiss() }
                        }.keyboardShortcut(.cancelAction)
                            .accessibilityIdentifier("help.done")
                    }
                }
        }
        #if os(macOS)
        .frame(minWidth: 420, idealWidth: 640, minHeight: 480, idealHeight: 680)
        #endif
        .preferredColorScheme(.dark).tint(NativeEditorStyle.accent)
    }
}

enum NativeBundledNotice: Equatable {
    case editor, nodeArm, nodeIntel

    var title: String {
        switch self {
        case .editor: return "Third-party notices"
        case .nodeArm: return "Node.js runtime license for Apple silicon"
        case .nodeIntel: return "Node.js runtime license for Intel"
        }
    }

    var resource: String {
        switch self {
        case .editor: return "THIRD_PARTY_NOTICES"
        case .nodeArm: return "Node-LICENSE-arm64"
        case .nodeIntel: return "Node-LICENSE-x86_64"
        }
    }

    var directory: String { self == .editor ? "editor" : "assistant" }
    var fileExtension: String { self == .editor ? "md" : "txt" }
    var unavailable: String {
        self == .editor ? "The bundled third-party notices are unavailable in this build."
            : "This runtime license is unavailable in this build. Check companion runtime availability in Assistant settings."
    }
}

private struct NativeBundledNoticeView: View {
    let document: NativeBundledNotice
    @State private var text: String?
    @State private var unavailable = false

    var body: some View {
        ScrollView {
            Group {
                if let text { Text(text).textSelection(.enabled) }
                else if unavailable { Text(document.unavailable).accessibilityIdentifier("help.noticeUnavailable") }
                else { ProgressView("Loading notices") }
            }
            .frame(maxWidth: 680, alignment: .leading).padding(20)
            .frame(maxWidth: .infinity, alignment: .center)
        }
        .navigationTitle(document.title)
        .task {
            guard text == nil, !unavailable else { return }
            guard let url = Bundle.main.url(forResource: document.resource, withExtension: document.fileExtension, subdirectory: document.directory),
                  let contents = try? String(contentsOf: url, encoding: .utf8), !contents.isEmpty else {
                unavailable = true
                return
            }
            text = contents
        }
    }
}

// BEGIN FEEDBACK VIEW
enum NativeFeedbackEnvironment {
    static func current(bundle: Bundle = .main) -> FeedbackDiagnostics {
        let short = (bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? "unknown"
        let build = (bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String) ?? ""
        let appVersion = build.isEmpty ? short : "\(short) (\(build))"
        let os = ProcessInfo.processInfo.operatingSystemVersion
        let osNumber = "\(os.majorVersion).\(os.minorVersion)\(os.patchVersion > 0 ? ".\(os.patchVersion)" : "")"
        #if targetEnvironment(macCatalyst)
        return FeedbackDiagnostics(platform: "mac-app-store", appVersion: appVersion, osVersion: "macOS \(osNumber)", device: "Mac")
        #elseif os(iOS)
        let isPad = UIDevice.current.userInterfaceIdiom == .pad
        let platform = isPad ? "ipados" : "ios"
        let osName = isPad ? "iPadOS" : "iOS"
        let device = isPad ? "iPad" : "iPhone"
        return FeedbackDiagnostics(platform: platform, appVersion: appVersion, osVersion: "\(osName) \(osNumber)", device: device)
        #else
        return FeedbackDiagnostics(platform: "mac-direct", appVersion: appVersion, osVersion: "macOS \(osNumber)", device: "Mac")
        #endif
    }

    static func copyToClipboard(_ text: String) {
        #if os(iOS)
        UIPasteboard.general.string = text
        #elseif os(macOS)
        NSPasteboard.general.clearContents()
        NSPasteboard.general.setString(text, forType: .string)
        #endif
    }
}

struct NativeFeedbackView: View {
    var onSent: (@MainActor () -> Void)? = nil
    @State private var category: FeedbackCategory = .feature
    @State private var message = ""
    @State private var email = ""
    @State private var includeDiagnostics = true
    @State private var includeSteps = false
    @State private var steps = EditingMilestones.shared.summary
    @State private var sending = false
    @State private var sentID: String?
    @State private var errorMessage: String?
    @State private var copied = false

    private static let issuesURL = URL(string: "https://github.com/rubix-labs-hq/arya/issues")!
    private let diagnostics = NativeFeedbackEnvironment.current()

    private var submission: FeedbackSubmission {
        FeedbackSubmission(
            category: category,
            message: includeSteps ? message + "\n\nEditing milestones\n" + steps : message,
            email: email.isEmpty ? nil : email,
            diagnostics: includeDiagnostics ? diagnostics : nil
        )
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                if let sentID {
                    sentCard(id: sentID)
                } else {
                    formContent
                }
            }
            .padding(20)
            .frame(maxWidth: 560, alignment: .leading)
            .frame(maxWidth: .infinity)
        }
        .background(NativeEditorStyle.background)
        .navigationTitle("Send Feedback")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .accessibilityIdentifier("feedback.view")
    }

    private var formContent: some View {
        VStack(alignment: .leading, spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                Text("Help shape Arya")
                    .font(.title2.weight(.bold))
                    .foregroundStyle(NativeEditorStyle.text)
                Text("Share a feature idea, report a bug, or tell us what would make Arya work better for your edits. No account required.")
                    .font(.subheadline)
                    .foregroundStyle(NativeEditorStyle.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }

            VStack(alignment: .leading, spacing: 8) {
                Text("Topic")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(NativeEditorStyle.muted)
                LazyVGrid(columns: [GridItem(.flexible(), spacing: 8), GridItem(.flexible(), spacing: 8)], spacing: 8) {
                    ForEach(FeedbackCategory.allCases) { item in
                        let selected = category == item
                        Button { category = item } label: {
                            Label(item.title, systemImage: item.symbol)
                                .font(.subheadline.weight(selected ? .semibold : .regular))
                                .foregroundStyle(selected ? NativeEditorStyle.accentInk : NativeEditorStyle.text)
                                .frame(maxWidth: .infinity, minHeight: 40)
                                .padding(.horizontal, 10)
                                .background(selected ? NativeEditorStyle.accent : NativeEditorStyle.panelRaised,
                                            in: RoundedRectangle(cornerRadius: 10))
                                .overlay {
                                    RoundedRectangle(cornerRadius: 10)
                                        .stroke(selected ? NativeEditorStyle.accent : NativeEditorStyle.line, lineWidth: 1)
                                }
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(sending)
                        .accessibilityAddTraits(selected ? [.isSelected] : [])
                        .accessibilityIdentifier("feedback.category.\(item.rawValue)")
                    }
                }
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("Your message")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(NativeEditorStyle.muted)
                ZStack(alignment: .topLeading) {
                    TextEditor(text: $message)
                        .font(.body)
                        .foregroundStyle(NativeEditorStyle.text)
                        .scrollContentBackground(.hidden)
                        .frame(minHeight: 130)
                        .padding(8)
                        .disabled(sending)
                        .accessibilityLabel("Feedback message")
                        .accessibilityIdentifier("feedback.message")
                    if message.isEmpty {
                        Text(category.placeholder)
                            .font(.body)
                            .foregroundStyle(NativeEditorStyle.muted.opacity(0.7))
                            .padding(.horizontal, 13)
                            .padding(.vertical, 16)
                            .allowsHitTesting(false)
                    }
                }
                .background(NativeEditorStyle.panelRaised, in: RoundedRectangle(cornerRadius: 10))
                .overlay { RoundedRectangle(cornerRadius: 10).stroke(NativeEditorStyle.line, lineWidth: 1) }
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("Email for a reply (optional)")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(NativeEditorStyle.muted)
                TextField("you@example.com", text: $email)
                    .textFieldStyle(.plain)
                    #if os(iOS)
                    .keyboardType(.emailAddress)
                    .textInputAutocapitalization(.never)
                    #endif
                    .autocorrectionDisabled()
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
                    .background(NativeEditorStyle.panelRaised, in: RoundedRectangle(cornerRadius: 10))
                    .overlay { RoundedRectangle(cornerRadius: 10).stroke(NativeEditorStyle.line, lineWidth: 1) }
                    .disabled(sending)
                    .accessibilityIdentifier("feedback.email")
            }

            VStack(alignment: .leading, spacing: 6) {
                Toggle("Share editing milestones", isOn: $includeSteps)
                    .font(.subheadline).disabled(sending)
                Text(includeSteps ? steps : "Optional. Share which editing steps you’ve tried on this device.")
                    .font(.caption).foregroundStyle(NativeEditorStyle.muted)
                Toggle("Include app and device info", isOn: $includeDiagnostics)
                    .font(.subheadline)
                    .foregroundStyle(NativeEditorStyle.text)
                    .disabled(sending)
                    .accessibilityIdentifier("feedback.includeDiagnostics")
                Text(includeDiagnostics
                     ? "Includes \(diagnostics.summaryLine). No project files, media, or account data are sent."
                     : "App and device details will be omitted.")
                    .font(.caption)
                    .foregroundStyle(NativeEditorStyle.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(12)
            .background(NativeEditorStyle.panel, in: RoundedRectangle(cornerRadius: 10))
            .overlay { RoundedRectangle(cornerRadius: 10).stroke(NativeEditorStyle.line, lineWidth: 1) }

            if let errorMessage {
                VStack(alignment: .leading, spacing: 8) {
                    Text(errorMessage)
                        .font(.footnote)
                        .foregroundStyle(NativeEditorStyle.warning)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("feedback.error")
                    HStack(spacing: 12) {
                        Button(copied ? "Copied" : "Copy message") {
                            NativeFeedbackEnvironment.copyToClipboard(submission.copyableSummary())
                            copied = true
                        }
                        .buttonStyle(.bordered)
                        Link("Open GitHub Issues", destination: Self.issuesURL)
                            .font(.footnote.weight(.semibold))
                    }
                }
            }

            Button(action: send) {
                HStack(spacing: 8) {
                    if sending { ProgressView().tint(NativeEditorStyle.accentInk) }
                    Text(sending ? "Sending…" : "Send Feedback").font(.headline)
                }
                .frame(maxWidth: .infinity, minHeight: 46)
            }
            .buttonStyle(.borderedProminent)
            .tint(NativeEditorStyle.accent)
            .foregroundStyle(NativeEditorStyle.accentInk)
            .disabled(sending || message.trimmingCharacters(in: .whitespacesAndNewlines).count < FeedbackSubmission.minimumMessageLength || submission.trimmedMessage.count > FeedbackSubmission.maximumMessageLength)
            .accessibilityIdentifier("feedback.submit")

            HStack(spacing: 14) {
                Text("Sent directly to the Arya team.")
                    .font(.caption)
                    .foregroundStyle(NativeEditorStyle.muted)
                Spacer()
                Link("GitHub Issues", destination: Self.issuesURL)
                    .font(.caption.weight(.semibold))
            }
        }
    }

    private func sentCard(id: String) -> some View {
        VStack(alignment: .leading, spacing: 14) {
            Label("Thanks for your feedback", systemImage: "checkmark.seal.fill")
                .font(.title3.weight(.bold))
                .foregroundStyle(NativeEditorStyle.success)
            Text("Your note was delivered to the Arya team (reference \(id)). We read every message to decide what to build and fix next.")
                .font(.subheadline)
                .foregroundStyle(NativeEditorStyle.muted)
                .fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 10) {
                Button("Send another note") {
                    sentID = nil
                    message = ""
                    errorMessage = nil
                    copied = false
                }
                .buttonStyle(.bordered)
                if let onSent {
                    Button("Done") { onSent() }
                        .buttonStyle(.borderedProminent)
                        .tint(NativeEditorStyle.accent)
                        .foregroundStyle(NativeEditorStyle.accentInk)
                }
            }
        }
        .padding(16)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(NativeEditorStyle.panelRaised, in: RoundedRectangle(cornerRadius: 14))
        .overlay { RoundedRectangle(cornerRadius: 14).stroke(NativeEditorStyle.line, lineWidth: 1) }
        .accessibilityIdentifier("feedback.sent")
    }

    private func send() {
        let current = submission
        if let validation = current.validationError() {
            errorMessage = validation
            return
        }
        errorMessage = nil
        copied = false
        sending = true
        Task { @MainActor in
            defer { sending = false }
            do {
                let id = try await FeedbackClient.submit(current)
                sentID = id
            } catch {
                errorMessage = error.localizedDescription
            }
        }
    }
}

struct NativeFeedbackSheet: View {
    @Environment(\.dismiss) private var dismiss
    var onDismiss: (@MainActor () -> Void)? = nil

    private func close() {
        if let onDismiss { onDismiss() } else { dismiss() }
    }

    var body: some View {
        NavigationStack {
            NativeFeedbackView(onSent: close)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) {
                        Button("Close") { close() }
                            .keyboardShortcut(.cancelAction)
                            .accessibilityIdentifier("feedback.close")
                    }
                }
        }
        #if os(macOS)
        .frame(minWidth: 440, idealWidth: 560, minHeight: 500, idealHeight: 620)
        #endif
        .preferredColorScheme(.dark).tint(NativeEditorStyle.accent)
    }
}
// END FEEDBACK VIEW
