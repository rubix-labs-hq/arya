import ReelKit
#if os(iOS)
import StoreKit
#endif
import SwiftUI

// BEGIN SUPPORT PROMPT VIEW
/// Saves the prompt's counts on this device and decides whether this build can show it.
/// iOS, iPadOS and the Mac App Store edition offer Arya Pro to people who do not have it yet.
/// Direct-download Mac builds link to the website for optional tips.
@MainActor
enum NativeSupportPromptLedger {
    #if os(iOS)
    static let key = "pro.prompt.state"
    #else
    static let key = "support.prompt.state"
    #endif

    /// Test and automation launches never see the prompt, so it cannot block a scripted run.
    static var suppressed: Bool {
        ReviewPromptPolicy.suppressed(arguments: CommandLine.arguments, environment: ProcessInfo.processInfo.environment)
    }

    static var channelAvailable: Bool {
        #if os(iOS)
        return AppStore.canMakePayments && !NativeProStore.shared.isProOrCachedPro
        #elseif ARYA_DIRECT_DISTRIBUTION
        return true
        #else
        return false
        #endif
    }

    /// Call once for each export the person started that finished with a file.
    static func successfulExport(now: Date = Date(), defaults: UserDefaults = .standard) -> Bool {
        guard !suppressed else { return false }
        #if os(iOS)
        var state = ProPromptPolicy.decode(defaults.data(forKey: key))
        let show = ProPromptPolicy.successfulExport(&state, now: now, channelAvailable: channelAvailable)
        if let data = ProPromptPolicy.encode(state) { defaults.set(data, forKey: key) }
        return show
        #else
        var state = SupportPromptPolicy.decode(defaults.data(forKey: key))
        let show = SupportPromptPolicy.successfulExport(&state, now: now, channelAvailable: channelAvailable)
        if let data = SupportPromptPolicy.encode(state) { defaults.set(data, forKey: key) }
        return show
        #endif
    }

    static func record(_ choice: SupportPromptChoice, defaults: UserDefaults = .standard) {
        #if os(iOS)
        var state = ProPromptPolicy.decode(defaults.data(forKey: key))
        ProPromptPolicy.record(choice, in: &state)
        if let data = ProPromptPolicy.encode(state) { defaults.set(data, forKey: key) }
        #else
        var state = SupportPromptPolicy.decode(defaults.data(forKey: key))
        SupportPromptPolicy.record(choice, in: &state)
        if let data = SupportPromptPolicy.encode(state) { defaults.set(data, forKey: key) }
        #endif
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
                    Text(Self.title).font(.subheadline.weight(.semibold)).foregroundStyle(NativeEditorStyle.text)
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
    private static let title = "Export in 4K, ProRes & HDR"
    private static let message = "Editing and 1080p export stay free. Arya Pro adds 4K to 8K, Apple ProRes and HDR10/HLG export across iPhone, iPad and Mac."
    private static let action = "See Arya Pro"
    private static let hint = "Shows plans and prices. Nothing is charged until you confirm."
    #else
    private static let icon = "heart.fill"
    private static let label = "Optional tip"
    private static let title = "Enjoying Arya?"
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
