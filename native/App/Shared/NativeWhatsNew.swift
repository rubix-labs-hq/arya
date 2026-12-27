import ReelKit
import SwiftUI

struct NativeWhatsNewHighlight: Identifiable {
    let id: String
    let icon: String
    let title: String
    let summary: String
}

struct NativeWhatsNewRelease {
    let version: String
    let headline: String
    let summary: String
    let highlights: [NativeWhatsNewHighlight]

    static var current: NativeWhatsNewRelease {
        let bundleVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.6.1"
        var highlights = [
            NativeWhatsNewHighlight(id: "scissors", icon: "scissors", title: "Rejoin a cut", summary: "Select two adjacent pieces of the same shot to join them. Arya keeps the outer fades and checks that both pieces still match."),
            NativeWhatsNewHighlight(id: "checkmark.shield", icon: "checkmark.shield", title: "Keep edits intact", summary: "If joining would erase a transition, change a grade or skip a frame, Arya leaves the cut in place."),
            NativeWhatsNewHighlight(id: "waveform", icon: "waveform", title: "Keep audio in sync", summary: "When you shift a track, linked audio stops at the next clip so the picture and sound stay together."),
            NativeWhatsNewHighlight(id: "link", icon: "link", title: "Keep clip groups separate", summary: "Splitting or inserting footage in imported projects no longer links it to unrelated clips."),
        ]
        #if ARYA_DIRECT_DISTRIBUTION
        highlights.append(NativeWhatsNewHighlight(
            id: "updates", icon: "arrow.down.circle", title: "Update when you quit",
            summary: "From this version on, Arya can install verified updates when you quit. Manage automatic updates in Settings."
        ))
        #endif
        return NativeWhatsNewRelease(
            version: bundleVersion,
            headline: "Safer cuts and better audio sync",
            summary: "Clean up your timeline without losing the details of your edit.",
            highlights: highlights
        )
    }
}

@MainActor
enum NativeWhatsNewTracker {
    private static var evaluatedThisLaunch = false

    static func shouldPresentAfterUpgrade() -> Bool {
        guard !evaluatedThisLaunch else { return false }
        evaluatedThisLaunch = true
        let current = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        let defaults = UserDefaults.standard
        let decision = WhatsNewUpgradeGate.evaluate(
            currentVersion: current,
            lastSeenVersion: defaults.string(forKey: WhatsNewUpgradeGate.defaultsKey),
            suppressed: WhatsNewUpgradeGate.suppressed()
        )
        if let store = decision.versionToStore {
            defaults.set(store, forKey: WhatsNewUpgradeGate.defaultsKey)
        }
        return decision.shouldPresent
    }

    static func markCurrentSeen() {
        if let current = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String, !current.isEmpty {
            UserDefaults.standard.set(current, forKey: WhatsNewUpgradeGate.defaultsKey)
        }
    }
}

struct NativeWhatsNewView: View {
    var release: NativeWhatsNewRelease = .current
    var onContinue: (() -> Void)? = nil

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("WHAT'S NEW IN ARYA \(release.version)")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(NativeEditorStyle.accent)
                    Text(release.headline)
                        .font(.title2.weight(.semibold))
                        .fixedSize(horizontal: false, vertical: true)
                    Text(release.summary)
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Divider()
                VStack(alignment: .leading, spacing: 16) {
                    ForEach(release.highlights) { item in
                        HStack(alignment: .top, spacing: 12) {
                            Image(systemName: item.icon)
                                .font(.title3)
                                .foregroundStyle(NativeEditorStyle.accent)
                                .frame(width: 28, alignment: .center)
                                .accessibilityHidden(true)
                            VStack(alignment: .leading, spacing: 3) {
                                Text(item.title)
                                    .font(.headline)
                                    .fixedSize(horizontal: false, vertical: true)
                                Text(item.summary)
                                    .font(.subheadline)
                                    .foregroundStyle(.secondary)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                        }
                    }
                }
                if let onContinue {
                    Divider()
                    HStack {
                        Spacer()
                        Button("Continue") {
                            NativeWhatsNewTracker.markCurrentSeen()
                            onContinue()
                        }
                        .buttonStyle(.borderedProminent)
                        .keyboardShortcut(.defaultAction)
                    }
                }
            }
            .padding(24)
            .frame(maxWidth: 600, alignment: .leading)
        }
        .navigationTitle("What's New")
        .onAppear { NativeWhatsNewTracker.markCurrentSeen() }
    }
}

struct NativeWhatsNewSheet: View {
    var onDismiss: () -> Void

    var body: some View {
        NavigationStack {
            NativeWhatsNewView(onContinue: onDismiss)
                .toolbar {
                    ToolbarItem(placement: .confirmationAction) {
                        Button("Done") {
                            NativeWhatsNewTracker.markCurrentSeen()
                            onDismiss()
                        }
                    }
                }
        }
        .preferredColorScheme(.dark)
        .tint(NativeEditorStyle.accent)
    }
}
