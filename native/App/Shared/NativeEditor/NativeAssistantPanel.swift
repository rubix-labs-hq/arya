import ReelKit
import SwiftUI
import UniformTypeIdentifiers

enum NativeAssistantLayout {
    struct Regions {
        let header: Double
        let history: Double
        let context: Double
        let editor: Double
        let actions: Double
        let separator: Double
    }

    /// Large text or a narrow pane puts Send or Stop on its own row, above the model menu.
    static func stackedActions(width: Double, actionHeight: Double, accessibilityText: Bool) -> Bool {
        accessibilityText || !width.isFinite || width < 300 * max(1, actionHeight / 44)
    }

    /// The composer's action rows, their spacing, the scroll content's vertical padding and
    /// the inset of the field's border.
    static func actionBudget(actionHeight: Double, stacked: Bool) -> Double {
        let actionHeight = actionHeight.isFinite ? max(0, actionHeight) : 0
        return actionHeight * (stacked ? 2 : 1) + (stacked ? 8 : 0) + 20
    }

    /// One line of the draft's body text before scaling. Every iOS build, Mac Catalyst
    /// included, sets body text at the larger iOS size; the Mac app sets it at 13 points.
    #if os(iOS)
    static let draftLineHeight = 22.0
    #else
    static let draftLineHeight = 17.0
    #endif

    /// The draft grows with its lines, from two lines to about seven, then scrolls.
    /// A pane with little height, such as a phone on its side, starts at one line.
    static func preferredEditorHeight(text: String, width: Double, lineHeight: Double, minimumLines: Double = 2) -> Double {
        let lineHeight = lineHeight.isFinite ? max(10, lineHeight) : 17
        let width = width.isFinite ? max(40, width) : 240
        let perLine = max(8, width / (lineHeight * 0.5))
        let lines = text.split(separator: "\n", omittingEmptySubsequences: false)
            .reduce(0.0) { $0 + max(1, (Double($1.count) / perLine).rounded(.up)) }
        return min(lineHeight * 7 + 24, max(lineHeight * max(1, minimumLines) + 24, lines * lineHeight + 24))
    }

    /// Send and Stop are reserved first so they stay reachable, then the context chips and the
    /// draft. History takes the rest. Every region scrolls inside its own bounds, so the parts
    /// always add up to the pane height and a run starting or ending never moves the composer.
    static func regions(height: Double, header: Double, actions: Double, context: Double, preferredEditor: Double) -> Regions {
        func clean(_ value: Double) -> Double { value.isFinite ? max(0, value) : 0 }
        let height = clean(height)
        let header = min(height, clean(header))
        let separator = min(1, (height - header) / 2)
        let body = height - header - 2 * separator
        // Leave history and the draft usable before the actions take their full rows.
        let retained = min(120, body * 0.55)
        let actions = min(clean(actions), body - retained)
        var rest = body - actions
        // The chips get their full row while history and the draft keep 180 points between
        // them. In a shorter pane they take a quarter and scroll.
        let context = min(clean(context), max(rest * 0.25, rest - 180))
        rest -= context
        let editor = min(max(44, clean(preferredEditor)), rest * 0.6)
        return Regions(header: header, history: rest - editor, context: context, editor: editor, actions: actions, separator: separator)
    }

    /// One context chip: the width it wants, the least it can take, and whether it gets there
    /// in one step by swapping a word for an icon instead of cutting a name short.
    struct Chip {
        let ideal: Double
        let minimum: Double
        var collapses = false
    }

    /// Widths for the context chips on one line. Every chip keeps its own width while the row
    /// fits. When it does not, a chip that can swap its word for an icon does so first, because
    /// that loses nothing. Then the names are cut short, widest first, to a shared cap. The
    /// result is wider than `available` only when every chip is already at its minimum.
    static func chipWidths(_ chips: [Chip], available: Double, spacing: Double) -> [Double] {
        func clean(_ value: Double) -> Double { value.isFinite ? max(0, value) : 0 }
        let ideal = chips.map { clean($0.ideal) }
        let minimum = zip(chips, ideal).map { min(clean($0.minimum), $1) }
        var widths = ideal
        guard available.isFinite else { return widths }
        let budget = max(0, available) - clean(spacing) * Double(max(0, chips.count - 1))
        var over = widths.reduce(0, +) - budget
        for index in chips.indices where over > 0 && chips[index].collapses {
            over -= widths[index] - minimum[index]
            widths[index] = minimum[index]
        }
        guard over > 0 else { return widths }
        let names = chips.indices.filter { !chips[$0].collapses && minimum[$0] < ideal[$0] }
        let target = names.reduce(0) { $0 + ideal[$1] } - over
        func total(_ cap: Double) -> Double { names.reduce(0) { $0 + max(minimum[$1], min(ideal[$1], cap)) } }
        var low = 0.0, high = names.map { ideal[$0] }.max() ?? 0
        for _ in 0..<40 {
            let cap = (low + high) / 2
            if total(cap) > target { high = cap } else { low = cap }
        }
        // A cut name lands on a whole point. A name that still fits keeps its exact width.
        // `high` closes on the cap from above, so a cap that is already a whole point is kept.
        for index in names { widths[index] = high >= ideal[index] ? ideal[index] : max(minimum[index], high.rounded(.down)) }
        return widths
    }
}

/// The one labelled way into the assistant: it reads like the start of a request and shows
/// whether the assistant is ready, working or still needs setup.
struct NativeAssistantEntry: View {
    @ObservedObject var assistant: NativeAssistant
    let open: Bool
    /// A phone header: a 44-point target and no status text beside the label.
    var phone = false
    let action: () -> Void
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    /// At accessibility text sizes a phone header has no room for the label, so the entry
    /// keeps only its icon. VoiceOver still reads "Ask Arya".
    private var showsLabel: Bool { !(phone && dynamicTypeSize.isAccessibilitySize) }

    private var statusText: String { assistant.statusWord }
    private var dot: Color { assistant.statusColor }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if assistant.isWorking {
                    ProgressView().controlSize(.small).frame(width: 16, height: 16)
                } else {
                    Image(systemName: "text.bubble").overlay(alignment: .topTrailing) {
                        Circle().fill(dot).frame(width: 6, height: 6)
                            .overlay { Circle().stroke(NativeEditorStyle.background, lineWidth: 1) }
                            .offset(x: 3, y: -2)
                    }
                }
                if showsLabel { Text("Ask Arya").fontWeight(.medium).lineLimit(1).fixedSize() }
                if !phone && statusText != "Ready" {
                    Text(statusText).font(.caption).foregroundStyle(NativeEditorStyle.muted).lineLimit(1).fixedSize()
                }
            }
            .padding(.horizontal, phone ? 12 : 10)
            .frame(minHeight: (phone || NativeEditorStyle.touchControls) ? 44 : 30)
            .background(Capsule().fill(open ? NativeEditorStyle.selectionFill : NativeEditorStyle.background))
            .overlay { Capsule().stroke(open ? Color.clear : NativeEditorStyle.line) }
            .foregroundStyle(open ? NativeEditorStyle.accent : NativeEditorStyle.text)
            .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Ask Arya")
        .accessibilityValue("\(open ? "Open" : "Closed"), \(statusText)")
        .accessibilityHint("Opens the assistant with the request field ready.")
        .help(open ? "Hide the assistant (⌥⌘A)" : "Ask Arya to edit or explain (⌥⌘A)")
    }
}

/// The assistant's state in a word and a colour. The Ask Arya entry and the panel header both
/// read these, so the two never disagree.
extension NativeAssistant {
    var statusWord: String {
        if state == "cancelling" { return "Stopping" }
        if isWorking { return "Working" }
        if state == "error" { return "Failed" }
        if proposal != nil { return "Preview ready" }
        if !configured { return checking ? "Checking" : "Not set up" }
        return "Ready"
    }

    var statusColor: Color {
        if isWorking || (state != "error" && proposal != nil) { return NativeEditorStyle.accent }
        if state == "error" { return NativeEditorStyle.error }
        return configured ? NativeEditorStyle.success : NativeEditorStyle.muted
    }
}

// BEGIN SCRIPT IMPORT PRESENTATION
/// A reappearing picker must retain its original request and open only once.
struct NativeScriptImportPresentation {
    var isPresented = false
    private var started = false

    mutating func start() {
        guard !started else { return }
        started = true; isPresented = true
    }
}
// END SCRIPT IMPORT PRESENTATION

/// Completion and cancellation carry the context that presented this picker.
private struct NativeScriptImportPresenter: View {
    let context: NativeScriptImportContext
    let onCompletion: (NativeScriptImportContext, Result<[URL], Error>) -> Void
    let onCancellation: (NativeScriptImportContext) -> Void
    @State private var presentation = NativeScriptImportPresentation()

    var body: some View {
        Color.clear.frame(width: 0, height: 0)
            .onAppear { presentation.start() }
            .fileImporter(isPresented: $presentation.isPresented, allowedContentTypes: [.plainText, .json], allowsMultipleSelection: false,
                onCompletion: { result in onCompletion(context, result) },
                onCancellation: { onCancellation(context) })
    }
}

struct NativeAssistantPanel: View {
    @ObservedObject var assistant: NativeAssistant
    @ObservedObject var model: NativeEditorModel
    @ObservedObject private var chatGPT = NativeChatGPTAccount.shared
    var openSettings: (() -> Void)?
    var close: (() -> Void)?
    /// Set by the Ask Arya entry. The panel focuses the draft once and clears it, so restoring a
    /// saved layout or a programmatic page change never takes the keyboard.
    var focusRequest: Binding<Bool> = .constant(false)
    /// Presented as the phone sheet, whose navigation bar carries the title and settings.
    var inSheet = false
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var horizontalSizeClass
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    #endif
    @FocusState private var draftFocused: Bool
    /// Decides when the actions stack. It grows faster than the drawn rows on purpose.
    @ScaledMetric(relativeTo: .body) private var scaledActionHeight = 44.0
    /// One line of body text. A button is that line plus 14 points of padding, so the rows are
    /// budgeted from the control that is drawn and leave no empty band at large text sizes.
    @ScaledMetric(relativeTo: .body) private var scaledActionLine = 21.0
    private var actionHeight: Double { max(44, scaledActionLine + 14) }
    @ScaledMetric(relativeTo: .caption) private var activityFontSize = 11.0
    @ScaledMetric(relativeTo: .caption) private var scaledChipHeight = 26.0
    /// A text measure, not a target size: Mac Catalyst draws the draft at the iPad's body size.
    @ScaledMetric(relativeTo: .body) private var editorLineHeight = NativeAssistantLayout.draftLineHeight
    @State private var reviewingSharing = false
    @State private var settings = false
    @State private var scriptImportContext: NativeScriptImportContext?
    @State private var scriptImportRequestID: UUID?
    @State private var inspectedReceipt: NativeChangeReceipt?
    @State private var inspectedReferences: NativeAssistantReferenceInspection?
    @State private var activityExpanded = false
    @State private var runReceipts = NativeAssistantRunReceipts()
    @State private var draftWidth = 280.0
    /// Counts the times the run line grew a second line, so the history can keep it in view.
    @State private var runLineGrowth = 0
    @State private var signingIn = false
    @State private var setupNotice: String?
    /// The wrapped placeholder with its padding, measured at the draft's width.
    @State private var placeholderHeight = 0.0
    /// The history's height, the times it got shorter while the latest item was in view, and
    /// where the setup card, the preview and the end sit in the visible history.
    @State private var historyHeight = 0.0
    @State private var historyShrinks = 0
    @State private var latestSpans: [String: ClosedRange<Double>] = [:]

    private var chipHeight: Double { max(Self.touch ? 44 : 26, scaledChipHeight) }
    /// The least a name chip is cut to: room for its icon and about ten letters. A row that
    /// needs less than this per name scrolls instead, so a name never shrinks to two letters.
    private var chipNameFloor: Double { max(chipHeight * 3, scaledChipHeight * 4) }
    private var headerHeight: Double { max(Double(NativeEditorStyle.minimumControlHeight), Self.touch ? actionHeight : 0) }
    /// A phone on its side: the composer starts at one line so the conversation keeps its room.
    private var shortPane: Bool {
        #if os(iOS)
        verticalSizeClass == .compact
        #else
        false
        #endif
    }

