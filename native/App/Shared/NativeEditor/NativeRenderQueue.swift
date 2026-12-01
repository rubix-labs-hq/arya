import SwiftUI

struct NativeRenderQueue: View {
    @ObservedObject var model: NativeEditorModel

    private var jobs: [[String: Any]] {
        model.jobs.filter { $0.string("kind") == "export" }
            .sorted { $0.number("created") < $1.number("created") }
    }
    // The direct Mac app queues exports. iPhone, iPad and the Mac App Store edition run one at a time.
    #if os(iOS)
    static let guidance = "One export runs at a time. Keep Arya open until it finishes. Changing the timeline or its media cancels it. Finished files stay in Saved exports."
    static let emptyGuidance = "Choose your settings, then export."
    #else
    static let guidance = "Exports run in order. Keep the project open until they finish. Changing the timeline or its media cancels pending exports. Finished files stay in Saved exports."
    static let emptyGuidance = "Choose your settings, then export to add a render."
    #endif
    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Render queue").font(.subheadline.weight(.semibold))
            Text(Self.guidance).font(.caption).foregroundStyle(NativeEditorStyle.muted)
            if jobs.isEmpty {
                Text(Self.emptyGuidance).font(.caption).foregroundStyle(NativeEditorStyle.muted)
            }
            ForEach(jobs, id: \.jobID) { job in
                let spec = job.dictionary("spec")
                let name = job.string("output", spec.string("out", job.string("id")))
                let state = job.string("state")
                let active = ["queued", "running", "rendering"].contains(state)
                let cancelled = state == "cancelled" || state == "canceled" || job.string("error").lowercased().contains("cancel")
                VStack(alignment: .leading, spacing: 5) {
                    Text((name as NSString).lastPathComponent).font(.caption.weight(.semibold)).lineLimit(2)
                    Text(NativeDeliverPanel.presetName(spec.string("preset"))).font(.caption2).foregroundStyle(.secondary)
                    HStack(spacing: 6) {
                        if !cancelled && state == "done" {
                            Image(systemName: "checkmark.circle.fill")
                                .font(.caption)
                                .foregroundStyle(NativeEditorStyle.success)
                                .accessibilityHidden(true)
                        }
                        Text(cancelled ? "Cancelled" : state == "queued" ? "Waiting" : state == "done" ? "Completed" : state.capitalized)
                            .font(.caption).accessibilityIdentifier("native.render.state")
                        Spacer()
                        if active {
                            Button("Cancel") {
                                #if os(iOS)
                                NativeMobileExport.shared.userCancelled(job.string("id"))
                                #endif
                                model.perform { _ = try await model.call("/api/jobs/cancel", ["id": job.string("id")]) }
                            }.accessibilityLabel("Cancel \((name as NSString).lastPathComponent)")
                        }
                    }
                    if active { ProgressView(value: min(1, max(0, job.number("progress")))) }
                    if !job.string("deliveryWarning").isEmpty { Text(job.string("deliveryWarning")).font(.caption).foregroundStyle(NativeEditorStyle.warning) }
                    if !cancelled && !job.string("error").isEmpty { Text(job.string("error")).font(.caption).foregroundStyle(NativeEditorStyle.error) }
                }.padding(8).frame(maxWidth: .infinity, alignment: .leading)
                    .background(NativeEditorStyle.panelRaised, in: RoundedRectangle(cornerRadius: 6))
            }
        }
    }
}

private extension Dictionary where Key == String, Value == Any {
    var jobID: String { string("id") }
}
