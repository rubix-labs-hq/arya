import ReelKit
import StoreKit
import SwiftUI

// BEGIN SUPPORT PROMPT VIEW
/// Saves the prompt's counts on this device and decides whether this build can show it.
/// iOS, iPadOS and the Mac App Store edition offer Arya Pro to people who do not have it yet.
/// Direct-download Mac builds link to the website for optional tips.
@MainActor
enum NativeSupportPromptLedger {
    static let key = "support.prompt.state"

    /// Test and automation launches never see the prompt, so it cannot block a scripted run.
    static var suppressed: Bool {
        CommandLine.arguments.contains { $0.hasPrefix("--automation") || $0.hasPrefix("--native-") || $0.hasPrefix("--assistant-") }
            || ProcessInfo.processInfo.environment["XCTestConfigurationFilePath"] != nil
    }

    static var channelAvailable: Bool {
        #if os(iOS)
        return AppStore.canMakePayments && !NativeProStore.shared.access.isPro
        #elseif ARYA_DIRECT_DISTRIBUTION
        return true
        #else
        return false
        #endif
    }

    /// Call once for each export the person started that finished with a file.
    static func successfulExport(now: Date = Date(), defaults: UserDefaults = .standard) -> Bool {
        guard !suppressed else { return false }
        var state = SupportPromptPolicy.decode(defaults.data(forKey: key))
        let show = SupportPromptPolicy.successfulExport(&state, now: now, channelAvailable: channelAvailable)
        if let data = SupportPromptPolicy.encode(state) { defaults.set(data, forKey: key) }
        return show
    }

    static func record(_ choice: SupportPromptChoice, defaults: UserDefaults = .standard) {
        var state = SupportPromptPolicy.decode(defaults.data(forKey: key))
        SupportPromptPolicy.record(choice, in: &state)
        if let data = SupportPromptPolicy.encode(state) { defaults.set(data, forKey: key) }
    }
}

/// Saves App Store rating prompt state and decides when to trigger Apple's system prompt.
@MainActor
enum NativeReviewPromptLedger {
    static let key = "review.prompt.state"

    static var channelAvailable: Bool {
        #if os(iOS)
        return NativeProStore.shared.isProductionAppStore
        #else
        return false
        #endif
    }

    /// Facts about this launch that are never saved. The random ID identifies one process launch.
    static var current = ReviewPromptSession(id: UUID().uuidString)
    static var session: String { current.id }
    /// Set after this launch is counted as meaningful, so later edits skip the saved state.
    private(set) static var meaningfulThisSession = false

    /// Call once for each export the person started that finished with a file.
    static func successfulExport(now: Date = Date(), defaults: UserDefaults = .standard) {
        guard !NativeSupportPromptLedger.suppressed else { return }
        ReviewPromptPolicy.exportFinished(&current, succeeded: true)
        var state = ReviewPromptPolicy.decode(defaults.data(forKey: key))
        ReviewPromptPolicy.recordSuccessfulExport(&state, now: now, session: session)
        if let data = ReviewPromptPolicy.encode(state) { defaults.set(data, forKey: key) }
    }

    /// Call when an export the person started failed or was cancelled.
    static func failedExport() {
        ReviewPromptPolicy.exportFinished(&current, succeeded: false)
    }

    /// Call after a committed timeline edit by the person while the timeline holds media.
    /// Counts this launch once; later calls in the same launch do nothing.
    static func meaningfulEdit(defaults: UserDefaults = .standard) {
        guard !meaningfulThisSession, !NativeSupportPromptLedger.suppressed else { return }
        meaningfulThisSession = true
        var state = ReviewPromptPolicy.decode(defaults.data(forKey: key))
        guard ReviewPromptPolicy.recordMeaningfulSession(&state, session: session) else { return }
        if let data = ReviewPromptPolicy.encode(state) { defaults.set(data, forKey: key) }
    }

    /// The Arya Pro paywall appeared. No review request while it is on screen.
    static func paywallOpened() { ReviewPromptPolicy.paywallOpened(&current) }

    /// The Arya Pro paywall closed. Without a purchase, no review request for the rest of this launch.
    static func paywallClosed(purchased: Bool) { ReviewPromptPolicy.paywallClosed(&current, purchased: purchased) }