    var body: some View {
        GeometryReader { geometry in
            let width = geometry.size.width
            let stacked = NativeAssistantLayout.stackedActions(width: width, actionHeight: max(44, scaledActionHeight), accessibilityText: dynamicTypeSize.isAccessibilitySize)
            let regions = NativeAssistantLayout.regions(height: geometry.size.height, header: inSheet ? 0 : headerHeight,
                actions: NativeAssistantLayout.actionBudget(actionHeight: actionHeight, stacked: stacked),
                context: chipHeight + 18,
                // An empty draft is at least as tall as its wrapped placeholder, so large text never cuts it.
                preferredEditor: max(model.assistantDraft.isEmpty ? placeholderHeight : 0,
                    NativeAssistantLayout.preferredEditorHeight(text: model.assistantDraft, width: width - 40, lineHeight: editorLineHeight, minimumLines: shortPane ? 1 : 2)))
            VStack(alignment: .leading, spacing: 0) {
                if regions.header > 0 {
                    assistantHeader.frame(height: regions.header).clipped()
                }
                Rectangle().fill(NativeEditorStyle.line).frame(height: regions.separator)
                conversationScroll.frame(height: regions.history).clipped()
                Rectangle().fill(NativeEditorStyle.line).frame(height: regions.separator)
                composer(width: width, regions: regions, stacked: stacked)
            }.frame(width: width, height: geometry.size.height, alignment: .topLeading)
        }
        .foregroundStyle(NativeEditorStyle.text).tint(NativeEditorStyle.accent)
        .background(NativeEditorStyle.panel)
        #if os(iOS)
        .transaction { transaction in if reduceMotion { transaction.disablesAnimations = true } }
        .toolbar {
            if inSheet {
                ToolbarItem(placement: .topBarLeading) {
                    Button { showSettings() } label: { Image(systemName: "gearshape") }
                        .accessibilityLabel("Assistant account settings")
                }
                if assistant.usesDirectAPISession && !assistant.chat.isEmpty && !assistant.isWorking {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button("New chat") { assistant.startNewDirectChat() }
                            .accessibilityLabel("Start a new chat")
                    }
                }
            }
        }
        .navigationBarTitleDisplayMode(inSheet ? .inline : .automatic)
        #endif
        .onAppear { takeFocusRequest(); focusPinnedRequest() }
        .onChange(of: model.assistantFocusRequests) { _, _ in focusPinnedRequest() }
        .onChange(of: focusRequest.wrappedValue) { _, requested in if requested { takeFocusRequest() } }
        .task { await refreshAccountsIfIdle() }
        .task(id: suggestionKey) { await assistant.refreshSuggestions(selection: model.selectedIDs, composition: model.composition) }
        .task(id: proposalKey) { await assistant.refreshProposalCurrency() }
        .onChange(of: scenePhase) { previous, current in
            if current == .active && previous != .active { Task { await refreshAccountsIfIdle() } }
        }
        .background {
            if let context = scriptImportContext {
                NativeScriptImportPresenter(context: context, onCompletion: readScriptImport, onCancellation: cancelScriptImport)
                    .id(context.id)
            }
        }
        .onDisappear { invalidateScriptImport() }
        .sheet(isPresented: $reviewingSharing) { NativeAssistantSharingReview(assistant: assistant) }
        .sheet(isPresented: $settings) {
            NavigationStack {
                NativeAssistantSettings(assistant: assistant).navigationTitle("Assistant settings")
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { settings = false } } }
            }.preferredColorScheme(.dark).tint(NativeEditorStyle.accent)
            #if os(macOS)
            .frame(minWidth: 320, minHeight: 300)
            #endif
        }
        .sheet(item: $inspectedReceipt) { receipt in
            NavigationStack {
                ScrollView([.vertical, .horizontal]) {
                    Text(receipt.displayJSON).font(.system(size: 11, design: .monospaced)).textSelection(.enabled)
                        .fixedSize(horizontal: true, vertical: true).padding(16)
                }.background(NativeEditorStyle.background).foregroundStyle(NativeEditorStyle.text)
                    .navigationTitle("Edit \(receipt.version) JSON diff")
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { inspectedReceipt = nil } } }
            }.preferredColorScheme(.dark).tint(NativeEditorStyle.accent)
            #if os(macOS)
            .frame(minWidth: 320, minHeight: 300)
            #endif
        }
        .sheet(item: $inspectedReferences) { inspection in
            NavigationStack {
                VStack(alignment: .leading, spacing: 0) {
                    if let note = inspection.note {
                        Text(note).font(.caption).foregroundStyle(NativeEditorStyle.muted)
                            .fixedSize(horizontal: false, vertical: true)
                            .frame(maxWidth: .infinity, alignment: .leading).padding(12)
                    }
                    ScrollView([.vertical, .horizontal]) {
                        Text(inspection.text).font(.system(size: 11, design: .monospaced)).textSelection(.enabled)
                            .fixedSize(horizontal: true, vertical: true).padding(16)
                    }
                }.navigationTitle(inspection.title)
                    .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { inspectedReferences = nil } } }
            }.preferredColorScheme(.dark).tint(NativeEditorStyle.accent)
            #if os(macOS)
            .frame(minWidth: 320, minHeight: 300)
            #endif
        }
    }

    private func focusPinnedRequest() {
        guard model.assistantFocusRequests > 0 else { return }
        model.assistantFocusRequests = 0
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(150))
            draftFocused = true
        }
    }

    private func takeFocusRequest() {
        guard focusRequest.wrappedValue else { return }
        focusRequest.wrappedValue = false
        // A phone keeps the viewer above the medium sheet, so the keyboard waits for a tap there.
        #if os(iOS)
        if horizontalSizeClass == .compact { return }
        #endif
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(150))
            draftFocused = true
        }
    }

    private var assistantHeader: some View {
        HStack(spacing: 8) {
            Image(systemName: "text.bubble").foregroundStyle(NativeEditorStyle.accent)
            Text("Arya").font(.system(size: 13, weight: .semibold)).lineLimit(1)
            HStack(spacing: 4) {
                Circle().fill(assistant.statusColor).frame(width: 6, height: 6)
                Text(assistant.statusWord).font(.caption).foregroundStyle(NativeEditorStyle.muted).lineLimit(1)
            }.accessibilityElement(children: .combine)
            Spacer(minLength: 0)
            if assistant.usesDirectAPISession && !assistant.chat.isEmpty && !assistant.isWorking {
                Button { assistant.startNewDirectChat() } label: {
                    Label("New chat", systemImage: "square.and.pencil")
                }
                .buttonStyle(NativeAssistantQuietButtonStyle())
                .accessibilityLabel("Start a new chat")
                .help("Clear this direct API conversation and start a fresh chat")
            }
            Button { showSettings() } label: { Image(systemName: "gearshape") }
                .accessibilityLabel("Assistant account settings").help("Assistant settings")
            if let close {
                Button(action: close) { Image(systemName: "xmark") }
                    .accessibilityLabel("Close Assistant").help("Close Assistant (⌥⌘A)")
            }
        }
        .buttonStyle(NativeToolbarButtonStyle()).padding(.leading, 12).padding(.trailing, 4)
    }

    // MARK: History

    private var conversationScroll: some View {
        ScrollViewReader { proxy in
            ScrollView {
                conversationContent.padding(12)
            }.frame(minWidth: 0, maxWidth: .infinity, maxHeight: .infinity)
            .coordinateSpace(.named(Self.historySpace))
            #if os(iOS)
            .scrollDismissesKeyboard(.interactively)
            #endif
            .onAppear { scrollToLatest(proxy) }
            .onChange(of: assistant.state) { _, _ in scrollToLatest(proxy) }
            .onChange(of: assistant.partialReply) { _, _ in if assistant.isWorking { proxy.scrollTo("end", anchor: .bottom) } }
            .onChange(of: assistant.chat.count) { _, _ in scrollToLatest(proxy) }
            .onChange(of: model.changeReceipts.count) { _, _ in scrollToLatest(proxy) }
            .onChange(of: assistant.proposal?.id) { _, _ in scrollToLatest(proxy) }
            .onChange(of: runLineGrowth) { _, _ in scrollToLatest(proxy) }
            // A change that has just landed is the thing to read, even while the setup card would
            // otherwise hold the top of a short sheet: bring its result card and Undo into view.
            .onChange(of: assistant.lastChange?.id) { _, id in
                guard id != nil else { return }
                Task { @MainActor in
                    try? await Task.sleep(for: .milliseconds(250))
                    withAnimation(reduceMotion ? nil : NativeMotion.content) { proxy.scrollTo("receipts", anchor: .bottom) }
                }
            }
            #if DEBUG
            .onChange(of: assistant.fixtureScroll) { _, _ in scrollToLatest(proxy) }
            #endif
            // The keyboard, a smaller sheet detent or window, or a longer draft makes the history
            // shorter. If the setup card, a waiting preview or the newest message was in view, it
            // is brought back into view once the height settles. Someone reading earlier messages
            // is left where they are, and a taller history needs no scroll. Scrolling never
            // changes the height, so this cannot loop. An empty chat has nothing below its
            // opening sentence to bring back, so it keeps that sentence at the top.
            .onGeometryChange(for: Double.self) { $0.size.height } action: { height in
                let emptyChat = assistant.chat.isEmpty && assistant.configured && assistant.proposal == nil
                if height < historyHeight - 1, !emptyChat, let span = latestSpans[latestTarget],
                   span.upperBound >= -1, span.lowerBound <= historyHeight + 1 { historyShrinks += 1 }
                historyHeight = height
            }
            .task(id: historyShrinks) {
                guard historyShrinks > 0 else { return }
                try? await Task.sleep(for: .milliseconds(150))
                if !Task.isCancelled { scrollToLatest(proxy) }
            }
        }
    }

    /// A preview that is waiting keeps Apply and Discard in view, even with an earlier result
    /// card below it. While the assistant is not set up, the setup card is the thing to read, so
    /// keep its heading, reason and primary action in view. In a short phone sheet, scrolling to
    /// the end would hide them, with or without earlier messages.
    private func scrollToLatest(_ proxy: ScrollViewProxy) {
        proxy.scrollTo(latestTarget, anchor: latestTarget == "setup" ? .top : .bottom)
    }

    private var latestTarget: String {
        if assistant.proposal != nil && !assistant.isWorking { return "preview" }
        return assistant.configured ? "end" : "setup"
    }

    fileprivate static let historySpace = "editor.assistant.history"

    /// Records where a scroll target sits in the visible history.
    private func latestSpan(_ id: String) -> some ViewModifier {
        LatestSpan { latestSpans[id] = $0 }
    }

    private var conversationContent: some View {
        VStack(alignment: .leading, spacing: 14) {
            // Before any conversation the panel says what Arya does, then offers setup or suggestions.
            if !assistant.configured && assistant.chat.isEmpty {
                introBlock
                setupCard.id("setup").modifier(latestSpan("setup"))
            }
            if assistant.configured && assistant.provider == "chatgpt" && assistant.routingMode == "manual", let modelsError = chatGPT.modelsError {
                VStack(alignment: .leading, spacing: 6) {
                    Label("Could not refresh ChatGPT models", systemImage: "exclamationmark.triangle").font(.system(size: 11, weight: .semibold))
                    Text(modelsError).font(.caption).foregroundStyle(NativeEditorStyle.muted).fixedSize(horizontal: false, vertical: true)
                    Button { Task { await chatGPT.refreshModels() } } label: {
                        Text(chatGPT.loadingModels ? "Checking models…" : "Retry model check")
                    }
                    .buttonStyle(NativeSecondaryButtonStyle(height: Self.touch ? 44 : 28))
                    .disabled(chatGPT.loadingModels || assistant.isWorking)
                }.padding(10).frame(maxWidth: .infinity, alignment: .leading)
                .background(NativeEditorStyle.background, in: RoundedRectangle(cornerRadius: 6))
                .accessibilityElement(children: .contain)
            }
            if let diagnostic = assistant.localDiagnostic {
                VStack(alignment: .leading, spacing: 5) {
                    Label("Latest local tool failure", systemImage: "exclamationmark.triangle").font(.system(size: 11, weight: .semibold))
                    Text(diagnostic).font(.system(size: 12)).textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true)
                    Text("A tool reported an error. Earlier committed edits may still be present.")
                        .font(.caption).foregroundStyle(NativeEditorStyle.muted)
                        .fixedSize(horizontal: false, vertical: true)
                }.padding(10).frame(maxWidth: .infinity, alignment: .leading)
                .background(NativeEditorStyle.background, in: RoundedRectangle(cornerRadius: 6))
                .accessibilityElement(children: .combine)
            }
            let history = (try? JSON.parse(assistant.chatHistoryStatus.text) as? [String: Any]) ?? [:]
            if let warning = history["warning"] as? String {
                Text(warning).font(.caption).foregroundStyle(NativeEditorStyle.muted).fixedSize(horizontal: false, vertical: true)
            }
            if history.number("restored") > 0 {
                Text("Saved display history · previous messages and reference labels. Runs and permissions are checked again.").font(.caption).foregroundStyle(NativeEditorStyle.muted).fixedSize(horizontal: false, vertical: true)
            }
            // Suggestions wait until the assistant can take them, so the setup card stays calm.
            if assistant.chat.isEmpty && assistant.configured { emptyState }
            ForEach(Array(assistant.chat.enumerated()), id: \.offset) { index, message in
                messageRow((try? JSON.parse(message.text) as? [String: Any]) ?? [:],
                           retry: index == assistant.chat.count - 1 && assistant.state == "error" ? lastRequest : nil).id(index)
                    .transition(NativeMotion.rise(reduceMotion: reduceMotion))
            }
            if assistant.isWorking && !assistant.partialReply.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    Text("Writing…").font(.caption).foregroundStyle(NativeEditorStyle.muted)
                        .modifier(NativeAssistantPulse(active: !reduceMotion))
                    Text(assistant.partialReply).font(.body).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                }.frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine).accessibilityLabel("Reply in progress: \(assistant.partialReply)")
                .id("stream").transition(.opacity)
            }
            if assistant.startedAt != nil { runActivity.id("progress").transition(.opacity) }
            // A failure without its own message still gets its next step, as a button.
            if assistant.state == "error", let request = lastRequest, !lastMessageFailed {
                retryButton(request)
            }
            changeCards
            // After a conversation the reason Send is off sits last, and the history scrolls to its top.
            if !assistant.configured && !assistant.chat.isEmpty { setupCard.id("setup").modifier(latestSpan("setup")) }
            Color.clear.frame(height: 1).id("end").modifier(latestSpan("end"))
        }
        // With nothing said yet the introduction sits just above the composer, where the eye and
        // the hand already are, not at the top of an empty pane.
        .frame(minWidth: 0, maxWidth: .infinity, minHeight: assistant.chat.isEmpty && assistant.proposal == nil ? max(0, historyHeight - 24) : nil,
               alignment: assistant.chat.isEmpty ? .bottomLeading : .leading)
        .animation(reduceMotion ? nil : NativeMotion.content, value: assistant.chat.count)
        .animation(reduceMotion ? nil : NativeMotion.content, value: assistant.state)
        .animation(reduceMotion ? nil : NativeMotion.content, value: assistant.proposal?.id)
        .animation(reduceMotion ? nil : NativeMotion.content, value: model.changeReceipts.count)
    }

    /// What the assistant is, in one line, under its mark.
    private var introBlock: some View {
        VStack(alignment: .leading, spacing: 8) {
            Image(systemName: "text.bubble").font(.system(size: 17, weight: .medium))
                .foregroundStyle(NativeEditorStyle.accent)
                .frame(width: 36, height: 36)
                .background(NativeEditorStyle.selectionFill, in: Circle())
                .accessibilityHidden(true)
            // The promise follows Preview changes: with it off a request can edit at once.
            Text(assistant.previewChanges ? "Tell Arya what to change. You approve every edit."
                 : "Tell Arya what to change. Edits apply right away, and you can undo them.")
                .font(.callout.weight(.medium)).fixedSize(horizontal: false, vertical: true)
        }.frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
    }

    private var lastMessageFailed: Bool {
        guard let last = assistant.chat.last else { return false }
        return ((try? JSON.parse(last.text) as? [String: Any]) ?? [:])["error"] as? Bool == true
    }

    /// The next step after a failed request. It puts the request back in the draft to send again.
    private func retryButton(_ request: [String: Any]) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Button { editRequest(request) } label: { Label("Try again", systemImage: "arrow.clockwise") }
                .buttonStyle(NativeSecondaryButtonStyle(height: Self.touch ? 44 : 30))
                .disabled(!model.assistantDraft.isEmpty)
                .help("Put the failed request back in the draft to send again. Clear the current draft first.")
                .accessibilityHint("Puts the failed request back in the draft.")
            if !model.assistantDraft.isEmpty {
                Text("Clear the draft to put the failed request back.")
                    .font(.caption2).foregroundStyle(NativeEditorStyle.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private var emptyState: some View {
        VStack(alignment: .leading, spacing: 10) {
            introBlock
            Text(model.selectedIDs.isEmpty ? "Ask for an edit, or ask a question about this project." : "Ask for an edit to the selection, or a question about it.")
                .font(.callout).foregroundStyle(NativeEditorStyle.muted).fixedSize(horizontal: false, vertical: true)
            // Suggestions only fill an empty draft, so one never replaces typed text.
            // Each one is sent as a prompt, not as a script or screenplay.
            if !assistant.suggestions.isEmpty && model.assistantDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(assistant.suggestions.prefix(4)) { item in
                        Button { useSuggestion(item) } label: {
                            Label(item.label, systemImage: "arrow.turn.down.right")
                                .font(.callout).frame(maxWidth: .infinity, minHeight: Self.touch ? 44 : 32, alignment: .leading)
                                .padding(.horizontal, 10).contentShape(Rectangle())
                        }.buttonStyle(.plain)
                            .background(NativeEditorStyle.panelRaised, in: RoundedRectangle(cornerRadius: NativeRadius.panel))
                            .overlay { RoundedRectangle(cornerRadius: NativeRadius.panel).stroke(NativeEditorStyle.line) }
                            .disabled(assistant.isWorking)
                            .help(item.prompt + " It goes into the draft for you to review before sending.")
                    }
                }.accessibilityElement(children: .contain).accessibilityLabel("Suggested requests")
            }
        }.padding(.top, 4).frame(maxWidth: .infinity, alignment: .leading)
    }

    private func useSuggestion(_ item: NativeAssistantSuggestion) {
        guard model.assistantDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return }
        model.assistantInputKind = "prompt"; model.assistantDraft = item.prompt
        #if os(macOS)
        draftFocused = true
        #endif
    }

    @ViewBuilder private func messageRow(_ fields: [String: Any], retry: [String: Any]? = nil) -> some View {
        let fromUser = ["you", "user"].contains(fields.string("role"))
        let text = fields.string("text")
        if fromUser {
            // What the request attached, above its words, as the composer showed it when it was sent.
            let chips = NativeAskAryaSentChips.make(fields["refs"]) { nativeTimecode($0, fps: model.fps) }
            VStack(alignment: .trailing, spacing: 4) {
                if !chips.isEmpty {
                    NativeAssistantChipFlow(spacing: 4) {
                        ForEach(Array(chips.enumerated()), id: \.offset) { _, chip in NativeAssistantSentChip(chip: chip) }
                    }
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("Attached: \(chips.map(\.text).joined(separator: ", "))")
                    .accessibilityIdentifier("editor.assistant.sentContext")
                }
                Text(text).font(.body).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    .padding(.horizontal, 12).padding(.vertical, 8)
                    .background(NativeEditorStyle.panelRaised, in: RoundedRectangle(cornerRadius: 12))
                    .overlay { RoundedRectangle(cornerRadius: 12).stroke(NativeEditorStyle.line) }
                HStack(spacing: 4) {
                    attachedContextButton(fields)
                    Button { editRequest(fields) } label: { Label("Edit request", systemImage: "pencil") }
                        .buttonStyle(NativeAssistantQuietButtonStyle())
                        .disabled(assistant.isWorking || !model.assistantDraft.isEmpty || text.isEmpty)
                        .help("Edit this request as a new draft. Clear the current draft first.")
                }
            }.frame(maxWidth: .infinity, alignment: .trailing).padding(.leading, 28)
        } else {
            let failed = fields["error"] as? Bool == true
            // Every reply is signed Arya. The account saved with it is quiet detail on the same
            // line, so an earlier reply still says who answered after another run or a restore.
            let title = failed ? "Arya could not finish" : "Arya"
            let account = NativeAssistant.providerName(fields.string("provider"))
            let reply = VStack(alignment: .leading, spacing: 4) {
                Label {
                    Text(title) + Text(account.isEmpty ? "" : " · \(account)").fontWeight(.regular).foregroundStyle(NativeEditorStyle.muted)
                } icon: { Image(systemName: failed ? "exclamationmark.triangle.fill" : "text.bubble") }
                    .font(.caption.weight(.medium)).foregroundStyle(failed ? NativeEditorStyle.error : NativeEditorStyle.muted)
                    .accessibilityLabel(account.isEmpty ? title : "\(title), answered by \(account)")
                Text(text).font(.body).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            }.frame(maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .combine)
            if failed {
                // A failure is a card: what happened, then the one next step directly under it.
                VStack(alignment: .leading, spacing: 10) {
                    reply
                    if let retry { retryButton(retry) }
                }
                .padding(10).frame(maxWidth: .infinity, alignment: .leading)
                .background(NativeEditorStyle.background, in: RoundedRectangle(cornerRadius: NativeRadius.panel))
                .overlay { RoundedRectangle(cornerRadius: NativeRadius.panel).stroke(NativeEditorStyle.error.opacity(0.45)) }
                .accessibilityElement(children: .contain).accessibilityLabel("Request failed")
            } else { reply }
        }
    }

    @ViewBuilder private func attachedContextButton(_ fields: [String: Any]) -> some View {
        if let refs = fields["refs"] as? [String: Any], !refs.isEmpty {
            let layers = refs.dictionary("sourceSelection")["nativeLayerIDs"] as? [String] ?? refs["clips"] as? [String] ?? []
            Button { inspectedReferences = NativeAssistantReferenceInspection(text: JSON(any: refs).text) } label: {
                Label(layers.isEmpty ? "Context" : layers.count == 1 ? "1 layer" : "\(layers.count) layers", systemImage: "paperclip")
            }.buttonStyle(NativeAssistantQuietButtonStyle())
                .accessibilityLabel(layers.isEmpty ? "Inspect attached context" : "Inspect \(layers.count) attached layer\(layers.count == 1 ? "" : "s")")
        } else if let labels = fields["refs"] as? [[String: Any]], !labels.isEmpty {
            // A request restored from saved history keeps only the labels of what it attached.
            Button { inspectedReferences = NativeAssistantReferenceInspection(text: JSON(any: labels).text) } label: {
                Label("References", systemImage: "paperclip")
            }.buttonStyle(NativeAssistantQuietButtonStyle())
                .accessibilityLabel("Inspect historical reference labels")
        }
    }

    /// The newest request in the conversation, for Edit and retry after a failed run.
    private var lastRequest: [String: Any]? {
        for message in assistant.chat.reversed() {
            let fields = (try? JSON.parse(message.text) as? [String: Any]) ?? [:]
            if ["you", "user"].contains(fields.string("role")) { return fields.string("text").isEmpty ? nil : fields }
        }
        return nil
    }

    private func editRequest(_ fields: [String: Any]) {
        guard !assistant.isWorking, model.assistantDraft.isEmpty, !fields.string("text").isEmpty else { return }
        model.assistantDraft = fields.string("text")
        let labels = fields["refs"] as? [[String: Any]] ?? []
        let kind = fields.dictionary("refs").string("inputKind", labels.first { $0.string("kind") == "input_kind" }?.string("id") ?? "prompt")
        model.assistantInputKind = ["prompt", "script", "screenplay"].contains(kind) ? kind : "prompt"
    }

    // MARK: Setup

    /// ChatGPT is the one-tap path when no other connection is set up. Otherwise the existing
    /// connection is fixed in Assistant settings.
    private var chatGPTPrimary: Bool {
        // When the Keychain refused or could not decode the saved entry, or Anthropic API is selected,
        // keep that connection's own recovery flow instead of offering a new ChatGPT sign-in.
        NativeChatGPT.supported && !chatGPT.status.signedIn
            && chatGPT.status.storage != .unavailable && chatGPT.status.storage != .unreadable
            && assistant.provider != "anthropic"
            && (assistant.provider == "chatgpt" || assistant.endpoint.isEmpty)
    }

    /// The model's first-run reasons point at Assistant settings. Beside a Continue with ChatGPT
    /// button the card says what that button does.
    private var setupReason: String {
        let pointsAtSettings = ["Choose your signed-in subscription agent in Assistant settings.",
                                "Continue with ChatGPT in Assistant settings to use your ChatGPT plan."]
        if chatGPTPrimary && pointsAtSettings.contains(assistant.reason) { return "Use your ChatGPT plan for eligible requests." }
        // The model's wording for "no account chosen yet", said plainly.
        if assistant.reason == pointsAtSettings[0] { return "Choose the signed-in account Arya should use. You do this once, in Assistant settings." }
        return assistant.reason
    }

    private var chatGPTWaiting: Bool { chatGPT.status.phase == .waiting || chatGPT.status.phase == .exchanging }
    private var showsChatGPTWaiting: Bool {
        NativeChatGPT.supported && chatGPTWaiting && (chatGPTPrimary || assistant.provider == "chatgpt")
    }
    private var chatGPTNeedsPlan: Bool {
        NativeChatGPT.supported && assistant.provider == "chatgpt" && assistant.routingMode == "manual"
            && chatGPT.status.signedIn && !chatGPT.status.planUsage && !chatGPTWaiting
    }
    private var chatGPTModelsFailed: Bool {
        NativeChatGPT.supported && assistant.provider == "chatgpt" && assistant.routingMode == "manual"
            && chatGPT.status.signedIn && chatGPT.status.planUsage && chatGPT.modelsError != nil
    }
    private var chatGPTVaultRecovery: Bool {
        NativeChatGPT.supported && assistant.provider == "chatgpt" && assistant.routingMode == "manual"
            && (chatGPT.status.storage == .unavailable || chatGPT.status.storage == .unreadable)
    }

    private var setupCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("Set up Arya").font(.callout.weight(.semibold))
            Text(setupReason).font(.caption).foregroundStyle(NativeEditorStyle.muted).fixedSize(horizontal: false, vertical: true)
            if showsChatGPTWaiting {
                Label(chatGPT.status.phase == .exchanging ? "Finishing sign-in…" : "Finish signing in on the ChatGPT page.", systemImage: "hourglass")
                    .font(.caption).fixedSize(horizontal: false, vertical: true)
                if chatGPT.status.phase == .waiting {
                    Button { reopenChatGPT() } label: { Text("Open sign-in page again") }
                        .buttonStyle(NativePrimaryButtonStyle(fill: true)).disabled(signingIn || assistant.isWorking)
                }
                Button { cancelChatGPT() } label: { Text("Cancel sign-in") }
                    .buttonStyle(NativeSecondaryButtonStyle(height: Self.touch ? 44 : 30)).disabled(signingIn)
                Button { showSettings() } label: { Text("Assistant settings") }
                    .buttonStyle(NativeAssistantQuietButtonStyle())
            } else if chatGPTNeedsPlan {
                Button { startChatGPT(account: chatGPT.status.active, enablePlan: true) } label: {
                    Text(signingIn ? "Opening ChatGPT…" : "Turn on ChatGPT plan usage")
                }
                .buttonStyle(NativePrimaryButtonStyle(fill: true)).disabled(signingIn || assistant.isWorking)
                Button { showSettings() } label: { Text("Assistant settings") }
                    .buttonStyle(NativeAssistantQuietButtonStyle())
            } else if chatGPTModelsFailed, let modelsError = chatGPT.modelsError {
                Text(modelsError).font(.caption).foregroundStyle(NativeEditorStyle.error).fixedSize(horizontal: false, vertical: true)
                Button { Task { await chatGPT.refreshModels() } } label: {
                    Text(chatGPT.loadingModels ? "Checking models…" : "Retry model check")
                }
                .buttonStyle(NativePrimaryButtonStyle(fill: true)).disabled(chatGPT.loadingModels || assistant.isWorking)
                Button { showSettings() } label: { Text("Assistant settings") }
                    .buttonStyle(NativeAssistantQuietButtonStyle())
            } else if chatGPTVaultRecovery {
                if chatGPT.status.storage == .unreadable {
                    Text("The saved ChatGPT sign-in in Keychain could not be decoded. Check again after unlocking this device, or sign in again in Assistant settings to replace it.")
                        .font(.caption).foregroundStyle(NativeEditorStyle.muted).fixedSize(horizontal: false, vertical: true)
                }
                Button { Task { await chatGPT.load(userInitiated: true) } } label: { Text("Check saved sign-in") }
                    .buttonStyle(NativePrimaryButtonStyle(fill: true)).disabled(signingIn || assistant.isWorking)
                Button { showSettings() } label: { Text("Assistant settings") }
                    .buttonStyle(NativeAssistantQuietButtonStyle())
            } else {
                if chatGPTPrimary, [.failed, .cancelled, .expired].contains(chatGPT.status.phase), !chatGPT.status.message.isEmpty {
                    Text(chatGPT.status.message).font(.caption).foregroundStyle(NativeEditorStyle.muted).fixedSize(horizontal: false, vertical: true)
                }
                if chatGPTPrimary {
                    Button { startChatGPT() } label: { Text(signingIn ? "Opening ChatGPT…" : "Continue with ChatGPT") }
                        .buttonStyle(NativePrimaryButtonStyle(fill: true)).disabled(signingIn || assistant.isWorking)
                    Button { showSettings() } label: { Text("Other ways to connect") }
                        .buttonStyle(NativeAssistantQuietButtonStyle())
                } else {
                    Button { showSettings() } label: { Text("Assistant settings") }
                        .buttonStyle(NativePrimaryButtonStyle(fill: true))
                }
            }
            if let setupNotice {
                Text(setupNotice).font(.caption).foregroundStyle(NativeEditorStyle.error).fixedSize(horizontal: false, vertical: true)
            }
            // The draft is only mentioned when there is one, as in the browser editor.
            Text(model.assistantDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? "Editing works without an account." : "Editing works without an account. Your draft is kept.")
                .font(.caption).foregroundStyle(NativeEditorStyle.muted).fixedSize(horizontal: false, vertical: true)
        }
        .padding(12).frame(maxWidth: .infinity, alignment: .leading)
        .background(NativeEditorStyle.background, in: RoundedRectangle(cornerRadius: NativeRadius.panel))
        .overlay { RoundedRectangle(cornerRadius: NativeRadius.panel).stroke(NativeEditorStyle.line) }
        .accessibilityElement(children: .contain).accessibilityLabel("Assistant setup")
    }

    /// The same sign-in Assistant settings starts, including reopening or cancelling directly in the panel.
    private func startChatGPT(account id: String? = nil, enablePlan: Bool = false) {
        guard !signingIn, !assistant.isWorking else { return }
        signingIn = true; setupNotice = nil
        Task { @MainActor in
            assistant.beginChatGPTChoice()
            do {
                if !(try await chatGPT.signIn(account: id, enablePlan: enablePlan)) {
                    setupNotice = "Arya could not open the sign-in page. Use Open sign-in page again."
                }
            } catch {
                assistant.abandonChatGPTChoice()
                setupNotice = error.localizedDescription
            }
            signingIn = false
        }
    }

    private func reopenChatGPT() {
        guard !signingIn else { return }
        signingIn = true; setupNotice = nil
        Task { @MainActor in
            if !(await chatGPT.service.reopenSignInPage()), await chatGPT.service.status().phase == .waiting {
                setupNotice = "Arya could not open the sign-in page. Cancel sign-in and try again."
            }
            await chatGPT.sync()
            signingIn = false
        }
    }

    private func cancelChatGPT() {
        guard !signingIn else { return }
        signingIn = true; setupNotice = nil
        Task { @MainActor in
            _ = await chatGPT.service.cancelSignIn()
            await chatGPT.sync()
            assistant.abandonChatGPTChoice()
            signingIn = false
        }
    }

    // MARK: Run status and results

    /// One quiet line while a request runs or after it ends. Details and the route expand from it.
    private var runActivity: some View {
        TimelineView(.animation(minimumInterval: 1, paused: !assistant.isWorking)) { context in
            let working = assistant.isWorking
            let label = assistant.state == "cancelling" ? "Stopping" : working ? "Working" : assistant.state == "done" ? "Done" : assistant.state == "cancelled" ? "Stopped" : "Failed"
            let seconds = Int(max(0, (assistant.finishedAt ?? context.date).timeIntervalSince(assistant.startedAt ?? context.date)))
            let elapsed = seconds < 60 ? "\(seconds)s" : "\(seconds / 60)m \(seconds % 60)s"
            let quiet = working && context.date.timeIntervalSince(assistant.updatedAt ?? context.date) >= 20
            let stopped = assistant.state == "cancelled"
            // The account that answered is quiet detail beside the time, not the reply's signature.
            let account = NativeAssistant.providerName(assistant.route.string("provider", assistant.provider))
            let meta = dynamicTypeSize.isAccessibilitySize || account.isEmpty ? elapsed : "\(elapsed), \(account)"
            // A stopped request that never moved the version says so, instead of asking for a review of edits it did not make.
            let stoppedNote = assistant.lastRunEdited == false ? "Nothing was changed." : "Review or undo any committed edits."
            let stage = working ? (quiet ? "No update for 20 seconds" : assistant.progress.isEmpty ? "Thinking about your request" : assistant.progress) : assistant.state == "done" ? (assistant.outcome.isEmpty ? "Results not verified" : assistant.outcome) : stopped ? stoppedNote : ""
            let detail = working ? quiet ? "No update for 20 seconds. Last confirmed stage: \(assistant.progress.isEmpty ? "Working" : assistant.progress)." : assistant.progress.isEmpty ? "Thinking about your request" : assistant.progress : assistant.state == "done" ? assistant.outcome.isEmpty ? "Edit results have not been verified." : assistant.outcome : assistant.state == "cancelled" ? "Stopped. \(stoppedNote)" : assistant.progress.isEmpty ? "Request failed. Review the error before retrying." : assistant.progress
            DisclosureGroup(isExpanded: $activityExpanded) {
                VStack(alignment: .leading, spacing: 6) {
                    Text(detail).foregroundStyle(NativeEditorStyle.muted).textSelection(.enabled)
                        .fixedSize(horizontal: false, vertical: true)
                    if !assistant.route.isEmpty { routeSummary }
                }.padding(.top, 4)
            } label: {
                // At accessibility text sizes the stage, the outcome and the stalled and stopped
                // sentences get their own line, so the state word is never broken and the sentence
                // is never cut.
                let below = dynamicTypeSize.isAccessibilitySize && !stage.isEmpty
                let live = working && !quiet && !reduceMotion
                let under = Text(stage).foregroundStyle(NativeEditorStyle.muted).multilineTextAlignment(.leading).fixedSize(horizontal: false, vertical: true)
                    .modifier(NativeAssistantShimmer(active: live))
                Group {
                    if below {
                        VStack(alignment: .leading, spacing: 2) { runLineRow(label, stage: "", meta: meta); under }
                    } else if working && !quiet && !stage.isEmpty {
                        // What Arya is doing right now is never cut short: it takes its own line
                        // when the row has no room for it.
                        ViewThatFits(in: .horizontal) {
                            runLineRow(label, stage: stage, whole: true, meta: meta, live: live)
                            VStack(alignment: .leading, spacing: 2) { runLineRow(label, stage: "", meta: meta); under }
                        }
                    } else {
                        runLineRow(label, stage: stage, lines: quiet || stopped ? 2 : 1, meta: meta)
                    }
                }.frame(minHeight: Self.touch ? 44 : 22)
                // A stage that moves to its own line makes the row taller: keep the latest in view.
                // Only during a run, so resizing the panel later never pulls a reader to the end.
                .onGeometryChange(for: Double.self) { Double($0.size.height).rounded() } action: { _ in if assistant.isWorking { runLineGrowth += 1 } }
                // Fires when the line appears and again when its text gets longer or changes.
                .onChange(of: below ? stage : "") { _, text in if !text.isEmpty { runLineGrowth += 1 } }
                .accessibilityElement(children: .combine)
                // Spoken as shown: the account follows the time, also where large text hides it.
                .accessibilityLabel("\(label), \(quiet ? detail : stage), \(elapsed)\(account.isEmpty ? "" : ", \(account)")")
            }
            .font(.system(size: activityFontSize))
            .frame(minWidth: 0, maxWidth: .infinity, alignment: .leading)
            .accessibilityElement(children: .contain).accessibilityLabel("Current request status")
        }
    }

    /// The run line's row: the spinner or the state's icon, the state word, the stage when it
    /// goes on the row, and the time. `whole` keeps the stage on one uncut line.
    private func runLineRow(_ label: String, stage: String, lines: Int = 1, whole: Bool = false, meta: String, live: Bool = false) -> some View {
        HStack(spacing: 6) {
            // The spinner grows with the text, so at those sizes it takes the room it draws in.
            if assistant.isWorking && dynamicTypeSize.isAccessibilitySize { ProgressView().controlSize(.small).fixedSize() }
            else if assistant.isWorking { ProgressView().controlSize(.small).frame(width: 14, height: 14) }
            else { Image(systemName: assistant.state == "done" ? "checkmark.circle" : assistant.state == "cancelled" ? "stop.circle" : "exclamationmark.circle")
                .foregroundStyle(assistant.state == "error" ? NativeEditorStyle.error : NativeEditorStyle.muted) }
            Text(label).fontWeight(.semibold).lineLimit(1).fixedSize()
            if !stage.isEmpty {
                Text(stage).foregroundStyle(NativeEditorStyle.muted).lineLimit(lines).truncationMode(.tail).multilineTextAlignment(.leading)
                    .fixedSize(horizontal: whole, vertical: false)
                    .modifier(NativeAssistantShimmer(active: live))
            }
            Spacer(minLength: 4)
            Text(meta).monospacedDigit().foregroundStyle(NativeEditorStyle.muted).lineLimit(1).fixedSize()
        }
    }

    /// The pending preview, a preview being applied, and the result of the latest change.
    @ViewBuilder private var changeCards: some View {
        if let proposal = assistant.proposal {
            NativeAssistantPreviewCard(proposal: proposal, stale: assistant.proposalStale || proposal.baseVersion != model.version, running: assistant.isWorking,
                                       newRequest: assistant.isWorking && proposal.runID != assistant.currentRunID,
                                       apply: { assistant.startApplyProposal() }, discard: { assistant.discardProposal() }).id("preview")
                .modifier(latestSpan("preview"))
                .transition(NativeMotion.rise(reduceMotion: reduceMotion))
        }
        if let applying = assistant.applyingProposal {
            NativeAssistantApplyingCard(applying: applying, stop: { assistant.cancelApplyProposal() }, dismiss: { assistant.dismissApplyFailure() })
                .transition(.opacity)
        }
        // A run the card has undone and the project then moved past needs no note: its Redo is gone, as in the editor.
        if let change = assistant.lastChange, change.undoneVersion == nil, !assistant.isWorking, assistant.applyingProposal.map({ $0.finished }) ?? true,
           assistant.cardChange(version: model.version) == nil {
            Text("Can't undo this run: the project changed after it. Use Undo in the editor.")
                .font(.caption).foregroundStyle(NativeEditorStyle.muted).fixedSize(horizontal: false, vertical: true)
        }
        if assistant.cardChange(version: model.version) != nil || !model.changeReceipts.isEmpty {
            resultCard.id("receipts").transition(NativeMotion.rise(reduceMotion: reduceMotion))
        }
    }

    private var resultCard: some View {
        // The run the card holds: Undo reverses it and, once undone, Redo brings it back.
        let undoable = assistant.cardChange(version: model.version)
        // Undone on the card and not yet redone. The card keeps the run and says where it stands.
        let undone = undoable?.undoneVersion != nil
        // The card describes what its Undo reverses. "Undo this change" restores the project from
        // before the whole run, so the headline, the count and the rows come from the run's two
        // snapshots, however many commits it made. Without that Undo the card is about the latest
        // edit, which is what "Undo latest edit" reverses.
        let latest = undoable.map { runReceipts.receipt(for: $0) } ?? model.changeReceipts.last
        let changed = (latest?.clips ?? []).filter { $0.status != "deleted" && model.receiptSelection($0) != nil }
        let kind = undoable.map { $0.kind == "preview" ? "Applied the preview" : $0.kind == "history" ? ReelBackend.historyChangeTitle(moves: $0.moves) : "Made \($0.edits) edit\($0.edits == 1 ? "" : "s")" }
            ?? "Recent assistant edits"
        // Each changed parameter with how its value moved, grouped by the layer or settings it belongs to.
        let groups = latest?.groups ?? []
        let total = groups.reduce(0) { $0 + $1.rows.count }
        // The count is the headline only when the receipt lists everything that changed.
        let counted = total > 0 && latest?.truncated == false ? "\(total) change\(total == 1 ? "" : "s")" : nil
        // One group names itself under the headline: "Color · Coastal arrival".
        let scope = groups.count == 1 ? groups[0].title : nil
        // The sentence says what changed. How it happened is the quiet line under it. A run that
        // only moved through history is named by that move.
        let sentence = undoable?.kind == "history" ? kind : counted ?? latest.flatMap { $0.summary.isEmpty ? nil : $0.summary } ?? kind
        // How many commits a request took adds nothing beside the count and the place it changed.
        let quiet = sentence == kind || scope != nil && undoable?.kind == "request" ? nil : kind
        return VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Image(systemName: undone ? "arrow.uturn.backward.circle" : "checkmark.circle.fill")
                    .foregroundStyle(undone ? NativeEditorStyle.muted : NativeEditorStyle.success).accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(sentence).font(.callout.weight(.semibold)).foregroundStyle(undone ? NativeEditorStyle.muted : NativeEditorStyle.text)
                        .fixedSize(horizontal: false, vertical: true)
                    if let scope {
                        Text(scope).font(.caption).foregroundStyle(NativeEditorStyle.muted).fixedSize(horizontal: false, vertical: true)
                    }
                    if undone {
                        Text("Undone. Redo brings it back.").font(.caption).foregroundStyle(NativeEditorStyle.muted)
                    } else if let quiet {
                        Text(quiet).font(.caption).foregroundStyle(NativeEditorStyle.muted)
                    }
                }
            }.accessibilityElement(children: .combine)
            if total > 0 {
                // The parameters are on the card itself, not behind a disclosure: a receipt is read at a glance.
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(Array(Self.resultRows(groups, limit: 8).enumerated()), id: \.offset) { _, line in
                        if let row = line.row { NativeAssistantParameterRow(row: row) }
                        else { Text(line.title).font(.caption.weight(.medium)).foregroundStyle(NativeEditorStyle.text).fixedSize(horizontal: false, vertical: true).padding(.top, 2) }
                    }
                    if total > 8 {
                        Text("\(total - 8) more change\(total - 8 == 1 ? " is" : "s are") in Details.").font(.caption).foregroundStyle(NativeEditorStyle.muted)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading).opacity(undone ? 0.6 : 1)
                .accessibilityElement(children: .contain).accessibilityLabel(undone ? "Changes that were undone" : "Changes")
                .accessibilityIdentifier("editor.assistant.resultChanges")
            }
            // Side by side where both fit. A narrow pane stacks them, so no title is cut short.
            ViewThatFits(in: .horizontal) {
                HStack(spacing: 8) { resultActions(run: undoable, changed: undone ? [] : changed) }
                VStack(alignment: .leading, spacing: 8) { resultActions(run: undoable, changed: undone ? [] : changed) }
            }
            .buttonStyle(NativeSecondaryButtonStyle())
            if !model.changeReceipts.isEmpty {
                DisclosureGroup("Details") {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("Receipts record what changed in the project. Check playback and the timeline for the result you asked for.")
                            .font(.system(size: 11)).foregroundStyle(NativeEditorStyle.muted).fixedSize(horizontal: false, vertical: true)
                        ForEach(model.changeReceipts.reversed()) { receipt in receiptRow(receipt) }
                    }.padding(.top, 6)
                }.font(.caption).frame(minHeight: Self.touch ? 44 : nil)
            }
        }
        .padding(10).frame(maxWidth: .infinity, alignment: .leading)
        .background(NativeEditorStyle.background, in: RoundedRectangle(cornerRadius: NativeRadius.panel))
        .overlay { RoundedRectangle(cornerRadius: NativeRadius.panel).stroke(NativeEditorStyle.line) }
        .accessibilityElement(children: .contain).accessibilityLabel("Assistant changes")
    }

    /// The card's lines: up to `limit` parameter rows, each group's title before its rows when
    /// there is more than one group. A single group is named under the headline instead.
    private static func resultRows(_ groups: [NativeChangeReceipt.Group], limit: Int) -> [(title: String, row: NativeChangeReceipt.Row?)] {
        var lines: [(title: String, row: NativeChangeReceipt.Row?)] = [], shown = 0
        for group in groups where shown < limit {
            if groups.count > 1 { lines.append((title: group.title, row: nil)) }
            for row in group.rows.prefix(limit - shown) { lines.append((title: group.title, row: row)); shown += 1 }
        }
        return lines
    }

    /// Undo for the run the card holds, Redo once that Undo has run, and the layers to select.
    /// Both buttons are off for the moment their own move is being saved.
    @ViewBuilder private func resultActions(run: NativeAssistantChange?, changed: [NativeChangeReceipt.Clip]) -> some View {
        if let run, run.undoneVersion != nil {
            Button { Task { await assistant.redoLastChange() } } label: { Label("Redo", systemImage: "arrow.uturn.forward") }
                .help("Bring this assistant change back. Undo on this card reverses it again.")
                .disabled(!assistant.canRedoLastChange(version: model.version) || assistant.movingLastChange)
                .accessibilityLabel("Redo this change")
                .accessibilityIdentifier("editor.assistant.redoChange")
        } else if run != nil {
            Button { Task { await assistant.undoLastChange() } } label: { Label("Undo", systemImage: "arrow.uturn.backward") }
                .help("Restore the project from before this assistant change. Redo on this card brings it back.")
                .disabled(!assistant.canUndoLastChange(version: model.version) || assistant.movingLastChange)
                .accessibilityLabel("Undo this change")
                .accessibilityIdentifier("editor.assistant.undoChange")
        } else if !model.changeReceipts.isEmpty {
            Button { model.undo() } label: { Label("Undo latest edit", systemImage: "arrow.uturn.backward") }
                .help("Undo the latest edit in the project, as Undo in the editor does.")
        }
        if changed.count == 1, let clip = changed.first {
            Button { model.selectReceiptClip(clip) } label: { Text("Select \(clip.name)") }
                .accessibilityLabel("Select \(clip.name) in \(clip.compositionName)")
        } else if changed.count > 1 {
            Menu {
                ForEach(changed) { clip in Button("\(clip.name) · \(clip.compositionName)") { model.selectReceiptClip(clip) } }
            } label: { Label("Select changed layers", systemImage: "chevron.down").labelStyle(NativeAssistantTrailingIconStyle()) }
                // A button menu takes the card's secondary style, so it matches Undo beside it.
                .menuStyle(.button).menuIndicator(.hidden).fixedSize()
        }
    }

    // MARK: Composer

    /// The iPhone and iPad get 44-point targets. The Mac Catalyst app is a pointer app and
    /// keeps the Mac's compact rows, as the shared control styles do.
    private static var touch: Bool { NativeEditorStyle.touchControls }

    /// One bordered field holds the chips, the draft and the controls, as in the browser editor.
    /// The border is a background shape, so the three regions still add up to the composer.
    private func composer(width: Double, regions: NativeAssistantLayout.Regions, stacked: Bool) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            // A chip row taller than its region scrolls, so no chip is cut off out of reach.
            ScrollView(.vertical) { contextRow.padding(.top, 14).padding(.bottom, 4) }.frame(height: regions.context)
            draftEditor(height: max(0, regions.editor - 8))
                .padding(.horizontal, 12)
            ScrollView(.vertical) {
                composerActions(width: width, stacked: stacked)
                    .frame(minWidth: 0, maxWidth: .infinity)
                    .padding(.top, 6).padding(.bottom, 14).padding(.horizontal, 16)
            }.frame(height: regions.actions)
        }
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .background {
            RoundedRectangle(cornerRadius: 10).fill(NativeEditorStyle.background)
                .overlay { RoundedRectangle(cornerRadius: 10).stroke(draftFocused ? NativeEditorStyle.accent.opacity(0.5) : NativeEditorStyle.line) }
                .padding(8)
        }
        // Until Arya is set up the composer is plainly not ready. A draft typed here is still kept.
        .opacity(assistant.configured ? 1 : 0.55)
        .background(NativeEditorStyle.panelRaised)
        #if os(iOS)
        .accessibilityIdentifier("editor.assistant.compactComposer")
        #endif
    }

    /// What Send attaches, as chips: the selection or timeline, the playhead, the input kind and
    /// any look reference. Send captures the selection again when pressed.
    private var contextRow: some View {
        // The row fits the composer whenever it can: the Playhead chip drops its word and long
        // names are cut short before any chip leaves the field. Only a row whose shortest form
        // is still too wide scrolls sideways.
        let chips = NativeAssistantContextChips(spacing: 6) {
                    // First, so the reason Send is off is never scrolled out of the row.
                    if model.assistantDraft.count > assistant.inputCharacterLimit {
                        chip { Text("Too long: \(model.assistantDraft.count) of \(assistant.inputCharacterLimit)").monospacedDigit() }
                            .foregroundStyle(NativeEditorStyle.error)
                            .accessibilityLabel(draftLimitExplanation)
                    }
                    Button { inspectCurrentRequestContext() } label: {
                        chip { Label(contextLabel, systemImage: "scope").lineLimit(1) }
                    }.buttonStyle(.plain)
                        .layoutValue(key: NativeAssistantChipNameFloor.self, value: chipNameFloor)
                        .foregroundStyle(model.selectedIDs.isEmpty ? NativeEditorStyle.text : NativeEditorStyle.accent)
                        .disabled(model.project == nil || model.renderPreviewBackendID == nil)
                        .help("Inspect the current selection and request context. Send captures the current selection again.")
                        .accessibilityLabel("Inspect current request context: \(contextDescription)")
                        .accessibilityIdentifier("editor.assistant.composerContext")
                    // Attached items come before the playhead, so a chip just added from a menu is in view.
                    ForEach(model.pinnedAssistantTargets) { pin in
                        Button { model.pinnedAssistantTargets.removeAll { $0.id == pin.id } } label: {
                            chip { HStack(spacing: 4) {
                                Label(pin.target.chipLabel, systemImage: pin.target.icon).lineLimit(1)
                                Image(systemName: "xmark").font(.caption2)
                            } }.overlay(Capsule().strokeBorder(NativeEditorStyle.accent.opacity(0.55)))
                        }.buttonStyle(.plain).accessibilityLabel("Remove attached \(pin.target.chipLabel)")
                            .layoutValue(key: NativeAssistantChipNameFloor.self, value: chipNameFloor)
                    }
                    chip {
                        let short = HStack(spacing: 5) { Image(systemName: "timer").foregroundStyle(NativeEditorStyle.muted); footerTimecode }
                        // Beside the Too long chip the word gives way to an icon, so the count stays whole.
                        if model.assistantDraft.count > assistant.inputCharacterLimit { short }
                        else {
                            ViewThatFits(in: .horizontal) {
                                HStack(spacing: 5) { Text("Playhead").foregroundStyle(NativeEditorStyle.muted).fixedSize(); footerTimecode }
                                short
                            }
                        }
                    }
                        .layoutValue(key: NativeAssistantChipCollapses.self, value: true)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("Playhead \(nativeTimecode(model.time, fps: model.fps))")
                    if model.assistantInputKind != "prompt" {
                        Button { model.assistantInputKind = "prompt" } label: {
                            chip { HStack(spacing: 4) { Text(model.assistantInputKind == "screenplay" ? "Screenplay" : "Script"); Image(systemName: "xmark").font(.caption2) } }
                        }.buttonStyle(.plain)
                            .accessibilityLabel("\(model.assistantInputKind == "screenplay" ? "Screenplay" : "Script") input. Switch back to prompt")
                    }
                    if let reference = model.lookReference {
                        Button { model.lookReference = nil } label: {
                            chip { HStack(spacing: 4) { Label((reference as NSString).lastPathComponent, systemImage: "photo").lineLimit(1).truncationMode(.middle); Image(systemName: "xmark").font(.caption2) } }
                        }.buttonStyle(.plain).accessibilityLabel("Look reference \((reference as NSString).lastPathComponent). Remove")
                            .layoutValue(key: NativeAssistantChipNameFloor.self, value: chipNameFloor)
                    }
        }.padding(.horizontal, 7)
        return HStack(spacing: 0) {
            ViewThatFits(in: .horizontal) {
                chips
                ScrollView(.horizontal, showsIndicators: false) { chips }
            }.padding(.horizontal, 9).frame(maxWidth: .infinity, alignment: .leading)
            if showsKeyboardDone {
                // The frame sits inside the label so the whole 44-point target is the button.
                Button { draftFocused = false } label: {
                    Image(systemName: "keyboard.chevron.compact.down")
                        .foregroundStyle(NativeEditorStyle.muted)
                        .frame(minWidth: 44, minHeight: chipHeight).contentShape(Rectangle())
                }.buttonStyle(.plain)
                    .padding(.trailing, 14)
                    .accessibilityLabel("Dismiss assistant keyboard")
            }
        }
    }

    /// A phone puts the keyboard's dismiss button in the composer. In the keyboard toolbar it covered
    /// Send: the sheet's keyboard inset leaves out part of that bar, so the pane ran under it.
    private var showsKeyboardDone: Bool {
        #if os(iOS) && !targetEnvironment(macCatalyst)
        horizontalSizeClass == .compact && draftFocused
        #else
        false
        #endif
    }

    private func chip<Content: View>(@ViewBuilder _ content: () -> Content) -> some View {
        content().font(.caption.weight(.medium))
            .padding(.horizontal, 9).frame(minHeight: chipHeight)
            .background(NativeEditorStyle.background, in: Capsule())
            .overlay { Capsule().stroke(NativeEditorStyle.line) }
            .contentShape(Capsule())
    }

    private func draftEditor(height: Double) -> some View {
        TextEditor(text: $model.assistantDraft)
        .focused($draftFocused)
        .font(.body).scrollContentBackground(.hidden)
        .frame(height: height)
        .onGeometryChange(for: Double.self) { Double($0.size.width) } action: { draftWidth = $0 }
        .padding(4)
        // A hidden copy measures the placeholder where it wraps, whatever height the draft has now.
        .background(alignment: .topLeading) {
            Text(draftPlaceholder).font(.body).multilineTextAlignment(.leading).padding(9)
                .fixedSize(horizontal: false, vertical: true).hidden().accessibilityHidden(true)
                .onGeometryChange(for: Double.self) { $0.size.height } action: { placeholderHeight = $0 }
        }
        .overlay(alignment: .topLeading) {
            if model.assistantDraft.isEmpty {
                Text(draftPlaceholder)
                .font(.body).foregroundStyle(NativeEditorStyle.muted).multilineTextAlignment(.leading)
                .padding(9).allowsHitTesting(false)
            }
        }
        // The placeholder wraps. It stays inside the field when a short pane leaves it less room.
        .clipped()
        // A draft longer than the field fades at the bottom, so a cut line reads as "more below".
        .modifier(NativeBottomFade(height: 14, color: NativeEditorStyle.background,
                                   visible: NativeAssistantLayout.preferredEditorHeight(text: model.assistantDraft, width: max(120, draftWidth), lineHeight: editorLineHeight, minimumLines: 1) > height + 12))
        .accessibilityLabel("Assistant prompt or script")
        .accessibilityIdentifier("editor.assistant.draft")
        .onKeyPress(.return, phases: .down) { press in
            // Return sends a prompt. Scripts and screenplays are multi-line, so Return adds a line
            // there and Command-Return sends.
            let modifiers = press.modifiers.subtracting(.capsLock)
            let send = modifiers == .command || (modifiers.isEmpty && model.assistantInputKind == "prompt")
            guard send else { return .ignored }
            if !assistant.configured && !model.assistantDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                settings = true; return .handled
            }
            guard canSendDraft else { return .ignored }
            sendDraft()
            return .handled
        }
    }

    private var draftPlaceholder: String {
        if !assistant.configured { return "Set up Arya to send requests" }
        if model.assistantInputKind != "prompt" { return "Paste a script to build editable scenes" }
        return model.selectedIDs.isEmpty ? "Ask for an edit, or ask about the project" : "Ask about or change this selection"
    }

    /// Input, preview, model and the one primary control. Stacked, Send or Stop comes first.
    /// At accessibility text sizes Preview shows only its icon so Send never wraps. When the row
    /// is still wider than the field, Send or Stop shows only its icon, so the row stays inside
    /// the border.
    @ViewBuilder private func composerActions(width: Double, stacked: Bool) -> some View {
        if stacked {
            VStack(spacing: 8) {
                ViewThatFits(in: .horizontal) {
                    stackedActionRow(width: width) { primaryAction }
                    stackedActionRow(width: width) { primaryAction.labelStyle(NativeAssistantIconActionStyle()) }
                }
                // The largest text sizes, and a phone at any accessibility size, show only the provider even on a row of its own.
                modelControls(short: dynamicTypeSize >= .accessibility3 || compactTouch)
            }.frame(maxWidth: .infinity)
        } else {
            // In one row the model shares the width, so a narrow pane or a phone shows only the
            // provider in its label, and a narrow touch row shows Send or Stop as its icon.
            HStack(spacing: 6) {
                inputMenu
                // The round 2 widths keep the model name readable on a phone; Send turns to an icon under 440 pt everywhere.
                previewToggle(iconOnly: width < 360)
                modelControls(short: width < 420 || compactTouch)
                if width < 440 { primaryAction.labelStyle(NativeAssistantIconActionStyle()) } else { primaryAction }
            }
            // The row is as tall while a request runs as when idle, so Stop keeps Send's target.
            .frame(minHeight: actionHeight)
        }
    }

    /// A touch screen at compact width, such as a phone in portrait. The Mac has no size class.
    private var compactTouch: Bool {
        #if os(iOS)
        horizontalSizeClass == .compact
        #else
        false
        #endif
    }

    private func stackedActionRow<Primary: View>(width: Double, @ViewBuilder primary: () -> Primary) -> some View {
        HStack(spacing: 6) {
            inputMenu
            previewToggle(iconOnly: width < 260 || (dynamicTypeSize.isAccessibilitySize && width < 600))
            Spacer(minLength: 0)
            primary()
        }.frame(minHeight: actionHeight)
    }

    @ViewBuilder private var primaryAction: some View {
        if assistant.isWorking { cancelButton } else { sendButton }
    }

    private var sendButton: some View {
        // The 44-point minimum is inside the label, so the gold capsule itself is the touch target.
        // One style on every platform: amber when the draft can go, a quiet raised control when it cannot.
        Button { sendDraft() } label: { Label("Send", systemImage: "arrow.up").lineLimit(1).fixedSize() }
        .buttonStyle(NativePrimaryButtonStyle(height: Self.touch ? 44 : 28))
        .disabled(!assistant.configured || assistant.isWorking || model.assistantDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || model.assistantDraft.count > assistant.inputCharacterLimit)
        .help(assistant.configured ? "Send (Return). Scripts send with Command-Return." : "Set up Arya to send. Your draft is kept.")
        // Named here, because the icon-only row drops the title from the label.
        .accessibilityLabel("Send")
        .accessibilityHint(draftLimitExplanation)
            .frame(minHeight: actionHeight)
    }

    @ViewBuilder private var cancelButton: some View {
        if assistant.isWorking {
            Button { assistant.cancel() } label: { Label(assistant.state == "cancelling" ? "Stopping…" : "Stop", systemImage: "stop.fill").lineLimit(1).fixedSize() }
                .buttonStyle(NativePrimaryButtonStyle(height: Self.touch ? 44 : 28))
                .disabled(assistant.state == "cancelling")
                .accessibilityLabel(assistant.state == "cancelling" ? "Stopping request" : "Stop request")
                .help("Stop this request. Edits it already made stay and can be undone.")
                .frame(minHeight: actionHeight)
        }
    }

    private func previewToggle(iconOnly: Bool) -> some View {
        Toggle(isOn: $assistant.previewChanges) {
            if iconOnly { Image(systemName: "eye") } else { Label("Preview", systemImage: "eye") }
        }
        .toggleStyle(NativeAssistantChipToggleStyle(height: Self.touch ? 44 : 28)).fixedSize()
        .disabled(assistant.isWorking)
        .help("Preview changes: see what a request will change, then apply it yourself.")
        .accessibilityLabel("Preview changes")
        .accessibilityIdentifier("editor.assistant.previewChanges")
    }

    /// Input kind, script import, suggestions and context inspection, from the composer.
    private var inputMenu: some View {
        Menu {
            inputPicker.pickerStyle(.inline)
            Button("Import text…", systemImage: "doc.badge.plus") { requestScriptImport() }
                .disabled(scriptImportContext != nil || model.renderPreviewBackendID == nil || model.folder == nil)
            if !assistant.suggestions.isEmpty && model.assistantDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && !assistant.chat.isEmpty {
                Section("Suggestions") {
                    ForEach(assistant.suggestions) { item in Button(item.label) { useSuggestion(item) }.disabled(assistant.isWorking) }
                }
            }
            Section {
                Button("Inspect current context", systemImage: "scope") { inspectCurrentRequestContext() }
                    .disabled(model.project == nil || model.renderPreviewBackendID == nil)
                if model.lookReference != nil {
                    Button("Remove look reference", systemImage: "photo") { model.lookReference = nil }
                }
                if assistant.usesDirectAPISession && !assistant.chat.isEmpty {
                    Button("New chat", systemImage: "square.and.pencil") { assistant.startNewDirectChat() }
                        .disabled(assistant.isWorking)
                }
            }
        } label: {
            Image(systemName: "plus").font(.system(size: 13, weight: .medium)).foregroundStyle(NativeEditorStyle.text)
                .frame(width: Self.touch ? 44 : 28, height: Self.touch ? 44 : 28)
                .background(NativeEditorStyle.panelRaised, in: RoundedRectangle(cornerRadius: NativeRadius.control))
                .overlay { RoundedRectangle(cornerRadius: NativeRadius.control).stroke(NativeEditorStyle.controlLine) }
                .contentShape(Rectangle())
        }
        #if os(macOS)
        // A plain button menu, so the whole 28-point square is the target, not a 13-point glyph.
        .menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden).fixedSize()
        #endif
        .help("Choose prompt, script or screenplay, import text, or use a suggestion")
        .accessibilityLabel("Request input and script attachment")
        .accessibilityValue(model.assistantInputKind + (model.lookReference == nil ? "" : ", look reference attached"))
        .accessibilityIdentifier("editor.assistant.inputAttachments")
    }

    private func sendDraft() {
        do {
            guard model.pinnedAssistantTargets.allSatisfy({ $0.version == model.version && $0.generation == model.processingContextID }) else {
                throw ReelBackend.APIError("An attached item changed. Remove it or add it again from its menu.")
            }
            let selection = NativeSelectionAIContext.make(project: model.project?.fields ?? [:], clipID: model.selectedID, clipIDs: model.selectedIDs, composition: model.composition, time: model.time, version: model.version, folder: model.folder?.standardizedFileURL.path)
            guard model.selectedIDs.isEmpty || selection != nil else { throw ReelBackend.APIError("The selection is too large or changed. Select fewer layers before sending.") }
            var refs = selection?.refs ?? ["clip": "", "clips": [], "time": model.time, "composition": model.composition ?? "main", "editableNativeObjects": true, "sourceProjectVersion": model.version]
            if !model.pinnedAssistantTargets.isEmpty { refs["pinnedTargets"] = model.pinnedAssistantTargets.map(\.reference) }
            refs["inputKind"] = model.assistantInputKind
            // The playhead as the composer's chip shows it, so the request and its saved copy say the same.
            refs["timecode"] = nativeTimecode(model.time, fps: model.fps)
            if let reference = model.lookReference { refs["reference"] = reference }
            try assistant.send(model.assistantDraft, refs: refs); model.assistantDraft = ""
            model.pinnedAssistantTargets.removeAll()
            #if os(iOS)
            // The reply and the viewer are what matter now, so the keyboard steps aside.
            if horizontalSizeClass == .compact { draftFocused = false }
            #endif
        } catch { model.status = error.localizedDescription; assistant.recordSendFailure(error); if assistant.sharingReview != nil { reviewingSharing = true } }
    }

    private var suggestionKey: String { "\(model.selectedIDs.sorted().joined(separator: ","))|\(model.composition ?? "")|\(model.version)" }
    private var proposalKey: String { "\(assistant.proposal?.id.uuidString ?? "")|\(model.version)" }

    private func invalidateScriptImport() {
        scriptImportContext = nil
        scriptImportRequestID = nil
    }

    private func scriptImportOwnsPresentation(_ context: NativeScriptImportContext) -> Bool {
        scriptImportContext?.id == context.id && scriptImportRequestID == context.id
    }

    private func readScriptImport(_ context: NativeScriptImportContext, _ result: Result<[URL], Error>) {
        guard scriptImportOwnsPresentation(context) else { return }
        scriptImportContext = nil
        guard scriptImportIsCurrent(context) else { finishScriptImport(context); return }
        model.perform {
            defer { finishScriptImport(context) }
            guard scriptImportIsCurrent(context) else { return }
            try Task.checkCancellation()
            guard let text = try NativeScriptImport.read(result, isCurrent: { scriptImportIsCurrent(context) }) else { return }
            guard scriptImportIsCurrent(context) else { return }
            try Task.checkCancellation()
            model.assistantDraft = text; model.assistantInputKind = model.assistantInputKind == "screenplay" ? "screenplay" : "script"
        }
    }

    private func cancelScriptImport(_ context: NativeScriptImportContext) {
        guard scriptImportOwnsPresentation(context) else { return }
        scriptImportContext = nil
        finishScriptImport(context)
    }

    private func scriptImportIsCurrent(_ context: NativeScriptImportContext) -> Bool {
        context.matches(requestID: scriptImportRequestID, contextID: model.processingContextID, backendID: model.renderPreviewBackendID, folder: model.folder, draft: model.assistantDraft, inputKind: model.assistantInputKind)
    }

    private func finishScriptImport(_ context: NativeScriptImportContext) {
        if scriptImportRequestID == context.id { scriptImportRequestID = nil }
    }

    private func requestScriptImport() {
        guard scriptImportContext == nil,
              let context = NativeScriptImportContext(contextID: model.processingContextID, backendID: model.renderPreviewBackendID, folder: model.folder, draft: model.assistantDraft, inputKind: model.assistantInputKind) else { return }
        scriptImportContext = context
        scriptImportRequestID = context.id
    }

    private func inspectCurrentRequestContext() {
        let selection = NativeSelectionAIContext.make(project: model.project?.fields ?? [:], clipID: model.selectedID, clipIDs: model.selectedIDs, composition: model.composition, time: model.time, version: model.version, folder: model.folder?.standardizedFileURL.path)
        guard model.selectedIDs.isEmpty || selection != nil else {
            model.status = "The selection is too large or changed. Select fewer layers before inspecting its context."
            return
        }
        var refs = selection?.refs ?? ["clip": "", "clips": [], "time": model.time, "composition": model.composition ?? "main", "editableNativeObjects": true, "sourceProjectVersion": model.version]
        if !model.pinnedAssistantTargets.isEmpty { refs["pinnedTargets"] = model.pinnedAssistantTargets.map(\.reference) }
        refs["inputKind"] = model.assistantInputKind
        if let reference = model.lookReference { refs["reference"] = reference }
        inspectedReferences = NativeAssistantReferenceInspection(text: JSON(any: refs).text, title: "Current request context",
            note: "This preview captures the selection and time when opened. Send uses the current selection and time, plus project context allowed by AI sharing.")
    }

    private var canChooseClaudeDefault: Bool {
        guard assistant.accountStatusVerified, !assistant.checking, !assistant.isWorking,
              let account = assistant.providers.first(where: { $0.string("id") == "claude-code" }),
              account["installed"] as? Bool == true, account["authenticated"] as? Bool == true,
              account["adapterSupported"] as? Bool == true, account["available"] as? Bool == true else { return false }
        return !assistant.modelOptions.contains { $0.string("provider") == "claude-code" && $0.flag("isDefault") }
    }

    private var chatGPTMenuModels: [ChatGPTModel] {
        guard NativeChatGPT.supported, chatGPT.status.signedIn, chatGPT.status.planUsage,
              !assistant.modelOptions.contains(where: { $0.string("provider") == "chatgpt" }) else { return [] }
        return chatGPT.models
    }

    private func chooseChatGPTModel(_ slug: String) {
        do {
            if assistant.provider != "chatgpt" { try assistant.selectProvider("chatgpt") }
            try assistant.update(apiKey: nil, model: slug)
            // A chosen model only takes effect in Manual routing.
            if assistant.routingMode != "manual" { try assistant.setRouting(mode: "manual", effort: "") }
        } catch { model.status = error.localizedDescription }
    }

    /// Short shows only Auto or the provider's short name, so the label fits beside Send without
    /// being cut in the middle. The menu marks the model, and VoiceOver reads the full route.
    private func modelControls(short: Bool) -> some View {
            let label = short ? NativeAssistantRoutingPolicy.compactRoutingLabel(mode: assistant.routingMode, provider: assistant.provider) : assistant.routingLabel
            return Menu {
                if assistant.routingSupported && !assistant.autoModels.isEmpty {
                    ForEach(NativeAssistantRoutingPolicy.priorities, id: \.self) { priority in
                        Button {
                            do { try assistant.setRouting(mode: "auto", effort: "", priority: priority) }
                            catch { model.status = error.localizedDescription }
                        } label: {
                            let title = "Auto · \(NativeAssistantRoutingPolicy.priorityLabel(priority))"
                            if assistant.routingMode == "auto" && assistant.routingPriority == priority { Label(title, systemImage: "checkmark") }
                            else { Text(title) }
                        }
                    }
                }
                if canChooseClaudeDefault {
                    Button {
                        guard canChooseClaudeDefault else { return }
                        do {
                            try assistant.selectProvider("claude-code")
                            try assistant.update(apiKey: nil, model: "")
                            try assistant.setRouting(mode: "manual", effort: "")
                        } catch { model.status = error.localizedDescription }
                    } label: {
                        if assistant.routingMode == "manual" && assistant.provider == "claude-code" && assistant.model.isEmpty {
                            Label("Claude Code default", systemImage: "checkmark")
                        } else { Text("Claude Code default") }
                    }
                }
                ForEach(Array(Set(assistant.modelOptions.map { $0.string("provider") })).sorted(), id: \.self) { provider in
                    let options = assistant.modelOptions.filter { $0.string("provider") == provider }
                    if !options.isEmpty {
                        Section(NativeAssistant.providerName(provider)) {
                            ForEach(Array(options.enumerated()), id: \.offset) { _, item in
                                Button {
                                    do { try assistant.chooseModel(item) }
                                    catch { model.status = error.localizedDescription }
                                } label: {
                                    if assistant.routingMode == "manual" && assistant.provider == item.string("provider") && assistant.model == item.string("id") {
                                        Label(item.string("name", item.string("id")), systemImage: "checkmark")
                                    } else { Text(item.string("name", item.string("id"))) }
                                }
                            }
                        }
                    }
                }
                // A signed-in ChatGPT plan lists its models here too, like the picker in Assistant settings.
                if !chatGPTMenuModels.isEmpty {
                    Section(NativeAssistant.providerName("chatgpt")) {
                        ForEach(chatGPTMenuModels, id: \.slug) { item in
                            Button { chooseChatGPTModel(item.slug) } label: {
                                if assistant.provider == "chatgpt" && assistant.model == item.slug { Label(item.displayName, systemImage: "checkmark") }
                                else { Text(item.displayName) }
                            }
                        }
                    }
                }
                if assistant.routingMode == "auto" {
                    Button("Use \(assistant.providerName) manually") {
                        do { try assistant.setRouting(mode: "manual", effort: "") }
                        catch { model.status = error.localizedDescription }
                    }
                }
                Divider()
                Button("Accounts and Auto model pool…") { showSettings() }
                Button(assistant.checking || chatGPT.loadingModels ? "Checking accounts…" : "Retry account and model check") {
                    Task { await refreshAccountsIfIdle(userInitiated: true) }
                }.disabled(assistant.provider == "chatgpt" && assistant.routingMode == "manual"
                           ? (chatGPT.loadingModels || (!chatGPT.status.planUsage && ![.unavailable, .unreadable, .unchecked].contains(chatGPT.status.storage)))
                           : (assistant.checking || assistant.endpoint.isEmpty))
            } label: {
                HStack(spacing: 6) {
                    // A narrow touch row gives the width to the name, which already says Auto or the provider.
                    if !(short && Self.touch) { Image(systemName: assistant.routingMode == "auto" ? "arrow.triangle.branch" : "cpu") }
                    Text(label).lineLimit(1).truncationMode(.middle)
                    Spacer(minLength: 0)
                    Image(systemName: "chevron.up.chevron.down").font(.caption)
                }.font(.caption.weight(.medium)).padding(.horizontal, 6)
                    .frame(minWidth: 0, maxWidth: .infinity, minHeight: actionHeight, alignment: .leading)
            }
            #if os(macOS)
            .menuStyle(.borderlessButton)
            #endif
            .disabled(assistant.isWorking)
                .accessibilityLabel("Assistant model, \(assistant.routingLabel)")
    }

    private var routeSummary: some View {
        let route = assistant.route
        let title = route.string("modelName", route.string("model", "Provider default"))
        let provider = NativeAssistant.providerName(route.string("provider", assistant.provider))
        let effort = route.string("effort")
        return DisclosureGroup {
            VStack(alignment: .leading, spacing: 6) {
                Text(route.string("rationale", "The companion selected this route for the request."))
                    .fixedSize(horizontal: false, vertical: true)
                Text("This is the requested model. The CLI has not reported an executed model identifier.")
                    .foregroundStyle(NativeEditorStyle.muted).fixedSize(horizontal: false, vertical: true)
                if !effort.isEmpty { Text("Advertised reasoning effort: \(effort)") }
                let scope = route.string("scope")
                if !scope.isEmpty { Text(scope).foregroundStyle(NativeEditorStyle.muted) }
                let billing = route.dictionary("billing")
                Text(billing.string("note", "Exact price and remaining usage are not reported by this provider."))
                    .foregroundStyle(NativeEditorStyle.muted).fixedSize(horizontal: false, vertical: true)
            }.font(.caption).padding(.vertical, 5)
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                Text(assistant.isWorking ? "Requested model" : "Last request · requested model").foregroundStyle(NativeEditorStyle.muted)
                Text("\(provider) · \(title)").fixedSize(horizontal: false, vertical: true)
            }.font(.caption).frame(minHeight: 44, alignment: .leading)
        }
    }

    private func refreshAccountsIfIdle(userInitiated: Bool = false) async {
        guard !assistant.isWorking, !Task.isCancelled else { return }
        if assistant.provider == "chatgpt" && assistant.routingMode == "manual" {
            if userInitiated, [.unavailable, .unreadable, .unchecked].contains(chatGPT.status.storage) {
                await chatGPT.load(userInitiated: true)
            }
            if chatGPT.status.planUsage {
                await chatGPT.refreshModels()
            }
        }
        guard !assistant.checking, !assistant.endpoint.isEmpty, !Task.isCancelled else { return }
        #if os(macOS)
        if userInitiated { await assistant.checkSavedConnection() }
        else { await assistant.refreshStatus(refresh: true) }
        #else
        await assistant.refreshStatus(refresh: true)
        #endif
    }

    private var footerTimecode: some View {
        Text(nativeTimecode(model.time, fps: model.fps))
            .font(.system(size: 11, design: .monospaced)).foregroundStyle(NativeEditorStyle.muted).monospacedDigit()
            .lineLimit(1).fixedSize()
    }

    private var canSendDraft: Bool {
        assistant.configured && !assistant.isWorking && (assistant.applyingProposal.map { $0.finished } ?? true) && !model.assistantDraft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && model.assistantDraft.count <= assistant.inputCharacterLimit
    }

    private var draftLimitExplanation: String {
        let count = model.assistantDraft.count
        let limit = assistant.inputCharacterLimit
        let overage = max(0, count - limit)
        if overage > 0 {
            return "Too long to send: \(count) of \(limit) characters. Remove \(overage) character\(overage == 1 ? "" : "s") to send."
        }
        return "\(count) of \(limit) characters."
    }

    private var inputPicker: some View {
        Picker("Input", selection: $model.assistantInputKind) {
            Text("Prompt").tag("prompt"); Text("Script").tag("script"); Text("Screenplay").tag("screenplay")
        }.labelsHidden().frame(minWidth: 0, maxWidth: .infinity).accessibilityLabel("Assistant input type")
    }

    /// The chip names what is attached, in the browser editor's words. The window title
    /// already shows the project name.
    private var contextLabel: String {
        if model.selectedIDs.count > 1 { return "\(model.selectedIDs.count) selected clips" }
        if let clip = model.selected { return clip.name }
        if let composition = model.project?.compositions.first(where: { $0.id == model.composition }) { return "Composition: \(composition.name)" }
        return "Main timeline"
    }

    /// VoiceOver also hears that the named clip is the selection.
    private var contextDescription: String {
        if model.selectedIDs.count <= 1, let clip = model.selected { return "Selected clip: \(clip.name)" }
        return contextLabel
    }

    private func showSettings() {
        if let openSettings { openSettings() }
        else { settings = true }
    }

    private func receiptRow(_ receipt: NativeChangeReceipt) -> some View {
        DisclosureGroup {
            VStack(alignment: .leading, spacing: 10) {
                ForEach(Array(receipt.scopes.enumerated()), id: \.offset) { _, scope in
                    VStack(alignment: .leading, spacing: 5) {
                        Text("\(scope.name) · \(scope.status)").font(.system(size: 11, weight: .medium))
                        if let comp = scope.composition { Text(comp).font(.system(size: 10, design: .monospaced)).foregroundStyle(NativeEditorStyle.muted) }
                        receiptChanges(scope.changes)
                    }
                }
                ForEach(receipt.clips) { clip in
                    VStack(alignment: .leading, spacing: 5) {
                        Text(clip.name).font(.system(size: 12, weight: .medium))
                        Text("\(clip.compositionName) · \(clip.clipID) · \(clip.status)")
                            .font(.system(size: 10)).foregroundStyle(NativeEditorStyle.muted).textSelection(.enabled)
                        receiptChanges(clip.changes)
                        if clip.status != "deleted" {
                            Button { model.selectReceiptClip(clip) } label: {
                                Text("Select changed layer").frame(minHeight: Self.touch ? 44 : nil).contentShape(Rectangle())
                            }.controlSize(Self.touch ? .regular : .small)
                                .disabled(model.receiptSelection(clip) == nil)
                                .accessibilityLabel("Select \(clip.name) in \(clip.compositionName)")
                        }
                    }
                    Rectangle().fill(NativeEditorStyle.line).frame(height: 1)
                }
                if receipt.truncated {
                    Text("Some changes or values are shortened. Showing \(receipt.clips.count) of \(receipt.totalClips) changed layers and \(receipt.scopes.count) of \(receipt.totalScopes) changed \(receipt.hasAssetChanges ? "Media and settings" : "settings") groups.")
                        .font(.system(size: 11)).foregroundStyle(NativeEditorStyle.muted)
                }
                Button("Inspect JSON diff") { inspectedReceipt = receipt }.controlSize(.small)
            }.padding(.top, 8)
        } label: {
            Text("Edit \(receipt.version) · \(receipt.summary)")
                .font(.system(size: 11, weight: .medium))
        }
        .padding(10).frame(maxWidth: .infinity, alignment: .leading)
        .background(NativeEditorStyle.background, in: RoundedRectangle(cornerRadius: 6))
    }

    private func receiptChanges(_ changes: [NativeChangeReceipt.Change]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(Array(changes.enumerated()), id: \.offset) { _, change in
                VStack(alignment: .leading, spacing: 2) {
                    ForEach(Array(NativeAssistantChangeText.readable(change).enumerated()), id: \.offset) { _, item in
                        NativeAssistantChangeRow(layer: nil, change: item).textSelection(.enabled)
                    }
                }
            }
        }
    }
}

