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
        let bundleVersion = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.6.0"
        #if ARYA_DIRECT_DISTRIBUTION
        let updatesHighlight = NativeWhatsNewHighlight(
            id: "updates",
            icon: "arrow.down.circle",
            title: "Automatic verified updates",
            summary: "Arya for Mac now checks for signed, notarized releases automatically, shows what changed, and verifies each download's SHA-256 checksum before opening the installer."
        )
        #else
        let updatesHighlight = NativeWhatsNewHighlight(
            id: "updates",
            icon: "sparkles",
            title: "Release notes at a glance",
            summary: "After each App Store update, Arya shows a quick summary of new editing tools and improvements. Open What's New anytime from Help or the menu."
        )
        #endif
        return NativeWhatsNewRelease(
            version: bundleVersion,
            headline: "Smoother playback, sharper editing tools, and reliable exports",
            summary: "Arya \(bundleVersion) brings new transitions, faster timeline cleanup, independent speaker monitoring, and safer exports.",
            highlights: [
                NativeWhatsNewHighlight(
                    id: "transitions-color",
                    icon: "circle.lefthalf.filled",
                    title: "Gamma Cross, Blur Dissolve, and color accuracy",
                    summary: "Use Gamma Cross for natural brightness blends and Blur Dissolve for soft transitions. Anamorphic footage frames cleanly with proper pixel aspect ratios, and exports preserve Rec.709 and Rec.2020 color tags."
                ),
                NativeWhatsNewHighlight(
                    id: "timeline",
                    icon: "timeline.selection",
                    title: "Faster timeline cleanup",
                    summary: "Link selected clips, join adjacent cuts from the same source, and close gaps right from the clip menu, backed by tighter frame-accurate snapping and automatic project checks."
                ),
                NativeWhatsNewHighlight(
                    id: "audio",
                    icon: "speaker.wave.2",
                    title: "Independent audio monitoring",
                    summary: "Dim monitoring by 20 dB or mute speakers in the Audio mixer without changing your export mix or peak meters, alongside cleaner pitch-shifted and retimed sound."
                ),
                NativeWhatsNewHighlight(
                    id: "deliver",
                    icon: "square.and.arrow.up",
                    title: "Export estimates and YouTube chapters",
                    summary: "Preview estimated output file sizes before rendering, check available disk space ahead of long exports, and copy YouTube-ready chapter timestamps from your timeline markers."
                ),
                updatesHighlight,
            ]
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