    static func canRequest(_ trigger: ReviewPromptTrigger, supportPromptActive: Bool, now: Date = Date(),
                           defaults: UserDefaults = .standard, bundle: Bundle = .main) -> Bool {
        guard !NativeSupportPromptLedger.suppressed else { return false }
        let version = (bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? ""
        let state = ReviewPromptPolicy.decode(defaults.data(forKey: key))
        return ReviewPromptPolicy.canRequest(
            state: state, now: now, version: version, session: current, trigger: trigger,
            channelAvailable: channelAvailable, supportPromptActive: supportPromptActive
        )
    }

    static func recordRequest(now: Date = Date(), defaults: UserDefaults = .standard, bundle: Bundle = .main) {
        let version = (bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String) ?? ""
        var state = ReviewPromptPolicy.decode(defaults.data(forKey: key))
        ReviewPromptPolicy.recordRequest(&state, now: now, version: version)
        if let data = ReviewPromptPolicy.encode(state) { defaults.set(data, forKey: key) }
    }
}

/// A small card that appears after a successful export. It never blocks editing and leaves
/// when the person picks any option.
struct NativeSupportPromptCard: View {
    @ObservedObject var model: NativeEditorModel
    var compact: Bool
    #if os(iOS)
    @State private var supportVisible = false
    #endif

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: Self.icon)
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(NativeEditorStyle.accent)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 4) {
                    Text("Enjoying Arya?").font(.subheadline.weight(.semibold)).foregroundStyle(NativeEditorStyle.text)
                    Text(Self.message)
                        .font(.footnote).foregroundStyle(NativeEditorStyle.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { buttons }
                VStack(alignment: .leading, spacing: 6) { buttons }
            }
        }
        .padding(14)
        .frame(maxWidth: compact ? .infinity : 380, alignment: .leading)
        .background(NativeEditorStyle.panelRaised, in: RoundedRectangle(cornerRadius: 12))
        .overlay { RoundedRectangle(cornerRadius: 12).stroke(NativeEditorStyle.controlLine.opacity(0.7)) }
        .shadow(color: .black.opacity(0.35), radius: 18, y: 8)
        .accessibilityElement(children: .contain)
        .accessibilityLabel(Self.label)
        .accessibilityIdentifier("supportPrompt")
        #if os(iOS)
        .sheet(isPresented: $supportVisible, onDismiss: { model.supportPromptVisible = false }) {
            NavigationStack {
                NativeProView(store: .shared).toolbar { Button("Done") { supportVisible = false } }
            }
            .preferredColorScheme(.dark).tint(NativeEditorStyle.accent)
        }
        #endif
    }

    @ViewBuilder private var buttons: some View {
        Button { choose(.support) } label: {
            Text(Self.action)
        }
        .buttonStyle(NativePrimaryButtonStyle(height: NativeEditorStyle.touchControls ? NativeEditorStyle.minimumControlHeight : NativeEditorStyle.compactControlHeight))
        .accessibilityHint(Self.hint)
        .accessibilityIdentifier("supportPrompt.tip")
        Button { choose(.notNow) } label: {
            Text("Not now")
        }
        .buttonStyle(NativeSecondaryButtonStyle(height: NativeEditorStyle.touchControls ? NativeEditorStyle.minimumControlHeight : NativeEditorStyle.compactControlHeight))
        .accessibilityIdentifier("supportPrompt.later")
        Button { choose(.never) } label: {
            Text("Don't ask again").frame(minHeight: NativeEditorStyle.touchControls ? NativeEditorStyle.minimumControlHeight : NativeEditorStyle.compactControlHeight)
        }
            .buttonStyle(.borderless)
            .font(.footnote)
            .foregroundStyle(NativeEditorStyle.muted)
            .accessibilityIdentifier("supportPrompt.never")
    }

    #if os(iOS)
    private static let icon = "film.stack"
    private static let label = "Arya Pro"
    private static let message = "Editing and 1080p export stay free. Arya Pro adds 4K and higher, Apple ProRes and HDR export, and funds an independent editor."
    private static let action = "See Arya Pro"
    private static let hint = "Shows plans and prices. Nothing is charged until you confirm."
    #else
    private static let icon = "heart.fill"
    private static let label = "Optional tip"
    private static let message = "Arya is free, with no ads and no account. If it saves you time, an optional tip helps keep it that way. It unlocks nothing."
    private static let action = "Leave a tip"
    private static let hint = "Opens the Arya website. Every feature stays free."
    #endif

    private func choose(_ choice: SupportPromptChoice) {
        NativeSupportPromptLedger.record(choice)
        guard choice == .support else { model.supportPromptVisible = false; return }
        #if os(iOS)
        supportVisible = true
        #elseif ARYA_DIRECT_DISTRIBUTION
        NativeSupportLink.open()
        model.supportPromptVisible = false
        #else
        model.supportPromptVisible = false
        #endif
    }
}
// END SUPPORT PROMPT VIEW