/// The receipt of the run the result card can undo, built once for each change. The panel
/// redraws far more often than a run ends, and the receipt compares two whole projects.
private final class NativeAssistantRunReceipts {
    private var id: UUID?
    private var receipt: NativeChangeReceipt?

    func receipt(for change: NativeAssistantChange) -> NativeChangeReceipt? {
        if id != change.id {
            id = change.id
            receipt = NativeChangeReceipt.run(before: change.before, after: change.after, version: change.afterVersion, edits: change.edits)
        }
        return receipt
    }
}

private struct NativeAssistantReferenceInspection: Identifiable {
    let id = UUID()
    let text: String
    let title: String
    let note: String?

    init(text: String, title: String = "Attached source context", note: String? = nil) {
        self.text = text; self.title = title; self.note = note
    }
}


// BEGIN ASSISTANT PREVIEW CARDS
/// The iPhone and iPad give card actions 44-point targets. The Mac keeps its compact rows,
/// in the Mac Catalyst app too.
private enum NativeAssistantCardMetrics {
    static let touch = NativeEditorStyle.touchControls
}

/// Send or Stop as its icon alone, wide enough to stay a 44-point target. VoiceOver still
/// reads the title.
private struct NativeAssistantIconActionStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.icon.frame(minWidth: 20)
    }
}

/// One changed value in plain words: "opacity 1 to 0.85" or "opacity set to 0.85", never "Absent → 0.84999999999999998".
enum NativeAssistantChangeText {
    typealias Item = (property: String, before: String, after: String)
    /// What a value that is absent reads as.
    static let missing = "not set"

    /// grade.exposure set to 0.3 instead of /grade: Absent → {"exposure":0.2999…}.
    static func readable(_ change: NativeChangeReceipt.Change) -> [Item] {
        let property = change.property.split(separator: "/").joined(separator: ".")
        if change.before == "Absent", let data = change.after.data(using: .utf8), let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
            return object.keys.sorted().map { key in (property: "\(property).\(key)", before: missing, after: value(object[key] as Any)) }
        }
        // Two numbers that differ never read the same, however close they are.
        if let before = number(change.before), let after = number(change.after), before != after {
            let pair = NativeChangeReceipt.decimals(before, after)
            return [(property: property, before: pair.before, after: pair.after)]
        }
        return [(property: property, before: scalar(change.before), after: scalar(change.after))]
    }

    private static func number(_ text: String) -> Double? {
        Double(text.trimmingCharacters(in: .whitespacesAndNewlines)).flatMap { $0.isFinite ? $0 : nil }
    }

    /// A receipt value as a person reads it: up to three decimals, "not set" for a missing one.
    static func scalar(_ text: String) -> String {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed == "Absent" || trimmed == "null" || trimmed.isEmpty { return missing }
        if let number = Double(trimmed), number.isFinite { return decimal(number) }
        return trimmed
    }

    static func decimal(_ number: Double) -> String { NativeChangeReceipt.decimal(number) }

    private static func value(_ item: Any) -> String {
        if let number = item as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() { return decimal(number.doubleValue) }
        if let text = item as? String { return "\"\(text)\"" }
        if let data = try? JSONSerialization.data(withJSONObject: item, options: [.fragmentsAllowed]), let text = String(data: data, encoding: .utf8) { return text }
        return "\(item)"
    }

    /// "opacity 1 to 0.85". A value with nothing before it reads "opacity set to 0.85", never
    /// "opacity not set to 0.85", which says the opposite. A cleared one reads "opacity cleared, was 1".
    static func sentence(_ change: Item) -> String {
        if change.before.isEmpty && change.after.isEmpty { return change.property }
        if change.before == missing && change.after == missing { return change.property }
        if change.before == missing { return "\(change.property) set to \(change.after)" }
        if change.after == missing { return "\(change.property) cleared, was \(change.before)" }
        return "\(change.property) \(change.before) to \(change.after)"
    }
}

/// A changed value as one row: the layer first, then the property and its values, in the body
/// face with tabular numbers. Monospace is kept for timecode.
struct NativeAssistantChangeRow: View {
    let layer: String?
    let change: NativeAssistantChangeText.Item

    var body: some View {
        let values = NativeAssistantChangeText.sentence(change)
        (Text(layer.map { "\($0): " } ?? "").foregroundStyle(NativeEditorStyle.text).fontWeight(.medium)
            + Text(values).foregroundStyle(NativeEditorStyle.muted))
            .font(.caption).monospacedDigit().fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// One changed parameter on a card: its name, then how its value moved. "Gain, warm +0.06",
/// "Lift +0.03", "Opacity 1 to 0.85".
struct NativeAssistantParameterRow: View {
    let row: NativeChangeReceipt.Row

    var body: some View {
        (Text(row.name).foregroundStyle(NativeEditorStyle.text).fontWeight(.medium)
            + Text(row.detail.isEmpty ? "" : row.described ? ", \(row.detail)" : " \(row.detail)").foregroundStyle(NativeEditorStyle.muted))
            .font(.caption).monospacedDigit().fixedSize(horizontal: false, vertical: true)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}

/// One thing a sent request attached, above its bubble: "Picture · Coastal arrival", "Playhead 00:00:05:16".
struct NativeAssistantSentChip: View {
    let chip: NativeAskAryaSentChip

    var body: some View {
        HStack(spacing: 4) {
            if !chip.icon.isEmpty { Image(systemName: chip.icon).foregroundStyle(NativeEditorStyle.muted) }
            Text(chip.text).lineLimit(1).truncationMode(.middle).monospacedDigit()
        }
        .font(.caption.weight(.medium)).foregroundStyle(NativeEditorStyle.text)
        .padding(.horizontal, 8).padding(.vertical, 3)
        .background(NativeEditorStyle.background, in: Capsule())
        .overlay { Capsule().stroke(NativeEditorStyle.line) }
    }
}

/// A name chip's least width when the context row is short of room. Chips without it keep their width.
struct NativeAssistantChipNameFloor: LayoutValueKey { static let defaultValue: CGFloat? = nil }
/// Marks the chip that swaps its word for an icon before any name is cut short.
struct NativeAssistantChipCollapses: LayoutValueKey { static let defaultValue = false }

/// The composer's context chips on one line, at the widths `NativeAssistantLayout.chipWidths`
/// gives for the width on offer. Asked for its own size it answers with the shortest form of
/// the row, so `ViewThatFits` keeps the row in the field for as long as that form fits.
struct NativeAssistantContextChips: Layout {
    var spacing: CGFloat = 6

    private func chips(_ subviews: Subviews) -> [NativeAssistantLayout.Chip] {
        subviews.map { subview in
            let ideal = Double(subview.sizeThatFits(.unspecified).width)
            if subview[NativeAssistantChipCollapses.self] {
                return .init(ideal: ideal, minimum: Double(subview.sizeThatFits(ProposedViewSize(width: 0, height: nil)).width), collapses: true)
            }
            return .init(ideal: ideal, minimum: subview[NativeAssistantChipNameFloor.self].map { min(ideal, Double($0)) } ?? ideal)
        }
    }

    private func widths(_ subviews: Subviews, available: CGFloat?) -> [Double] {
        let chips = chips(subviews)
        guard let available else { return chips.map { min($0.ideal, $0.minimum) } }
        return NativeAssistantLayout.chipWidths(chips, available: Double(available), spacing: Double(spacing))
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let widths = widths(subviews, available: proposal.width)
        let height = zip(subviews, widths).map { $0.sizeThatFits(ProposedViewSize(width: $1, height: nil)).height }.max() ?? 0
        return CGSize(width: widths.reduce(0, +) + Double(spacing) * Double(max(0, widths.count - 1)), height: height)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX
        for (subview, width) in zip(subviews, widths(subviews, available: bounds.width)) {
            let proposal = ProposedViewSize(width: width, height: nil)
            subview.place(at: CGPoint(x: x, y: bounds.midY), anchor: .leading, proposal: proposal)
            // A name cut at a letter can end before its width does. The next chip follows the chip.
            x += subview.sizeThatFits(proposal).width + spacing
        }
    }
}

/// Chips in rows that end at the trailing edge, as a sent request does. A chip wider than the
/// row gets the row's width and shortens its text.
struct NativeAssistantChipFlow: Layout {
    var spacing: CGFloat = 4

    private func rows(_ subviews: Subviews, width: CGFloat) -> [(items: [(index: Int, size: CGSize)], width: CGFloat, height: CGFloat)] {
        var rows: [(items: [(index: Int, size: CGSize)], width: CGFloat, height: CGFloat)] = []
        for index in subviews.indices {
            let ideal = subviews[index].sizeThatFits(.unspecified)
            let size = CGSize(width: min(ideal.width, width), height: ideal.height)
            if let last = rows.indices.last, rows[last].width + spacing + size.width <= width {
                rows[last].items.append((index, size)); rows[last].width += spacing + size.width; rows[last].height = max(rows[last].height, size.height)
            } else { rows.append(([(index, size)], size.width, size.height)) }
        }
        return rows
    }

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let rows = rows(subviews, width: proposal.width ?? .infinity)
        return CGSize(width: rows.map(\.width).max() ?? 0, height: rows.reduce(0) { $0 + $1.height } + spacing * CGFloat(max(0, rows.count - 1)))
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var y = bounds.minY
        for row in rows(subviews, width: bounds.width) {
            var x = bounds.maxX - row.width
            for item in row.items {
                subviews[item.index].place(at: CGPoint(x: x, y: y + (row.height - item.size.height) / 2), proposal: ProposedViewSize(item.size))
                x += item.size.width + spacing
            }
            y += row.height + spacing
        }
    }
}

/// A small text action in a message row: "Edit request", "1 layer". The label is quiet, the
/// target is a full control height.
struct NativeAssistantQuietButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.caption.weight(.medium)).labelStyle(.titleAndIcon).lineLimit(1)
            .foregroundStyle(NativeEditorStyle.muted.opacity(enabled ? 1 : 0.5))
            .padding(.horizontal, 8)
            .frame(minHeight: NativeAssistantCardMetrics.touch ? 44 : 28)
            .background(configuration.isPressed ? NativeEditorStyle.selectionFill : Color.clear, in: RoundedRectangle(cornerRadius: NativeRadius.control))
            .contentShape(Rectangle())
    }
}

/// A title with its icon after it, for a menu drawn as a button.
struct NativeAssistantTrailingIconStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 6) { configuration.title; configuration.icon.font(.caption2.weight(.semibold)) }
    }
}

/// Preview as a chip: the eye and the word, amber on a small tint when on, with no bezel.
struct NativeAssistantChipToggleStyle: ToggleStyle {
    let height: CGFloat
    @Environment(\.isEnabled) private var enabled

    func makeBody(configuration: Configuration) -> some View {
        Button { configuration.isOn.toggle() } label: {
            configuration.label
                .font(.caption.weight(.medium)).lineLimit(1)
                .foregroundStyle(!enabled ? NativeEditorStyle.muted : configuration.isOn ? NativeEditorStyle.accent : NativeEditorStyle.text)
                .padding(.horizontal, 9)
                .frame(minWidth: height, minHeight: height)
                .background(configuration.isOn ? NativeEditorStyle.selectionFill : NativeEditorStyle.panelRaised, in: RoundedRectangle(cornerRadius: NativeRadius.control))
                .overlay { RoundedRectangle(cornerRadius: NativeRadius.control).stroke(configuration.isOn ? Color.clear : NativeEditorStyle.controlLine) }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(configuration.isOn ? [.isSelected] : [])
    }
}

/// The working label breathes while a reply is on its way. Reduce Motion holds it still.
struct NativeAssistantPulse: ViewModifier {
    let active: Bool
    @State private var dim = false

    func body(content: Content) -> some View {
        content.opacity(active && dim ? 0.45 : 1)
            .onAppear {
                guard active else { return }
                withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) { dim = true }
            }
    }
}

/// A band of light crosses the line that says what Arya is reading or doing, for as long as the
/// run is live. Reduce Motion, a stalled run and a finished one hold the line still. The band is
/// drawn over the words only and is not an accessibility element.
struct NativeAssistantShimmer: ViewModifier {
    let active: Bool
    @State private var crossed = false

    func body(content: Content) -> some View {
        content.overlay {
            if active {
                GeometryReader { proxy in
                    let band = max(36, proxy.size.width * 0.4)
                    LinearGradient(colors: [.clear, NativeEditorStyle.text, .clear], startPoint: .leading, endPoint: .trailing)
                        .frame(width: band)
                        .offset(x: crossed ? proxy.size.width : -band)
                }
                .mask { content }
                .allowsHitTesting(false).accessibilityHidden(true)
                .onAppear { withAnimation(.linear(duration: 1.6).repeatForever(autoreverses: false)) { crossed = true } }
                .onDisappear { crossed = false }
            }
        }
    }
}

/// A proposed change before it applies: the layers it changes, the processing it runs, Apply and Discard.
private struct NativeAssistantPreviewCard: View {
    let proposal: NativeAssistantProposal
    let stale: Bool
    let running: Bool
    let newRequest: Bool
    let apply: () -> Void
    let discard: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text("Preview").font(.caption).foregroundStyle(NativeEditorStyle.muted)
            Text(proposal.summary.isEmpty ? "\(proposal.ops.count) edits" : proposal.summary).font(.system(size: 13, weight: .semibold)).fixedSize(horizontal: false, vertical: true)
            if !proposal.replaced.isEmpty { note("Replaces the earlier preview: \(proposal.replaced).") }
            if newRequest && !stale { note("The assistant is working on a new request. This preview stays until that request makes its own.") }
            if stale { note("The project changed after this preview. Ask again for a current one.").foregroundStyle(NativeEditorStyle.error) }
            else { note(headline) }
            if let receipt = proposal.receipt, !stale {
                ForEach(Array(receipt.clips.prefix(6).enumerated()), id: \.offset) { _, clip in
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            Text(proposal.names[clip.clipID] ?? clip.name).font(.system(size: 12, weight: .medium)).lineLimit(1)
                            Text(clip.status == "added" ? "New" : clip.status == "deleted" ? "Removed" : "Changed").font(.caption2).foregroundStyle(NativeEditorStyle.muted)
                            Text(clip.compositionName).font(.caption2).foregroundStyle(NativeEditorStyle.muted).lineLimit(1)
                        }
                        if clip.status == "changed" {
                            // The same rows the result card shows once this is applied. Exact values are under "Show all changes".
                            let changes = NativeChangeReceipt.rows(clip.changes)
                            ForEach(Array(changes.prefix(4).enumerated()), id: \.offset) { _, change in
                                NativeAssistantParameterRow(row: change)
                            }
                            if changes.count > 4 { note("\(changes.count - 4) more properties") }
                        }
                    }.padding(6).frame(maxWidth: .infinity, alignment: .leading)
                    .background(NativeEditorStyle.background, in: RoundedRectangle(cornerRadius: 6))
                }
                if receipt.clips.count > 6 { note("\(receipt.clips.count - 6) more layers change.") }
                if !receipt.scopes.isEmpty { note("Settings: \(receipt.scopes.map(\.name).joined(separator: ", ")).") }
                // Everything Apply will change, with values, so nothing is approved unseen.
                DisclosureGroup("Show all changes") { allChanges(receipt) }
                    .font(.caption).frame(minHeight: NativeAssistantCardMetrics.touch ? 44 : nil).accessibilityIdentifier("editor.assistant.previewAllChanges")
            }
            if !stale {
                ForEach(Array(proposal.previews.enumerated()), id: \.offset) { index, step in
                    VStack(alignment: .leading, spacing: 2) {
                        Text("\(index + 1). \(step["title"] ?? "")").font(.system(size: 12, weight: .medium))
                        Text("Produces: \(step["produces"] ?? "")").font(.caption).foregroundStyle(NativeEditorStyle.muted).fixedSize(horizontal: false, vertical: true)
                        Text("Lands: \(step["lands"] ?? "")").font(.caption).foregroundStyle(NativeEditorStyle.muted).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            HStack(spacing: 8) {
                // The heights are inside the labels, so the drawn controls are the 44-point targets.
                Button(action: apply) { Text("Apply") }
                    .buttonStyle(NativePrimaryButtonStyle(height: NativeAssistantCardMetrics.touch ? 44 : 30)).disabled(stale || running)
                    .help(running ? "Wait for the assistant to finish" : "Apply these edits as one undoable change")
                    .accessibilityIdentifier("editor.assistant.applyPreview")
                Button(action: discard) { Text("Discard") }
                    .buttonStyle(NativeSecondaryButtonStyle(height: NativeAssistantCardMetrics.touch ? 44 : 30))
            }
        }.padding(10).frame(maxWidth: .infinity, alignment: .leading)
        .background(NativeEditorStyle.panelRaised, in: RoundedRectangle(cornerRadius: 8))
        .overlay { RoundedRectangle(cornerRadius: 8).stroke(NativeEditorStyle.line) }
        .accessibilityElement(children: .contain).accessibilityLabel("Preview of proposed changes")
        .accessibilityIdentifier("editor.assistant.preview")
    }

    private var headline: String {
        let layers = proposal.receipt?.totalClips ?? 0, steps = proposal.steps.count
        let parts = [layers > 0 ? "changes to \(layers) layer\(layers == 1 ? "" : "s")" : "", steps > 0 ? "\(steps) processing step\(steps == 1 ? "" : "s")" : ""].filter { !$0.isEmpty }
        return "Apply \(parts.isEmpty ? "changes to settings" : parts.joined(separator: " and ")). Nothing has changed yet\(steps > 0 ? " and nothing renders until you apply" : "")."
    }

    private func note(_ text: String) -> Text { Text(text).font(.caption).foregroundStyle(NativeEditorStyle.muted) }

    private func allChanges(_ receipt: NativeChangeReceipt) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(Array(receipt.scopes.enumerated()), id: \.offset) { _, scope in
                changeGroup(title: "\(scope.name) · \(scope.status)", changes: scope.changes)
            }
            ForEach(receipt.clips) { clip in
                changeGroup(title: "\(proposal.names[clip.clipID] ?? clip.name) · \(clip.compositionName) · \(clip.status)", changes: clip.changes)
            }
            if receipt.truncated {
                note("Arya shortened this list. It shows \(receipt.clips.count) of \(receipt.totalClips) layers and \(receipt.scopes.count) of \(receipt.totalScopes) settings groups.")
            }
        }.padding(.top, 4).textSelection(.enabled)
    }

    private func changeGroup(title: String, changes: [NativeChangeReceipt.Change]) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title).font(.system(size: 11, weight: .medium)).fixedSize(horizontal: false, vertical: true)
            ForEach(Array(changes.flatMap(NativeAssistantChangeText.readable).enumerated()), id: \.offset) { _, change in
                NativeAssistantChangeRow(layer: nil, change: change)
            }
        }
    }
}

/// A preview being applied, step by step, or the step that stopped it.
private struct NativeAssistantApplyingCard: View {
    let applying: NativeAssistantApplying
    let stop: () -> Void
    let dismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(applying.error.isEmpty ? "Applying the preview" : "Preview stopped").font(.caption).foregroundStyle(NativeEditorStyle.muted)
            Text(applying.summary.isEmpty ? "Assistant preview" : applying.summary).font(.system(size: 12, weight: .semibold))
            if applying.error.isEmpty {
                HStack(spacing: 6) {
                    ProgressView().controlSize(.small)
                    Text(applying.index >= 0 ? "Step \(applying.index + 1) of \(applying.total): \(applying.title)" : "Applying the edits").font(.caption)
                }
                Text("Wait for it to finish before editing: a change to the project now stops this step before its result lands.")
                    .font(.caption).foregroundStyle(NativeEditorStyle.muted).fixedSize(horizontal: false, vertical: true)
                Button(action: stop) { Label("Stop", systemImage: "stop.fill") }
                    .buttonStyle(NativeSecondaryButtonStyle(height: NativeAssistantCardMetrics.touch ? 44 : 30))
                    .accessibilityLabel("Stop applying preview")
                    .accessibilityIdentifier("editor.assistant.stopApplyingPreview")
            } else {
                Text(applying.error).font(.caption).foregroundStyle(NativeEditorStyle.error).fixedSize(horizontal: false, vertical: true)
                Text("Edits made before the failure stay in the project. Use Undo to remove them together.").font(.caption).foregroundStyle(NativeEditorStyle.muted)
                Button(action: dismiss) { Text("Dismiss") }
                    .buttonStyle(NativeSecondaryButtonStyle(height: NativeAssistantCardMetrics.touch ? 44 : 30))
            }
        }.padding(10).frame(maxWidth: .infinity, alignment: .leading)
        .background(NativeEditorStyle.background, in: RoundedRectangle(cornerRadius: 8))
        .accessibilityElement(children: .contain).accessibilityLabel("Applying the preview")
    }
}
// END ASSISTANT PREVIEW CARDS

/// Reports a view's top and bottom in the assistant history's visible area.
private struct LatestSpan: ViewModifier {
    let action: (ClosedRange<Double>) -> Void
    func body(content: Content) -> some View {
        content.onGeometryChange(for: ClosedRange<Double>.self) { geometry in
            let frame = geometry.frame(in: .named(NativeAssistantPanel.historySpace))
            return Double(frame.minY)...Double(max(frame.minY, frame.maxY))
        } action: { action($0) }
    }
}
