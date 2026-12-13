import Foundation
import CryptoKit
import Darwin
import ImageIO
import ReelKit
import Security
import SwiftUI
import UniformTypeIdentifiers
#if os(macOS)
import AppKit
import CoreImage.CIFilterBuiltins
#endif
import Combine
#if os(iOS)
import AuthenticationServices
import UIKit
#endif

enum NativeCredentialReadAccess {
    case passive, userInitiated

    #if os(macOS)
    private final class InteractionState: @unchecked Sendable {
        let lock = NSRecursiveLock()
        var pendingRestoration: Bool?
    }
    private static let interaction = InteractionState()
    #endif

    // The legacy Keychain shim needs a scoped process setting. All Arya
    // credential operations share this lock; the suppressed body is synchronous.
    static func perform<T>(access: Self, _ body: () throws -> T) throws -> T {
        #if os(macOS)
        interaction.lock.lock()
        defer { interaction.lock.unlock() }
        if let previous = interaction.pendingRestoration {
            guard SecKeychainSetUserInteractionAllowed(previous) == errSecSuccess else {
                throw ReelBackend.APIError("Keychain interaction could not be restored. Retry the connection check.")
            }
            interaction.pendingRestoration = nil
        }
        guard access == .passive else { return try body() }
        var allowed: DarwinBoolean = false
        guard SecKeychainGetUserInteractionAllowed(&allowed) == errSecSuccess else {
            throw ReelBackend.APIError("Keychain interaction could not be checked. Retry the connection check.")
        }
        guard allowed.boolValue else { return try body() }
        guard SecKeychainSetUserInteractionAllowed(false) == errSecSuccess else {
            if SecKeychainSetUserInteractionAllowed(allowed.boolValue) != errSecSuccess {
                interaction.pendingRestoration = allowed.boolValue
            }
            throw ReelBackend.APIError("Keychain interaction could not be suppressed for this account check.")
        }
        let result = Result { try body() }
        guard SecKeychainSetUserInteractionAllowed(allowed.boolValue) == errSecSuccess else {
            interaction.pendingRestoration = allowed.boolValue
            throw ReelBackend.APIError("Keychain interaction could not be restored. Retry the connection check.")
        }
        return try result.get()
        #else
        return try body()
        #endif
    }

    static func request(_ query: [String: Any], access: Self) -> [String: Any] {
        var request = query
        #if os(macOS)
        if access == .passive {
            request[kSecUseAuthenticationUI as String] = kSecUseAuthenticationUIFail
        }
        #endif
        return request
    }
}

/// User credentials stay in Keychain. Only setup status and model ID reach the editor.
@MainActor
final class NativeAssistant: ObservableObject {
    @Published private(set) var configured = false
    @Published private(set) var model: String
    @Published private(set) var provider: String
    @Published private(set) var agent = ""
    @Published private(set) var providers: [[String: Any]] = []
    @Published private(set) var sharingReview: SharingReview?
    @Published private(set) var mobileCompanionOffer: CompanionPairingOffer?
    @Published private(set) var hasSavedSharingPermission = UserDefaults.standard.string(forKey: "assistant.sharing.grant.v1") != nil
    private var sharingGeneration = UUID()
    private var sharingConsentVersion = 0
    private var sharingCompanion = ""
    private var localCompanion = ""
    private var clientSharingKey: String?
    struct SharingReview: Identifiable, Sendable {
        let id: UUID
        let scope: AssistantSharingScope
        fileprivate let credentialIdentity: String
        fileprivate let credentialSecret: String
        fileprivate let grantKey: String
        fileprivate let connection: UUID
        fileprivate let project: ObjectIdentifier
        fileprivate let projectVersion: Int
        let projectName: String
        let agentName: String
        var sharing: JSON { scope.envelope }
    }
    @Published private(set) var checking = false
    @Published private(set) var catalogs: [[String: Any]] = []
    @Published private(set) var routingSupported = false
    @Published private(set) var accountStatusVerified = false
    @Published private(set) var catalogBound = false
    @Published private(set) var routingMode: String
    @Published private(set) var routingPriority: String
    @Published private(set) var effort = ""
    @Published private(set) var route: [String: Any] = [:]
    @Published private(set) var enabledModelKeys: Set<String>?
    @Published private(set) var state = "idle"
    @Published private(set) var reason = "Choose your signed-in subscription agent in Assistant settings."
    @Published private(set) var chat: [JSON] = []
    @Published private(set) var chatHistoryStatus: JSON = .object([("restored", 0), ("warning", .null), ("savingAvailable", false)])
    private weak var historyBackend: ReelBackend?
    private weak var session: EditorSession?
    private var client: Assistant?
    private var clientID: UUID?
    private var chatgptClient: ChatGPTAssistant?
    private var chatgptClientKey: String?
    private var chatgptObservation: AnyCancellable?
    /// Tracks a sign-in the person started from Continue with ChatGPT, so its success becomes the
    /// assistant in one step. Only an attempt seen waiting and then finishing counts; anything else clears it.
    private enum ChatGPTChoice { case none, started, inFlight }
    private var chatgptChoice = ChatGPTChoice.none
    func beginChatGPTChoice() { chatgptChoice = .started }
    func abandonChatGPTChoice() { chatgptChoice = .none }
    /// Which credential a run uses: the Anthropic API key, the ChatGPT sign-in or the bridge token.
    private enum CredentialRoute { case api, chatgpt, bridge }
    private var credentialRoute: CredentialRoute {
        guard routingMode == "manual" else { return .bridge }
        return provider == "anthropic" ? .api : provider == "chatgpt" ? .chatgpt : .bridge
    }
    private var statusID = UUID()
    private var connectionGeneration = UUID()
    private var credentialRecoveryKeys: Set<String> = []
    private var activeRunCredential: (run: UUID, route: CredentialRoute, digest: String)?
    private var activeRunAPISecret: String?
    #if os(macOS)
    @Published private var cachedAPIConfigured = false
    private var apiKeyAccessError: String?
    private var bridgeTokenAccessError: String?
    #endif
    private var pendingPair: (nonce: String, expires: Date)?
    private var task: Task<Void, Never>?
    private var activeID: UUID?
    private var stoppingTask: Task<Void, Never>?
    private var stopID: UUID?
    private var stopHadFailure = false
    private var lastStopResult: (id: UUID, confirmed: Bool)?
    private var applyTask: Task<Void, Never>?
    private var applyJob: (id: String, backend: ReelBackend)?
    private var applyGeneration = UUID()
    var isWorking: Bool { state == "working" || state == "cancelling" }
    var usesDirectAPISession: Bool { routingMode == "manual" && ["anthropic", "chatgpt"].contains(provider) }
    private var activeJobs: [String: ReelBackend] = [:]
    private var jobOutcomes: [String: [String: Any]] = [:]
    private var toolOutcomes = AssistantToolOutcomes()
    @Published private(set) var progress = ""
    @Published private(set) var partialReply = ""
    @Published private(set) var startedAt: Date?
    @Published private(set) var updatedAt: Date?
    @Published private(set) var finishedAt: Date?
    @Published private(set) var outcome = ""
    /// Local UI only: never include this diagnostic in chat, status snapshots or agent context.
    @Published private(set) var localDiagnostic: String?
    // BEGIN ASSISTANT PREVIEW STATE
    /// Preview changes: the assistant proposes edits and processing; the user applies them.
    @Published var previewChanges = UserDefaults.standard.object(forKey: "assistant.preview.v1") as? Bool ?? true {
        didSet { UserDefaults.standard.set(previewChanges, forKey: "assistant.preview.v1") }
    }
    @Published private(set) var proposal: NativeAssistantProposal?
    @Published private(set) var applyingProposal: NativeAssistantApplying?
    @Published private(set) var lastChange: NativeAssistantChange?
    /// True while Undo or Redo on the result card is being saved.
    @Published private(set) var movingLastChange = false
    /// Whether the latest finished request changed the project; nil when that is not known.
    @Published private(set) var lastRunEdited: Bool?
    @Published private(set) var suggestions: [NativeAssistantSuggestion] = []
    /// The pending preview no longer matches the open project, checked by backend, version and text.
    @Published private(set) var proposalStale = false
    #if DEBUG
    private(set) var fixtureMode = false
    /// Bumped by a capture hook that changes a card without changing anything the history scrolls on.
    @Published private(set) var fixtureScroll = 0
    #endif
    private var previewRunID: UUID?
    private var runBaseline: (id: UUID, project: String, version: Int)?
    // END ASSISTANT PREVIEW STATE
    private static let modelPreference = "assistant.anthropic.model"
    private static let providerPreference = "assistant.provider"
    private static let endpointPreference = "assistant.bridge.endpoint"

    init(session: EditorSession) {
        self.session = session
        let initialProvider = NativeAssistantRoutingPolicy.initialProvider(
            savedProvider: UserDefaults.standard.string(forKey: Self.providerPreference),
            hasCompanionConnection: !(UserDefaults.standard.string(forKey: Self.endpointPreference) ?? "").isEmpty,
            chatGPTSupported: NativeChatGPT.supported)
        provider = initialProvider
        routingMode = UserDefaults.standard.string(forKey: "assistant.routing.mode") ?? "manual"
        let savedPriority = UserDefaults.standard.string(forKey: "assistant.routing.priority") ?? "balanced"
        routingPriority = NativeAssistantRoutingPolicy.priorities.contains(savedPriority) ? savedPriority : "balanced"
        if let keys = UserDefaults.standard.stringArray(forKey: "assistant.routing.models") { enabledModelKeys = Set(keys) }
        model = UserDefaults.standard.string(forKey: "assistant.model.\(initialProvider)") ?? (initialProvider == "anthropic" ? UserDefaults.standard.string(forKey: Self.modelPreference) ?? Assistant.Configuration().model : "")
        agent = UserDefaults.standard.string(forKey: "assistant.agent.\(initialProvider)") ?? ""
        effort = UserDefaults.standard.string(forKey: "assistant.effort.\(initialProvider)") ?? ""
        catalogBound = UserDefaults.standard.bool(forKey: "assistant.catalogBound.\(initialProvider)")
        credentialRecoveryKeys = Set(UserDefaults.standard.stringArray(forKey: "assistant.credentials.recovery") ?? [])
        #if os(macOS)
        probePassiveCredentials()
        #endif
        refreshConfiguration()
        #if os(macOS)
        if !endpoint.isEmpty, bridgeTokenAccessError == nil {
            Task { await refreshStatus(refresh: true, access: .passive) }
        }
        #else
        Task { await refreshStatus(refresh: true) }
        #endif
        if NativeChatGPT.supported {
            chatgptObservation = NativeChatGPTAccount.shared.objectWillChange.sink { [weak self] _ in
                Task { @MainActor [weak self] in self?.chatgptChanged() }
            }
        }
    }

    /// Sign-in, switch, sign-out, renewal warnings and model lists arrive from the shared account.
    private func chatgptChanged() {
        let account = NativeChatGPTAccount.shared
        // First-time setup: a new ChatGPT sign-in becomes the assistant only when none was chosen yet.
        if UserDefaults.standard.string(forKey: Self.providerPreference) == nil, account.status.planUsage, task == nil, stoppingTask == nil {
            try? selectProvider("chatgpt")
        }
        // A sign-in the person just started from Continue with ChatGPT also becomes the assistant.
        switch (chatgptChoice, account.status.phase) {
        case (.started, .waiting), (.started, .exchanging): chatgptChoice = .inFlight
        case (.inFlight, .done):
            chatgptChoice = .none
            if account.status.planUsage, task == nil, stoppingTask == nil, provider != "chatgpt" { try? selectProvider("chatgpt") }
        case (.inFlight, .failed), (.inFlight, .cancelled), (.inFlight, .expired), (.inFlight, .idle): chatgptChoice = .none
        default: break
        }
        guard provider == "chatgpt" else { return }
        if chatgptClientKey != nil, chatgptClientKey?.hasPrefix((account.status.identity ?? "-") + "\n") != true { chatgptClient = nil; chatgptClientKey = nil }
        if model.isEmpty, task == nil, let first = account.models.first {
            model = first.slug; UserDefaults.standard.set(model, forKey: "assistant.model.chatgpt")
        }
        refreshConfiguration(); publish()
    }

    var endpoint: String { UserDefaults.standard.string(forKey: Self.endpointPreference) ?? "" }
    func stageMobileCompanionOffer(_ url: URL) throws {
        mobileCompanionOffer = try CompanionPairingOffer(link: url)
    }
    func dismissMobileCompanionOffer(_ offer: CompanionPairingOffer) {
        guard mobileCompanionOffer == offer else { return }
        mobileCompanionOffer = nil
    }
    var apiConfigured: Bool {
        #if os(macOS)
        return cachedAPIConfigured
        #else
        return AssistantCredential.exists()
        #endif
    }
    var providerName: String { Self.providerName(provider) }
    var modelOptions: [[String: Any]] { Self.availableModels(providers: providers, catalogs: catalogs, verified: accountStatusVerified) }
    private static func availableModels(providers: [[String: Any]], catalogs: [[String: Any]], verified: Bool) -> [[String: Any]] {
        NativeAssistantRoutingPolicy.availableModels(providers: providers, catalogs: catalogs, verified: verified)
    }
    static func modelKey(_ item: [String: Any]) -> String { item.string("provider") + ":" + item.string("id") }
    var eligibleAutoModels: [[String: Any]] { NativeAssistantRoutingPolicy.eligibleAutoModels(modelOptions, agent: agent) }
    private var savedAutoModelReferences: [NativeAssistantRoutingPolicy.ModelReference] {
        NativeAssistantRoutingPolicy.savedModelReferences(keys: enabledModelKeys, defaultModels: eligibleAutoModels)
    }
    private var manualReadinessReason: String? {
        NativeAssistantRoutingPolicy.manualReadinessReason(provider: provider, model: model, effort: effort, catalogBound: catalogBound, availableModels: modelOptions)
    }
    var inputCharacterLimit: Int { NativeAssistantRoutingPolicy.inputCharacterLimit(provider: provider, mode: routingMode) }
    var autoModels: [[String: Any]] { eligibleAutoModels.filter { enabledModelKeys?.contains(Self.modelKey($0)) ?? true } }
    var routingLabel: String { routingMode == "auto" ? "Auto · \(NativeAssistantRoutingPolicy.priorityLabel(routingPriority))" : modelOptions.first { $0.string("provider") == provider && $0.string("id") == model }?.string("name") ?? chatGPTModelName ?? (model.isEmpty ? "\(providerName) · Default" : model) }
    private var chatGPTModelName: String? {
        provider == "chatgpt" ? NativeChatGPTAccount.shared.models.first { $0.slug == model }?.displayName : nil
    }
    static func providerName(_ id: String) -> String {
        ["claude-code": "Claude Code", "codex": "Codex", "antigravity": "Google Antigravity", "gemini-cli": "Gemini CLI · retired", "custom": "Custom agent", "anthropic": "Anthropic API", "chatgpt": "ChatGPT plan"][id] ?? id
    }

    var snapshot: JSON {
        let hasSharingPermission = (try? currentSharingReview()).map { UserDefaults.standard.string(forKey: "assistant.sharing.grant.v1") == $0.grantKey } ?? false
        return .object([("available", true), ("configured", .bool(configured)), ("model", .string(model)), ("agent", .string(agent)),
                 ("state", .string(state)), ("reason", .string(reason)), ("provider", .string(provider)), ("providerName", .string(providerName)), ("providers", JSON(any: publicProviders)),
                 ("catalogs", JSON(any: publicCatalogs)), ("routingSupported", .bool(routingSupported)), ("routing", routingPreferences), ("selectedRoute", JSON(any: route)),
                 ("routingCapabilities", .object([("priorities", .array(NativeAssistantRoutingPolicy.priorities.map { .string($0) })), ("allowAdditionalSpend", false), ("allowAPIBilling", false), ("autoProviders", .array([.string("claude-code"), .string("codex")]))])),
                 ("sharingConsentVersion", .int(1)), ("hasSharingPermission", .bool(hasSharingPermission)),
                 ("sharing", .object([("approved", .bool(hasSharingPermission))])),
                 ("mode", .string(routingMode)), ("priority", .string(routingPriority)), ("effort", .string(effort)), ("catalogBound", .bool(catalogBound)), ("allowAdditionalSpend", false), ("allowAPIBilling", false),
                 ("enabledModels", .array(savedAutoModelReferences.map { .object([("provider", .string($0.provider)), ("model", .string($0.model))]) }))] + chatgptSnapshot)
    }
    /// The editor reads the ChatGPT row, its model list and account state like any other provider.
    /// Only the direct Mac build adds them, and none of them carries a token or client ID.
    private var chatgptSnapshot: [(String, JSON)] {
        guard NativeChatGPT.supported else { return [("chatgpt", .object([("supported", false)]))] }
        let account = NativeChatGPTAccount.shared
        return [("chatgpt", account.status.json)]
    }
    private var publicProviders: [[String: Any]] {
        guard NativeChatGPT.supported else { return providers }
        let state = NativeChatGPTAccount.shared.status, ready = state.signedIn && state.planUsage
        let row: [String: Any] = ["id": "chatgpt", "installed": true, "authenticated": ready, "available": ready, "adapterSupported": true, "modelSelectionSupported": true,
                                  "billingMode": "subscription", "authentication": "sign-in-with-chatgpt", "productLoginApproval": "sign-in-with-chatgpt",
                                  "reason": ready ? "Uses your ChatGPT plan through Sign in with ChatGPT." : state.signedIn ? "ChatGPT plan usage is off for this sign-in. Turn it on in Assistant settings." : "Continue with ChatGPT in Assistant settings to use your ChatGPT plan."]
        return [row] + providers.filter { $0.string("id") != "chatgpt" }
    }
    private var publicCatalogs: [[String: Any]] {
        let models = NativeChatGPTAccount.shared.models
        guard NativeChatGPT.supported, !models.isEmpty else { return catalogs }
        let catalog: [String: Any] = ["provider": "chatgpt", "checkedAt": Int(Date().timeIntervalSince1970 * 1000), "complete": true,
            "source": ["kind": "provider-sdk", "label": "Models OpenAI lists for your signed-in ChatGPT account, in OpenAI's order. Image support and prices are not reported, so Auto does not choose them."],
            "models": models.enumerated().map { index, item in ["id": item.slug, "provider": "chatgpt", "name": item.displayName, "description": "", "isDefault": index == 0, "listed": true, "hidden": false, "available": true,
                "reasoningEfforts": [String](), "defaultEffort": NSNull(), "inputModalities": [String](), "modalitiesSource": "unknown", "additionalSpend": NSNull(), "retirementAt": NSNull(), "price": NSNull(), "remainingAllowance": NSNull()] as [String: Any] }]
        return [catalog] + catalogs.filter { $0.string("provider") != "chatgpt" }
    }
    var claude: JSON { .compact([("state", .string(state)), ("text", .string(progress)),
        ("phase", .string(progress.isEmpty ? "Thinking about your request" : progress)),
        ("startedAt", startedAt.map { .number($0.timeIntervalSince1970 * 1000) }),
        ("updatedAt", updatedAt.map { .number($0.timeIntervalSince1970 * 1000) }),
        ("finishedAt", finishedAt.map { .number($0.timeIntervalSince1970 * 1000) }),
        ("outcome", .string(outcome)), ("routing", JSON(any: route))]) }

    private var routingPreferences: JSON {
        .object([("mode", .string(routingMode)), ("provider", .string(provider)), ("model", .string(model)), ("agent", .string(agent)),
                 ("effort", .string(effort)), ("catalogBound", .bool(catalogBound)), ("priority", .string(routingPriority)), ("allowAdditionalSpend", false), ("allowAPIBilling", false),
                 ("enabledModels", .array(savedAutoModelReferences.map { .object([("provider", .string($0.provider)), ("model", .string($0.model))]) }))])
    }

    func setRouting(mode: String, enabled: Set<String>? = nil, effort value: String? = nil, priority selectedPriority: String? = nil) throws {
        guard task == nil, stoppingTask == nil else { throw Assistant.Failure.busy }
        let nextPriority = selectedPriority ?? routingPriority
        guard ["auto", "manual"].contains(mode), NativeAssistantRoutingPolicy.priorities.contains(nextPriority) else { throw AgentBridge.Failure.invalidConfiguration }
        let pool = enabled.map { keys in eligibleAutoModels.filter { keys.contains(Self.modelKey($0)) } } ?? autoModels
        guard mode != "auto" || routingSupported && !pool.isEmpty else { throw ReelBackend.APIError("Connect a supported subscription account and refresh its models before using Auto.") }
        if let value, !value.isEmpty {
            let selected = modelOptions.first { $0.string("provider") == provider && ($0.string("id") == model || model.isEmpty && $0.flag("isDefault")) }
            guard selected?["reasoningEfforts"] as? [String] != nil,
                  (selected?["reasoningEfforts"] as? [String] ?? []).contains(value) else { throw ReelBackend.APIError("Refresh this model's available reasoning options before choosing an effort.") }
        }
        connectionGeneration = UUID(); pendingPair = nil
        routingMode = mode; UserDefaults.standard.set(mode, forKey: "assistant.routing.mode")
        routingPriority = nextPriority; UserDefaults.standard.set(nextPriority, forKey: "assistant.routing.priority")
        if let enabled { enabledModelKeys = enabled; UserDefaults.standard.set(Array(enabled).sorted(), forKey: "assistant.routing.models") }
        if let value { effort = value; UserDefaults.standard.set(value, forKey: "assistant.effort.\(provider)") }
        refreshConfiguration(); publish()
    }

    func chooseModel(_ item: [String: Any]) throws {
        guard task == nil, stoppingTask == nil else { throw Assistant.Failure.busy }
        guard modelOptions.contains(where: { Self.modelKey($0) == Self.modelKey(item) }) else { throw ReelBackend.APIError("That model is no longer available. Refresh accounts and choose another model.") }
        try selectProvider(item.string("provider"))
        try update(apiKey: nil, model: item.string("id"))
        catalogBound = true; UserDefaults.standard.set(true, forKey: "assistant.catalogBound.\(provider)")
        try setRouting(mode: "manual", effort: "")
    }

    func update(apiKey: String?, model: String?, agent: String? = nil) throws {
        guard task == nil, stoppingTask == nil else { throw Assistant.Failure.busy }
        if let model {
            let value = model.trimmingCharacters(in: .whitespacesAndNewlines)
            guard (provider != "anthropic" || !value.isEmpty), provider != "chatgpt" || value.isEmpty || ChatGPTAccountService.validSlug(value), value.count <= 128, !value.contains("\n"), !value.contains("\r"), !value.contains("\0") else { throw Assistant.Failure.invalidModel }
            if provider == "custom", !value.isEmpty {
                guard providers.first(where: { $0.string("id") == "custom" })?["modelSelectionSupported"] as? Bool == true else { throw ReelBackend.APIError("This custom agent cannot bind an exact model. Configure its model argument on the companion or use its default.") }
            }
        }
        if let agent { guard agent.count <= 128, !agent.contains("\n"), !agent.contains("\r"), !agent.contains("\0"), provider == "claude-code" || agent.isEmpty else { throw Assistant.Failure.invalidModel } }
        if let apiKey {
            let value = apiKey.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !value.isEmpty, value.count <= 512, value.rangeOfCharacter(from: .whitespacesAndNewlines) == nil else {
                throw ReelBackend.APIError("Paste the whole Anthropic API key as one line, without spaces or line breaks.")
            }
            try AssistantCredential.store(value)
            #if os(macOS)
            cachedAPIConfigured = true
            apiKeyAccessError = nil
            #endif
            activeRunCredential = nil; activeRunAPISecret = nil
            credentialRecoveryKeys.remove("api")
            persistCredentialRecovery()
        }
        connectionGeneration = UUID(); pendingPair = nil
        #if os(macOS)
        statusID = UUID(); checking = false
        #endif
        if let model {
            if provider == "chatgpt" { chatgptClient = nil; chatgptClientKey = nil }
            self.model = model.trimmingCharacters(in: .whitespacesAndNewlines)
            UserDefaults.standard.set(self.model, forKey: "assistant.model.\(provider)")
            if provider == "anthropic" { UserDefaults.standard.set(self.model, forKey: Self.modelPreference) }
        }
        if let agent { self.agent = agent.trimmingCharacters(in: .whitespacesAndNewlines); UserDefaults.standard.set(self.agent, forKey: "assistant.agent.\(provider)") }
        if model != nil {
            effort = ""; UserDefaults.standard.removeObject(forKey: "assistant.effort.\(provider)")
            catalogBound = false; UserDefaults.standard.set(false, forKey: "assistant.catalogBound.\(provider)")
        }
        client = nil
        refreshConfiguration()
        Task { await refreshStatus(refresh: true) }
    }

    func selectProvider(_ value: String) throws {
        guard task == nil, stoppingTask == nil else { throw Assistant.Failure.busy }
        guard ["claude-code", "codex", "antigravity", "gemini-cli", "custom", "anthropic"].contains(value) || value == "chatgpt" && NativeChatGPT.supported else { throw AgentBridge.Failure.invalidConfiguration }
        connectionGeneration = UUID(); pendingPair = nil
        activeRunCredential = nil; activeRunAPISecret = nil
        client = nil; clientID = nil; chatgptClient = nil; chatgptClientKey = nil
        statusID = UUID(); provider = value; configured = false; checking = false
        if value == "chatgpt" {
            // ChatGPT plan usage is Manual only. Auto never chooses it.
            routingMode = "manual"; UserDefaults.standard.set("manual", forKey: "assistant.routing.mode")
        }
        UserDefaults.standard.set(value, forKey: Self.providerPreference)
        model = UserDefaults.standard.string(forKey: "assistant.model.\(value)") ?? (value == "anthropic" ? Assistant.Configuration().model : value == "chatgpt" ? NativeChatGPTAccount.shared.models.first?.slug ?? "" : "")
        agent = UserDefaults.standard.string(forKey: "assistant.agent.\(value)") ?? ""
        effort = ""
        catalogBound = UserDefaults.standard.bool(forKey: "assistant.catalogBound.\(value)")
        refreshConfiguration(); Task { await refreshStatus(refresh: true) }
    }

    func connectBridge(endpoint value: String, token: String?, expectedGeneration: UUID? = nil) async throws {
        guard task == nil, stoppingTask == nil else { throw Assistant.Failure.busy }
        if let expectedGeneration { guard connectionGeneration == expectedGeneration else { throw CancellationError() } }
        let generation = UUID(); connectionGeneration = generation; pendingPair = nil
        let address = value.trimmingCharacters(in: .whitespacesAndNewlines)
        let url = try validatedBridgeAddress(address)
        let secret: String
        if let token, !token.isEmpty { secret = token }
        else if address == endpoint { secret = try BridgeCredential.read(access: .userInitiated) }
        else { secret = "" }
        let configuration = try AgentBridge.Configuration(endpoint: url, token: secret)
        let bridge = AgentBridge(configuration: configuration)
        let status = try await bridge.status(refresh: true)
        try Task.checkCancellation()
        guard connectionGeneration == generation else { throw CancellationError() }
        guard task == nil, stoppingTask == nil else { throw Assistant.Failure.busy }
        try BridgeCredential.store(secret)
        #if os(macOS)
        bridgeTokenAccessError = nil
        #endif
        activeRunCredential = nil
        credentialRecoveryKeys.remove("bridge")
        persistCredentialRecovery()
        UserDefaults.standard.set(address, forKey: Self.endpointPreference)
        statusID = UUID(); checking = false
        acceptStatus(status)
    }

    func disconnectBridge() throws {
        guard task == nil, stoppingTask == nil else { throw Assistant.Failure.busy }
        connectionGeneration = UUID(); pendingPair = nil
        activeRunCredential = nil
        #if os(macOS)
        bridgeTokenAccessError = nil
        #endif
        try BridgeCredential.remove(); credentialRecoveryKeys.remove("bridge"); persistCredentialRecovery(); statusID = UUID(); checking = false
        UserDefaults.standard.removeObject(forKey: Self.endpointPreference)
        providers = []; catalogs = []; sharingConsentVersion = 0; routingSupported = false; accountStatusVerified = false; refreshConfiguration()
    }

    #if os(macOS)
    private var bundledNodeURL: URL {
        #if arch(arm64)
        let name = "node-arm64"
        #else
        let name = "node-x86_64"
        #endif
        return Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/" + name)
    }

    var bridgeRuntimeDescription: String {
        #if DEBUG
        return "This development build can use installed Node.js 22 or newer for the bridge. Manual editing and native export work without Node.js."
        #else
        return "This build requires its signed bundled bridge runtime. Install and sign in to your chosen agent below. Manual editing and native export work without an AI account."
        #endif
    }

    private func validatedBundledNode() throws -> URL? {
        let candidate = bundledNodeURL.standardizedFileURL
        if (try? FileManager.default.destinationOfSymbolicLink(atPath: candidate.path)) != nil {
            throw ReelBackend.APIError("Arya's bundled bridge runtime cannot be a symbolic link. Download a fresh signed build.")
        }
        #if DEBUG
        if !FileManager.default.fileExists(atPath: candidate.path) { return nil }
        #endif
        var appCode: SecStaticCode?, nodeCode: SecStaticCode?, information: CFDictionary?
        let flags = SecCSFlags(rawValue: kSecCSStrictValidate)
        guard SecStaticCodeCreateWithPath(Bundle.main.bundleURL as CFURL, [], &appCode) == errSecSuccess,
              let appCode, SecStaticCodeCheckValidity(appCode, flags, nil) == errSecSuccess,
              SecCodeCopySigningInformation(appCode, SecCSFlags(rawValue: kSecCSSigningInformation), &information) == errSecSuccess,
              let team = (information as? [String: Any])?[kSecCodeInfoTeamIdentifier as String] as? String,
              !team.isEmpty, team.unicodeScalars.allSatisfy({ CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789").contains($0) }) else {
            throw ReelBackend.APIError("Arya's bridge runtime needs a valid distribution signature. Download a fresh signed build.")
        }
        var requirement: SecRequirement?
        let requirementText = "anchor apple generic and certificate leaf[subject.OU] = \"" + team + "\" and certificate leaf[field.1.2.840.113635.100.6.1.13] exists"
        guard SecRequirementCreateWithString(requirementText as CFString, [], &requirement) == errSecSuccess,
              let requirement, SecStaticCodeCheckValidity(appCode, flags, requirement) == errSecSuccess,
              candidate.resolvingSymlinksInPath() == candidate,
              let attributes = try? FileManager.default.attributesOfItem(atPath: candidate.path),
              attributes[.type] as? FileAttributeType == .typeRegular,
              FileManager.default.isExecutableFile(atPath: candidate.path),
              SecStaticCodeCreateWithPath(candidate as CFURL, [], &nodeCode) == errSecSuccess, let nodeCode,
              SecStaticCodeCheckValidity(nodeCode, flags, requirement) == errSecSuccess else {
            throw ReelBackend.APIError("Arya's bundled bridge runtime is missing, invalid, or signed by another developer. Download a fresh signed build.")
        }
        let file = try FileHandle(forReadingFrom: candidate)
        defer { try? file.close() }
        let header = try file.read(upToCount: 8) ?? Data()
        #if arch(arm64)
        let expectedCPU: UInt32 = 0x0100000C
        #else
        let expectedCPU: UInt32 = 0x01000007
        #endif
        func littleEndian(_ offset: Int) -> UInt32 {
            header[offset..<(offset + 4)].enumerated().reduce(UInt32(0)) { $0 | UInt32($1.element) << ($1.offset * 8) }
        }
        guard header.count == 8, littleEndian(0) == 0xFEEDFACF, littleEndian(4) == expectedCPU else {
            throw ReelBackend.APIError("Arya's bridge runtime does not match this Mac's architecture. Download a fresh signed build.")
        }
        return candidate
    }

    // macOS quarantines files a sandboxed app writes, and LaunchServices refuses to open a
    // quarantined .command file. Ask Terminal to run the script through zsh instead, so zsh
    // reads it as text. This needs the Terminal Apple Events exception in Reel.entitlements.
    private static func runInTerminal(_ script: URL) throws {
        let command = "/bin/zsh " + shellLiteral(script.path)
        let quoted = command.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
        let source = "tell application id \"com.apple.Terminal\"\nactivate\ndo script \"\(quoted)\"\nend tell"
        var failure: NSDictionary?
        guard let appleScript = NSAppleScript(source: source) else { throw ReelBackend.APIError("Arya could not prepare the Terminal request.") }
        appleScript.executeAndReturnError(&failure)
        guard let failure else { return }
        if (failure[NSAppleScript.errorNumber] as? Int) == -1743 {
            throw ReelBackend.APIError("Arya needs permission to open Terminal. Turn on Terminal for Arya in System Settings > Privacy & Security > Automation, then try again.")
        }
        throw ReelBackend.APIError("Terminal could not start the assistant helper. " + ((failure[NSAppleScript.errorMessage] as? String) ?? "Open Terminal once, then try again."))
    }

    private static func shellLiteral(_ value: String) -> String {
        "'" + value.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }

    private func prepareAgentDirectory() throws -> (ProjectFolder, URL) {
        guard let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first else { throw AgentBridge.Failure.unavailable }
        let folder = ProjectFolder(root: support)
        let directory = try folder.output("Reel/AgentBridge")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: try folder.output(directory.path).path)
        _ = try folder.output(directory.path)
        return (folder, directory)
    }

    private func installAgentHelper(runtime: URL?) throws -> (ProjectFolder, URL) {
        guard let source = session?.editor.root.appendingPathComponent("agent") else { throw AgentBridge.Failure.unavailable }
        let (folder, directory) = try prepareAgentDirectory()
        for name in ["bridge.mjs", "mcp.mjs", "adapters.mjs", "gemini.mjs", "antigravity.mjs", "protocol.mjs", "output-stream.mjs", "assistant-catalog.mjs", "catalog-discovery.mjs", "Reel Agent Bridge.command"] {
            let target = try folder.output(directory.appendingPathComponent(name).path)
            var data = try Data(contentsOf: source.appendingPathComponent(name))
            if name == "Reel Agent Bridge.command" {
                guard let template = String(data: data, encoding: .utf8), template.hasPrefix("#!/bin/zsh\nset -eu\n") else { throw AgentBridge.Failure.unavailable }
                let runtimePath = runtime?.path ?? ""
                let script = template.replacingOccurrences(of: "#!/bin/zsh\nset -eu\n", with: "#!/bin/zsh\nset -eu\nexport ARYA_BUNDLED_NODE=" + Self.shellLiteral(runtimePath) + "\n")
                data = Data(script.utf8)
            }
            try data.write(to: target, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: try folder.output(target.path).path)
        }
        let core = try folder.output(directory.deletingLastPathComponent().appendingPathComponent("core").path)
        try FileManager.default.createDirectory(at: core, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        for name in ["assistant-routing.mjs", "assistant-sharing.mjs"] {
            let policyTarget = try folder.output(core.appendingPathComponent(name).path)
            try Data(contentsOf: source.deletingLastPathComponent().appendingPathComponent("core/" + name)).write(to: policyTarget, options: .atomic)
            try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: policyTarget.path)
        }
        return (folder, directory)
    }

    func launchSignIn(provider target: String? = nil) throws {
        guard task == nil, stoppingTask == nil else { throw Assistant.Failure.busy }
        let command: String, executable: String
        switch target ?? provider {
        case "claude-code": executable = "claude"; command = "claude auth login --claudeai"
        case "codex": executable = "codex"; command = "codex login"
        case "antigravity":
            executable = "agy"
            let runtime = try validatedBundledNode()
            let (_, agentDirectory) = try installAgentHelper(runtime: runtime)
            let quote: (String) -> String = { "'" + $0.replacingOccurrences(of: "'", with: "'\\''") + "'" }
            command = "\(quote(runtime?.path ?? "node")) \(quote(agentDirectory.appendingPathComponent("antigravity.mjs").path)) --login"
        case "gemini-cli": throw ReelBackend.APIError("Google retired Gemini CLI individual sign-in. Choose Google Antigravity.")
        default: throw ReelBackend.APIError("Use your agent's own sign-in flow in Terminal.")
        }
        let (folder, directory) = try prepareAgentDirectory()
        let launcher = try folder.output(directory.appendingPathComponent("Sign in to \(executable).command").path)
        let script = """
        #!/bin/zsh
        set -eu
        reel_login_path=$(/bin/zsh -lc 'print -r -- "$PATH"')
        export PATH="$reel_login_path:$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
        unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN ANTHROPIC_BASE_URL CLAUDE_CODE_USE_BEDROCK CLAUDE_CODE_USE_VERTEX CLAUDE_CODE_USE_FOUNDRY OPENAI_API_KEY OPENAI_BASE_URL CODEX_API_KEY CODEX_ACCESS_TOKEN OPENAI_FEDERATION_RULE_ID OPENAI_IDENTITY_TOKEN_FILE NODE_OPTIONS NODE_PATH
        if ! command -v \(executable) >/dev/null; then
          print 'Install \(executable) using the official instructions in Arya Assistant settings, then sign in again.'
          read '?Press Return to close.'
          exit 1
        fi
        \(command)
        print 'Return to Arya and refresh the agent status after signing in.'
        read '?Press Return to close.'
        """
        try Data(script.utf8).write(to: launcher, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: try folder.output(launcher.path).path)
        try Self.runInTerminal(try folder.output(launcher.path))
    }

    func restartBridge() async throws {
        guard task == nil, stoppingTask == nil else { throw Assistant.Failure.busy }
        if let url = URL(string: endpoint), url.scheme == "http",
           ["127.0.0.1", "localhost", "::1", "[::1]"].contains(url.host?.lowercased() ?? ""),
           let configuration = try? bridgeConfiguration(access: .userInitiated) {
            // A stale or older helper may be unreachable or lack this route. Never kill a PID.
            do { try await AgentBridge(configuration: configuration).shutdownLocalHelper() }
            catch AgentBridge.Failure.unavailable { /* The old helper has already stopped. */ }
            catch AgentBridge.Failure.unauthorized { /* Its token rotated; pair a new helper securely. */ }
            catch AgentBridge.Failure.remote(let message) where message == "Route not found" { /* Older helper. */ }
        }
        try Task.checkCancellation()
        try launchBridge()
    }

    func launchBridge() throws {
        guard task == nil, stoppingTask == nil else { throw Assistant.Failure.busy }
        let runtime = try validatedBundledNode()
        let (folder, directory) = try installAgentHelper(runtime: runtime)
        var bytes = [UInt8](repeating: 0, count: 32)
        guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else { throw ReelBackend.APIError("The agent pairing nonce could not be created.") }
        let nonce = bytes.map { String(format: "%02x", $0) }.joined()
        let nonceFile = try folder.output(directory.appendingPathComponent(".pairing-nonce").path)
        try Data(nonce.utf8).write(to: nonceFile, options: .atomic)
        try FileManager.default.setAttributes([.posixPermissions: 0o600], ofItemAtPath: try folder.output(nonceFile.path).path)
        connectionGeneration = UUID(); pendingPair = (nonce, Date().addingTimeInterval(120))
        accountStatusVerified = false; configured = false; reason = "Connecting the helper. Keep its Terminal window open."
        let command = try folder.output(directory.appendingPathComponent("Reel Agent Bridge.command").path)
        do { try Self.runInTerminal(command) } catch { pendingPair = nil; throw error }
    }
    #endif

    #if os(macOS)
    private func readAndRemovePairingHandshake(nonce: String) -> (port: Int, token: String)? {
        guard nonce.count == 64, nonce.allSatisfy({ ("a"..."f").contains($0) || ("0"..."9").contains($0) }),
              let (folder, directory) = try? prepareAgentDirectory(),
              let target = try? folder.output(directory.appendingPathComponent(".pairing-handshake-\(nonce).json").path) else { return nil }
        var dirStat = stat()
        guard Darwin.lstat(directory.path, &dirStat) == 0,
              dirStat.st_mode & S_IFMT == S_IFDIR,
              dirStat.st_uid == Darwin.getuid(),
              (dirStat.st_mode & 0o077) == 0 else { return nil }
        let fd = Darwin.open(target.path, O_RDONLY | O_NOFOLLOW | O_CLOEXEC)
        guard fd >= 0 else { return nil }
        defer {
            Darwin.close(fd)
            _ = Darwin.unlink(target.path)
        }
        var fileStat = stat()
        guard Darwin.fstat(fd, &fileStat) == 0,
              fileStat.st_mode & S_IFMT == S_IFREG,
              fileStat.st_nlink == 1,
              fileStat.st_uid == Darwin.getuid(),
              (fileStat.st_mode & 0o077) == 0,
              fileStat.st_size > 0, fileStat.st_size <= 4096 else { return nil }
        var bytes = Data(count: Int(fileStat.st_size))
        var total = 0
        let readOK = bytes.withUnsafeMutableBytes { buffer -> Bool in
            while total < buffer.count {
                let n = Darwin.read(fd, buffer.baseAddress!.advanced(by: total), buffer.count - total)
                if n < 0 { if errno == EINTR { continue }; return false }
                if n == 0 { break }
                total += n
            }
            return total == buffer.count
        }
        guard readOK,
              let text = String(data: bytes, encoding: .utf8),
              let fields = try? JSON.parse(text) as? [String: Any],
              fields["nonce"] as? String == nonce,
              let portNumber = fields["port"] as? NSNumber,
              CFGetTypeID(portNumber) != CFBooleanGetTypeID(),
              let port = Int(exactly: portNumber.doubleValue), (1024...65535).contains(port),
              let token = fields["token"] as? String, !token.isEmpty else { return nil }
        return (port, token)
    }
    #endif

    func acceptPairingURL(_ url: URL) -> Bool {
        guard url.scheme == "reelagent", url.host == "connect", url.path.isEmpty,
              let parts = URLComponents(url: url, resolvingAgainstBaseURL: false),
              parts.fragment == nil, parts.user == nil, parts.password == nil, parts.port == nil,
              let items = parts.queryItems,
              items.filter({ $0.name == "nonce" }).count == 1,
              let nonce = items.first(where: { $0.name == "nonce" })?.value,
              let pendingPair, pendingPair.expires > Date(), pendingPair.nonce == nonce else { return false }
        let resolved: (port: Int, token: String)
        if items.count == 1 {
            #if os(macOS)
            guard let handshake = readAndRemovePairingHandshake(nonce: nonce) else { return false }
            resolved = handshake
            #else
            return false
            #endif
        } else if items.count == 3,
                  items.filter({ $0.name == "port" }).count == 1, items.filter({ $0.name == "token" }).count == 1,
                  let port = items.first(where: { $0.name == "port" })?.value.flatMap(Int.init), (1024...65535).contains(port),
                  let token = items.first(where: { $0.name == "token" })?.value, !token.isEmpty {
            resolved = (port, token)
        } else {
            return false
        }
        self.pendingPair = nil
        let generation = connectionGeneration
        Task {
            guard connectionGeneration == generation else { return }
            do { try await connectBridge(endpoint: "http://127.0.0.1:\(resolved.port)", token: resolved.token, expectedGeneration: generation); session?.nativeEditor.panel = .assistant }
            catch is CancellationError {}
            catch { session?.error = error.localizedDescription }
        }
        return true
    }

    #if os(macOS)
    private func probePassiveCredentials() {
        do {
            cachedAPIConfigured = try AssistantCredential.readOptional(access: .passive) != nil
            apiKeyAccessError = nil
        } catch {
            cachedAPIConfigured = false
            apiKeyAccessError = error.localizedDescription
        }
        if !endpoint.isEmpty {
            do {
                _ = try BridgeCredential.readOptional(access: .passive)
                bridgeTokenAccessError = nil
            } catch {
                bridgeTokenAccessError = error.localizedDescription
            }
        } else {
            bridgeTokenAccessError = nil
        }
    }

    func checkSavedConnection() async {
        #if DEBUG
        if fixtureMode { return }
        #endif
        guard task == nil, stoppingTask == nil, !checking, !Task.isCancelled else { return }
        guard credentialRecoveryKeys.isEmpty else { refreshConfiguration(); return }
        if credentialRoute == .chatgpt {
            await NativeChatGPTAccount.shared.load(userInitiated: true)
            refreshConfiguration(); publish()
        } else if provider == "anthropic" && routingMode == "manual" {
            do {
                cachedAPIConfigured = try AssistantCredential.readOptional(access: .userInitiated) != nil
                apiKeyAccessError = nil
                configured = cachedAPIConfigured
                reason = configured ? "Claude uses your saved Anthropic API key. Review sharing permission before sending." : "No saved Anthropic API key was found. Add one in Assistant settings."
            } catch {
                cachedAPIConfigured = false; configured = false
                apiKeyAccessError = error.localizedDescription
                reason = "The saved API key could not be read. Retry the saved key check. " + error.localizedDescription
            }
            publish()
        } else { await refreshStatus(refresh: true, access: .userInitiated) }
    }
    #endif

    func refreshStatus(refresh: Bool = false, access: NativeCredentialReadAccess = .passive) async {
        #if DEBUG
        if fixtureMode { return }
        #endif
        #if os(macOS)
        guard !checking else { return }
        #endif
        if endpoint.isEmpty { refreshConfiguration(); return }
        let id = UUID(), generation = connectionGeneration; statusID = id; checking = true
        defer { if statusID == id { checking = false } }
        do {
            let status = try await AgentBridge(configuration: bridgeConfiguration(access: access)).status(refresh: refresh)
            guard statusID == id, connectionGeneration == generation, !Task.isCancelled else { return }
            acceptStatus(status)
        } catch {
            guard statusID == id, connectionGeneration == generation, !Task.isCancelled else { return }
            accountStatusVerified = false; sharingConsentVersion = 0; routingSupported = false; providers = []; catalogs = []
            if credentialRoute != .bridge { refreshConfiguration() }
            else {
                configured = false
                reason = "Account check unavailable. Retry the check. " + error.localizedDescription
            }
        }
    }

    private func bridgeConfiguration(access: NativeCredentialReadAccess = .passive) throws -> AgentBridge.Configuration {
        guard let url = URL(string: endpoint) else { throw AgentBridge.Failure.unavailable }
        let token = try BridgeCredential.read(access: access)
        #if os(macOS)
        bridgeTokenAccessError = nil
        #endif
        return try AgentBridge.Configuration(endpoint: url, token: token)
    }

    private func acceptStatus(_ status: JSON) {
        let fields = (try? JSON.parse(status.text) as? [String: Any]) ?? [:]
        accountStatusVerified = true
        sharingConsentVersion = JSON(any: fields["sharingConsentVersion"]) == .int(1) ? 1 : 0
        sharingCompanion = fields.string("sharingCompanion")
        localCompanion = fields.string("localCompanion")
        providers = fields.objects("providers")
        catalogs = fields.objects("catalogs")
        routingSupported = fields.flag("routingSupported")
        if !credentialRecoveryKeys.isEmpty { refreshConfiguration(); publish(); return }
        let selected = providers.first { $0.string("id") == provider }
        if routingMode == "auto" {
            configured = routingSupported && !autoModels.isEmpty
            reason = configured ? "Auto can choose from \(autoModels.count) connected subscription models. The selected model and reason appear with each request. Usage and pricing remain provider-reported." : "Connect a supported account and refresh its available models to use Auto."
        } else if provider == "anthropic" || provider == "chatgpt" { refreshConfiguration() }
        else {
            configured = selected?.flag("installed") == true && (selected?.flag("authenticated") == true || provider == "custom" && selected?.flag("adapterManaged") == true) && selected?["available"] as? Bool == true && selected?["adapterSupported"] as? Bool == true
            reason = configured ? "\(providerName) uses your signed-in agent account through the paired bridge. Undo the whole run in one step before making further edits." : selected?.string("reason", "Check your \(providerName) account on the Mac running your bridge.") ?? "The paired bridge does not offer \(providerName)."
            if let issue = manualReadinessReason { configured = false; reason = issue }
        }
        publish()
    }

    func removeAPIKey() throws {
        guard task == nil, stoppingTask == nil else { throw Assistant.Failure.busy }
        try AssistantCredential.remove()
        #if os(macOS)
        cachedAPIConfigured = false
        apiKeyAccessError = nil
        #endif
        activeRunCredential = nil; activeRunAPISecret = nil
        credentialRecoveryKeys.remove("api")
        persistCredentialRecovery()
        connectionGeneration = UUID(); pendingPair = nil
        client = nil
        refreshConfiguration()
    }

    func cancel() {
        guard stoppingTask == nil else { return }
        let wasWorking = activeID != nil
        // A stopped run never reaches recordRunChange, so Stop measures its edits itself below.
        let stoppedRun = activeID, stoppedBackend = session?.backend
        lastRunEdited = nil
        let runningTask = task
        let jobs = activeJobs
        activeJobs.removeAll()
        runningTask?.cancel()
        task = nil; activeID = nil; client = nil; clientID = nil; chatgptClient = nil; chatgptClientKey = nil
        activeRunCredential = nil; activeRunAPISecret = nil
        localDiagnostic = nil
        guard wasWorking || !jobs.isEmpty else {
            state = "idle"; progress = ""; partialReply = ""; startedAt = nil; finishedAt = nil
            publish(); return
        }
        state = "cancelling"; progress = "Waiting for the agent and its processing to stop"
        let id = UUID(); stopID = id; stopHadFailure = false
        publish()
        stoppingTask = Task { [weak self] in
            var failed = false
            for (jobID, backend) in jobs {
                do { _ = try await backend.handle(method: "POST", path: "/api/jobs/cancel", body: JSON.object([("id", .string(jobID))]).text) }
                catch { failed = true }
            }
            // AgentBridge.run awaits its independently owned remote cancel before returning.
            await runningTask?.value
            guard let self, self.stopID == id else { return }
            if let stoppedRun, self.previewRunID == stoppedRun { self.previewRunID = nil }
            if let stoppedRun, let backend = stoppedBackend, let baseline = self.runBaseline, baseline.id == stoppedRun {
                self.runBaseline = nil
                let version = await backend.currentVersion()
                guard self.stopID == id else { return }
                if self.session?.backend === backend {
                    self.lastRunEdited = version > baseline.version
                    if version > baseline.version, let after = await backend.currentProject(), after != baseline.project {
                        let owners = await backend.commitOwners(after: baseline.version)
                        let moves = await backend.historyMoves(after: baseline.version) ?? []
                        if self.stopID == id, self.session?.backend === backend {
                            self.lastChange = NativeAssistantChange(
                                backend: ObjectIdentifier(backend),
                                kind: moves.isEmpty ? "request" : "history",
                                before: baseline.project,
                                after: after,
                                afterVersion: version,
                                edits: version - baseline.version,
                                safe: owners?.allSatisfy { ["agent", "claude"].contains($0) } ?? false,
                                moves: moves
                            )
                        }
                    }
                }
            }
            self.lastStopResult = (id, !failed && !self.stopHadFailure)
            self.stoppingTask = nil; self.stopID = nil
            if self.state == "cancelling" {
                self.state = failed || self.stopHadFailure ? "error" : "cancelled"
                self.progress = failed || self.stopHadFailure ? "Some processing could not confirm cancellation. Review the jobs before continuing." : ""
                self.finishedAt = Date()
            }
            self.publish()
        }
    }

    private func cancelOwnedJobs() {
        for (id, backend) in activeJobs {
            Task { _ = try? await backend.handle(method: "POST", path: "/api/jobs/cancel", body: JSON.object([("id", .string(id))]).text) }
        }
        activeJobs.removeAll()
    }

    /// Call when a project closes so a previous conversation cannot edit the next project.
    func reset() {
        sharingReview = nil
        applyGeneration = UUID()
        cancelApplyProposal()
        cancel()
        state = stoppingTask == nil ? "idle" : "cancelling"
        startedAt = nil; updatedAt = nil; finishedAt = nil
        client = nil; chatgptClient = nil; chatgptClientKey = nil
        activeRunCredential = nil; activeRunAPISecret = nil
        chat = []; historyBackend = nil
        chatHistoryStatus = .object([("restored", 0), ("warning", .null), ("savingAvailable", false)])
        outcome = ""; route = [:]
        toolOutcomes = AssistantToolOutcomes()
        clearPreviewState()
        publish()
    }

    /// Starts a fresh live conversation and clears in-memory provider history for direct API routes.
    func startNewDirectChat() {
        guard !isWorking, stoppingTask == nil else { return }
        let existingClient = client
        let existingChatGPT = chatgptClient
        client = nil; clientID = nil; chatgptClient = nil; chatgptClientKey = nil
        activeRunCredential = nil; activeRunAPISecret = nil
        if let existingClient { Task { await existingClient.reset() } }
        if let existingChatGPT { Task { await existingChatGPT.reset() } }
        chat = []
        partialReply = ""; progress = ""; outcome = ""; route = [:]; localDiagnostic = nil
        startedAt = nil; updatedAt = nil; finishedAt = nil
        if state != "idle" { state = "idle" }
        publish()
    }

    /// Restore display rows only; active cancellation, routing and grants remain owned by the controller.
    func restoreHistory(from backend: ReelBackend) async {
        do {
            let snapshot = try await backend.assistantHistorySnapshot()
            guard session?.backend === backend, activeID == nil, chat.isEmpty,
                  let fields = try JSON.parse(snapshot.text) as? [String: Any], let rows = fields["messages"] as? [Any] else { return }
            chat = rows.suffix(NativeAssistantChatHistory.maximumDisplayedMessages).map { JSON(any: $0) }
            chatHistoryStatus = JSON(any: fields["status"])
            historyBackend = backend
            publish()
        } catch {
            guard session?.backend === backend else { return }
            historyBackend = backend
            chatHistoryStatus = .object([("restored", 0), ("warning", "Project chat history is unavailable. Messages remain visible for this session."), ("savingAvailable", false)])
            publish()
        }
    }

    func handle(method: String, path: String, body: String?) async throws -> JSON? {
        let components = URLComponents(string: path), route = components?.path ?? path
        if method == "GET", route == "/api/assistant/status" {
            let refresh = components?.queryItems?.contains { $0.name == "refresh" && $0.value == "1" } == true
            await refreshStatus(refresh: refresh); return snapshot
        }
        if method == "GET", route == "/api/assistant/sharing" {
            return sharingPayload(try reviewSharing())
        }
        guard method == "POST" else { return nil }
        if route.hasPrefix("/api/assistant/chatgpt/") { return try await handleChatGPT(route, body: body) }
        let routes = ["/api/assistant/sharing/grant", "/api/assistant/sharing/revoke", "/api/assistant/config", "/api/assistant/send", "/api/assistant/cancel", "/api/assistant/reset", "/api/bridge/send"]
        guard routes.contains(route) else { return nil }
        let b = (try JSON.parse(body ?? "{}") as? [String: Any]) ?? [:]
        switch route {
        case "/api/assistant/sharing/grant":
            guard let id = UUID(uuidString: b.string("reviewID")), let sharing = b["sharing"] else { throw Assistant.Failure.sharingRequired }
            try allowSharing(reviewID: id, envelope: JSON(any: sharing)); return sharingPayload(try currentSharingReview(access: .userInitiated))
        case "/api/assistant/sharing/revoke":
            revokeSharing()
            let ownedStop = stoppingTask, ownedStopID = stopID
            await ownedStop?.value
            let unconfirmed = ownedStopID.map { lastStopResult?.id != $0 || lastStopResult?.confirmed != true } ?? false
            return .object([("version", .int(1)), ("approved", false), ("revoked", true), ("stopUnconfirmed", .bool(unconfirmed))])
        case "/api/assistant/config":
            try await configure(b)
            return snapshot
        case "/api/assistant/cancel": cancel(); return .object([("ok", true)])
        case "/api/assistant/reset":
            reset()
            if let backend = session?.backend { await restoreHistory(from: backend) }
            return .object([("ok", true)])
        default:
            guard let text = b["text"] as? String else { throw Assistant.Failure.invalidPrompt }
            let inputKind: String?
            if let supplied = b["inputKind"] {
                guard let value = supplied as? String, ["prompt", "script", "screenplay"].contains(value) else { throw Assistant.Failure.invalidPrompt }
                inputKind = value
            } else { inputKind = nil }
            try send(text, refs: b["refs"], inputKind: inputKind)
            return .object([("queued", true)])
        }
    }

    /// The editor's Sign in with ChatGPT routes. Responses carry account state, never tokens or the
    /// sign-in URL, which holds the account hints and opens only in the system browser.
    private func handleChatGPT(_ route: String, body: String?) async throws -> JSON? {
        guard ["/api/assistant/chatgpt/sign-in", "/api/assistant/chatgpt/cancel", "/api/assistant/chatgpt/sign-out", "/api/assistant/chatgpt/welcome"].contains(route) else { return nil }
        guard NativeChatGPT.supported else { throw ReelBackend.APIError(NativeChatGPT.unavailable) }
        guard (body ?? "").utf8.count <= 4096, let b = (try JSON.parse(body?.isEmpty == false ? body! : "{}")) as? [String: Any] else { throw ReelBackend.APIError("The ChatGPT request could not be read.") }
        let account = NativeChatGPTAccount.shared
        let saved = Set(account.status.accounts.map(\.id))
        func savedAccount(_ value: Any?) throws -> String? {
            guard let value else { return nil }
            guard let id = value as? String, saved.contains(id) else { throw ReelBackend.APIError("That ChatGPT account is no longer saved.") }
            return id
        }
        switch route {
        case "/api/assistant/chatgpt/sign-in":
            guard b.keys.allSatisfy({ ["account", "newAccount", "enablePlan"].contains($0) }),
                  ["newAccount", "enablePlan"].allSatisfy({ b[$0] == nil || b[$0] is Bool }) else { throw ReelBackend.APIError("ChatGPT sign-in accepts only a saved account, newAccount and enablePlan.") }
            let selected = try savedAccount(b["account"])
            guard task == nil, stoppingTask == nil else { throw ReelBackend.APIError("Cancel or finish the current assistant request before changing ChatGPT accounts.") }
            let opened = try await account.signIn(account: selected, newAccount: b["newAccount"] as? Bool == true, enablePlan: b["enablePlan"] as? Bool == true)
            await account.sync()
            return .object([("started", true), ("opened", .bool(opened)), ("chatgpt", account.status.json)])
        case "/api/assistant/chatgpt/cancel":
            let cancelled = await account.service.cancelSignIn()
            await account.sync()
            return .object([("cancelled", .bool(cancelled)), ("chatgpt", account.status.json)])
        case "/api/assistant/chatgpt/sign-out":
            guard b.keys.allSatisfy({ $0 == "account" }) else { throw ReelBackend.APIError("Sign-out accepts only a saved ChatGPT account.") }
            let selected = try savedAccount(b["account"])
            let result = await signOutChatGPT(account: selected)
            return .object([("signedOut", .bool(result.signedOut)), ("revocationConfirmed", .bool(result.revocationConfirmed)), ("email", .string(result.email)), ("chatgpt", account.status.json)])
        default:
            try await account.service.acknowledgeWelcome()
            await account.sync()
            return .object([("chatgpt", account.status.json)])
        }
    }

    /// Stops requests that use the ChatGPT sign-in before its tokens are revoked.
    func signOutChatGPT(account selected: String? = nil) async -> (signedOut: Bool, revocationConfirmed: Bool, email: String) {
        let hub = NativeChatGPTAccount.shared
        let target = selected ?? hub.status.active
        let email = hub.status.accounts.first { $0.id == target }?.email ?? ""
        if provider == "chatgpt", task != nil || stoppingTask != nil {
            cancel()
            await stoppingTask?.value
        }
        chatgptClient = nil; chatgptClientKey = nil
        let result = await hub.signOut(account: selected)
        refreshConfiguration(); publish()
        return (result.signedOut, result.revocationConfirmed, email)
    }

    /// Validate the prospective companion and choices before committing any credentials or preferences.
    private func configure(_ b: [String: Any]) async throws {
        guard task == nil, stoppingTask == nil else { throw Assistant.Failure.busy }
        let generation = connectionGeneration
        for key in ["provider", "model", "agent", "mode", "effort", "endpoint", "token", "apiKey", "priority"] {
            guard b[key] == nil || b[key] is String else { throw AgentBridge.Failure.invalidConfiguration }
        }
        for key in ["allowAdditionalSpend", "allowAPIBilling", "removeKey", "catalogBound"] {
            guard b[key] == nil || b[key] is Bool else { throw AgentBridge.Failure.invalidConfiguration }
        }
        let nextProvider = b["provider"] as? String ?? provider
        guard ["claude-code", "codex", "antigravity", "gemini-cli", "custom", "anthropic"].contains(nextProvider) || nextProvider == "chatgpt" && NativeChatGPT.supported else { throw AgentBridge.Failure.invalidConfiguration }
        var nextModel = (b["model"] as? String ?? (nextProvider == provider ? model : UserDefaults.standard.string(forKey: "assistant.model.\(nextProvider)") ?? (nextProvider == "anthropic" ? Assistant.Configuration().model : ""))).trimmingCharacters(in: .whitespacesAndNewlines)
        if nextProvider == "chatgpt" {
            // The exact model is required. An empty choice takes the first model OpenAI lists.
            if nextModel.isEmpty { nextModel = NativeChatGPTAccount.shared.models.first?.slug ?? "" }
            guard nextModel.isEmpty || ChatGPTAccountService.validSlug(nextModel) else { throw Assistant.Failure.invalidModel }
            guard (b["mode"] as? String ?? "manual") == "manual", (b["effort"] as? String ?? "").isEmpty, b["catalogBound"] as? Bool != true else {
                throw ReelBackend.APIError("ChatGPT plan models are Manual only. Choose the model directly.")
            }
        }
        let nextAgent = (b["agent"] as? String ?? (nextProvider == provider ? agent : "")).trimmingCharacters(in: .whitespacesAndNewlines)
        let chosenEffort = b["effort"] as? String ?? ""
        for value in [nextModel, nextAgent, chosenEffort] {
            guard value.count <= 128, !value.contains("\n"), !value.contains("\r"), !value.contains("\0") else { throw Assistant.Failure.invalidModel }
        }
        guard nextProvider != "anthropic" || !nextModel.isEmpty else { throw Assistant.Failure.invalidModel }
        guard nextProvider == "claude-code" || nextAgent.isEmpty else { throw AgentBridge.Failure.invalidConfiguration }
        let mode = b["mode"] as? String ?? (nextProvider == "chatgpt" ? "manual" : routingMode)
        let nextPriority = b["priority"] as? String ?? routingPriority
        guard ["manual", "auto"].contains(mode), b["allowAdditionalSpend"] as? Bool != true, b["allowAPIBilling"] as? Bool != true,
              NativeAssistantRoutingPolicy.priorities.contains(nextPriority) else { throw ReelBackend.APIError("Choose Balanced, Speed or Quality routing. Native Auto does not enable API billing or additional-credit routing.") }
        let bound = b["catalogBound"] as? Bool ?? (nextProvider == provider && b["model"] == nil ? catalogBound : false)
        var enabled: Set<String>?
        if let supplied = b["enabledModels"] {
            guard let items = supplied as? [[String: Any]], items.count <= 256 else { throw AgentBridge.Failure.invalidConfiguration }
            var keys = Set<String>()
            for item in items {
                guard let provider = item["provider"] as? String, ["claude-code", "codex"].contains(provider),
                      let model = item["model"] as? String, !model.isEmpty, model.count <= 128,
                      !model.contains("\n"), !model.contains("\r"), !model.contains("\0") else { throw Assistant.Failure.invalidModel }
                keys.insert(provider + ":" + model)
            }
            enabled = keys
        }
        let apiKey = (b["apiKey"] as? String)?.trimmingCharacters(in: .whitespacesAndNewlines)
        let removeKey = b["removeKey"] as? Bool == true
        guard !(removeKey && apiKey != nil) else { throw AgentBridge.Failure.invalidConfiguration }
        if let apiKey {
            guard !apiKey.isEmpty, apiKey.count <= 512, apiKey.rangeOfCharacter(from: .whitespacesAndNewlines) == nil else { throw Assistant.Failure.unconfigured }
        }
        var stagedStatus: JSON?
        var stagedToken: String?
        var stagedAddress: String?
        if let value = b["endpoint"] as? String {
            let address = value.trimmingCharacters(in: .whitespacesAndNewlines)
            let url = try validatedBridgeAddress(address)
            let token = b["token"] as? String
            let secret: String
            if let token, !token.isEmpty { secret = token }
            else if address == endpoint { secret = try BridgeCredential.read(access: .userInitiated) }
            else { secret = "" }
            let configuration = try AgentBridge.Configuration(endpoint: url, token: secret)
            stagedStatus = try await AgentBridge(configuration: configuration).status(refresh: true)
            stagedAddress = address; stagedToken = secret
        } else if b["token"] != nil { throw AgentBridge.Failure.invalidConfiguration }
        try Task.checkCancellation()
        guard connectionGeneration == generation else { throw CancellationError() }
        guard task == nil, stoppingTask == nil else { throw Assistant.Failure.busy }
        let fields = stagedStatus.flatMap { try? JSON.parse($0.text) as? [String: Any] }
        let stagedProviders = fields?.objects("providers") ?? providers
        let stagedCatalogs = fields?.objects("catalogs") ?? catalogs
        let supported = fields?.flag("routingSupported") ?? routingSupported
        let options = Self.availableModels(providers: stagedProviders, catalogs: stagedCatalogs, verified: stagedStatus != nil || accountStatusVerified)
        let allowedKeys = enabled ?? enabledModelKeys
        let pool = NativeAssistantRoutingPolicy.eligibleAutoModels(options, agent: nextAgent)
            .filter { allowedKeys?.contains(Self.modelKey($0)) ?? true }
        guard mode != "auto" || supported && !pool.isEmpty else { throw ReelBackend.APIError("Connect a supported account and refresh its models before using Auto.") }
        let selected = options.first { $0.string("provider") == nextProvider && ($0.string("id") == nextModel || nextModel.isEmpty && $0.flag("isDefault")) }
        guard !bound || selected != nil else { throw ReelBackend.APIError("The selected account model is unavailable. Refresh models and choose again.") }
        guard chosenEffort.isEmpty || (selected?["reasoningEfforts"] as? [String] ?? []).contains(chosenEffort) else { throw ReelBackend.APIError("Choose a reasoning effort advertised by this account model.") }
        if nextProvider == "custom", !nextModel.isEmpty {
            guard stagedProviders.first(where: { $0.string("id") == "custom" })?["modelSelectionSupported"] as? Bool == true else { throw ReelBackend.APIError("This custom agent cannot accept an exact model. Configure a model argument binding on the companion or use its default.") }
        }
        var updates: [AssistantCredentialTransaction.Update] = []
        if apiKey != nil || removeKey { updates.append(.init(key: "api", value: apiKey)) }
        if let stagedToken { updates.append(.init(key: "bridge", value: stagedToken)) }
        do {
            try AssistantCredentialTransaction.commit(updates, read: { key in
                try key == "api" ? AssistantCredential.readOptional(access: .userInitiated) : BridgeCredential.readOptional(access: .userInitiated)
            }, write: { key, value in
                if key == "api" { if let value { try AssistantCredential.store(value) } else { try AssistantCredential.remove() } }
                else { if let value { try BridgeCredential.store(value) } else { try BridgeCredential.remove() } }
            })
        } catch AssistantCredentialTransaction.Failure.rollbackFailed {
            credentialRecoveryKeys.formUnion(updates.map(\.key))
            persistCredentialRecovery()
            configured = false; reason = AssistantCredentialTransaction.Failure.rollbackFailed.localizedDescription
            throw AssistantCredentialTransaction.Failure.rollbackFailed
        }
        #if os(macOS)
        if apiKey != nil { cachedAPIConfigured = true; apiKeyAccessError = nil }
        else if removeKey { cachedAPIConfigured = false; apiKeyAccessError = nil }
        if stagedToken != nil { bridgeTokenAccessError = nil }
        #endif
        activeRunCredential = nil; activeRunAPISecret = nil
        // No suspension points or throwing operations remain after credential commit.
        credentialRecoveryKeys.subtract(updates.map(\.key))
        persistCredentialRecovery()
        connectionGeneration = UUID(); pendingPair = nil; statusID = UUID(); checking = false
        provider = nextProvider; model = nextModel; agent = nextAgent; effort = chosenEffort; catalogBound = bound; routingMode = mode; routingPriority = nextPriority
        UserDefaults.standard.set(provider, forKey: Self.providerPreference)
        UserDefaults.standard.set(model, forKey: "assistant.model.\(provider)")
        UserDefaults.standard.set(agent, forKey: "assistant.agent.\(provider)")
        UserDefaults.standard.set(effort, forKey: "assistant.effort.\(provider)")
        UserDefaults.standard.set(bound, forKey: "assistant.catalogBound.\(provider)")
        UserDefaults.standard.set(mode, forKey: "assistant.routing.mode")
        UserDefaults.standard.set(nextPriority, forKey: "assistant.routing.priority")
        if provider == "anthropic" { UserDefaults.standard.set(model, forKey: Self.modelPreference) }
        if let enabled { enabledModelKeys = enabled; UserDefaults.standard.set(Array(enabled).sorted(), forKey: "assistant.routing.models") }
        if let stagedAddress { UserDefaults.standard.set(stagedAddress, forKey: Self.endpointPreference) }
        client = nil; chatgptClient = nil; chatgptClientKey = nil
        if let stagedStatus { acceptStatus(stagedStatus) } else { refreshConfiguration(); publish() }
    }

    private func validatedBridgeAddress(_ address: String) throws -> URL {
        guard let url = URL(string: address) else { throw AgentBridge.Failure.invalidConfiguration }
        #if os(iOS)
        let offer = try CompanionPairingOffer(endpoint: address)
        guard let canonical = URL(string: offer.endpoint) else { throw AgentBridge.Failure.invalidConfiguration }
        return canonical
        #else
        return url
        #endif
    }

    private static func canonicalProjectIdentity(_ root: URL) -> String {
        root.resolvingSymlinksInPath().standardizedFileURL.path
    }

    #if os(macOS)
    private func unlockCredentialForExplicitAction() {
        if credentialRoute == .api && !cachedAPIConfigured {
            do {
                let value = try AssistantCredential.readOptional(access: .userInitiated)
                cachedAPIConfigured = value != nil
                apiKeyAccessError = nil
            } catch {
                cachedAPIConfigured = false
                apiKeyAccessError = error.localizedDescription
            }
        }
    }
    #endif

    private func currentSharingReview(access: NativeCredentialReadAccess = .passive) throws -> SharingReview {
        guard configured else { throw ReelBackend.APIError(reason) }
        guard let backend = session?.backend else { throw ReelBackend.APIError("Open a project before reviewing AI sharing.") }
        let scope: AssistantSharingScope, secret: String
        if credentialRoute == .chatgpt {
            guard let identity = Self.chatgptIdentity() else { throw ReelBackend.APIError(reason) }
            guard ChatGPTAccountService.validSlug(model) else { throw ReelBackend.APIError("Choose a ChatGPT model in Assistant settings.") }
            secret = identity
            scope = try .init(models: [.init(provider: "chatgpt", model: model)], companion: NativeChatGPT.companion)
        } else if provider == "anthropic" && routingMode == "manual" {
            secret = try AssistantCredential.read(access: access)
            scope = try .init(models: [.init(provider: provider, model: model)], companion: URL(string: "https://api.anthropic.com/")!)
        } else {
            guard sharingConsentVersion == 1 else { throw ReelBackend.APIError("Update the Arya companion, reconnect it, and retry the account check. This companion does not enforce AI sharing permission.") }
            let configuration = try bridgeConfiguration(access: access)
            guard AssistantSharingScope.validatesAdvertisedCompanion(configuration.endpoint, localCompanion: localCompanion, sharingCompanion: sharingCompanion) else { throw ReelBackend.APIError("The companion has not confirmed this exact sharing destination. Update and reconnect it. For a remote HTTPS connection, its operator must configure the exact public endpoint.") }
            secret = configuration.token
            let models: [AssistantSharingScope.Model]
            if routingMode == "auto" {
                models = autoModels.map { .init(provider: $0.string("provider"), model: $0.string("id")) }
                guard routingSupported, !models.isEmpty, models.allSatisfy({ !$0.model.isEmpty }) else { throw ReelBackend.APIError("Refresh the eligible Auto pool before reviewing AI sharing.") }
            } else {
                guard ["claude-code", "codex", "antigravity"].contains(provider), provider != "codex" || !model.isEmpty else { throw ReelBackend.APIError("Choose an available Claude Code, Codex or Google Antigravity model. Custom and unknown AI recipients cannot receive project data.") }
                let reviewedModel: String
                if model.isEmpty && (catalogBound || !effort.isEmpty) {
                    guard let exact = modelOptions.first(where: { $0.string("provider") == provider && $0.flag("isDefault") }) else { throw ReelBackend.APIError("Refresh the selected default model before reviewing AI sharing.") }
                    reviewedModel = exact.string("id")
                } else { reviewedModel = model }
                models = [.init(provider: provider, model: reviewedModel)]
            }
            scope = try .init(models: models, companion: configuration.endpoint)
        }
        let projectIdentity = Self.canonicalProjectIdentity(backend.folder.root)
        let identity = Self.sharingDigest(secret)
        let key = Self.sharingDigest(scope.canonicalText + "\n" + identity + "\n" + agent + "\n" + projectIdentity)
        return .init(id: UUID(), scope: scope, credentialIdentity: identity, credentialSecret: secret, grantKey: key, connection: connectionGeneration, project: ObjectIdentifier(backend), projectVersion: session?.nativeEditor.version ?? 0, projectName: session?.nativeEditor.project?.name ?? "Open project", agentName: agent)
    }

    /// The signed-in ChatGPT account and session, bound into sharing permission. It survives the
    /// hourly token refresh and changes on sign-in, account switch and sign-out.
    private static func chatgptIdentity() -> String? {
        guard NativeChatGPT.supported, let identity = NativeChatGPTAccount.shared.status.identity else { return nil }
        return "chatgpt-identity:" + identity
    }

    private static func sharingDigest(_ value: String) -> String {
        SHA256.hash(data: Data(value.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    @discardableResult func reviewSharing() throws -> SharingReview {
        #if os(macOS)
        unlockCredentialForExplicitAction()
        #endif
        refreshConfiguration()
        let review = try currentSharingReview(access: .userInitiated)
        sharingReview = review
        return review
    }

    private func sharingPayload(_ review: SharingReview) -> JSON {
        let approved = UserDefaults.standard.string(forKey: "assistant.sharing.grant.v1") == review.grantKey
        let host = URL(string: review.scope.companion)?.host?.lowercased() ?? ""
        let local = ["127.0.0.1", "localhost", "[::1]", "::1"].contains(host)
        let classDetails = [
            ("prompt", "Prompt", "Your request or imported script."),
            ("project_context", "Project context", "Project name, outline, timeline, playhead, selection, layer IDs and attached references."),
            ("project_content", "Project content", "The full open project, user-authored text, file names, paths and transcript content available to tools."),
            ("tool_results", "Tool results", "Project API results, transcripts, analysis and edits returned by tools."),
            ("rendered_frames", "Rendered frames", "Project or composition images requested by the assistant's tools."),
            ("reference_images", "Reference images", "Imported project reference images requested by its tools."),
            ("conversation_history", "Conversation history", "Prior messages and tool results retained for API follow-ups."),
        ]
        let disclosure: JSON = .object([
            ("purpose", "Let the assistant review and edit the open project. Tools can access the project beyond selected layers."),
            ("recipients", .array(review.scope.providers.map { id in .object([
                ("provider", .string(id)), ("name", .string(Self.providerName(id))),
                ("destination", .string(id == "chatgpt" ? NativeChatGPT.destination : id == "codex" ? "OpenAI's ChatGPT service" : id == "antigravity" ? "Google Antigravity and its selected model provider" : "Anthropic's Claude service")),
            ]) })),
            ("companion", .object([("endpoint", .string(review.scope.companion)), ("local", .bool(local)),
                                   ("description", .string(review.scope.providers == ["anthropic"] ? "Direct Anthropic API connection." : review.scope.providers == ["chatgpt"] ? "Direct OpenAI connection with your ChatGPT sign-in. No companion receives the data." : "This companion receives project data and forwards it to the approved agent. A remote operator also receives the data."))])),
            ("classes", .array(classDetails.map { .object([("id", .string($0.0)), ("label", .string($0.1)), ("description", .string($0.2))]) })),
            ("withdrawal", "Withdraw permission in Assistant settings to block further sends and request Stop. Data already received cannot be recalled; committed edits remain editable."),
        ])
        return .object([("version", .int(1)), ("approved", .bool(approved)), ("required", .bool(!approved)),
                        ("scope", review.scope.json), ("sharing", approved ? review.sharing : .null),
                        ("reviewID", .string(review.id.uuidString)), ("disclosure", disclosure), ("reason", "")])
    }

    func allowSharing(reviewID: UUID, envelope: JSON? = nil) throws {
        guard task == nil, stoppingTask == nil else { throw Assistant.Failure.busy }
        guard let review = sharingReview, review.id == reviewID else { throw Assistant.Failure.sharingRequired }
        refreshConfiguration()
        let current = try currentSharingReview(access: .userInitiated)
        guard review.grantKey == current.grantKey, review.connection == current.connection, review.project == current.project, review.projectVersion == current.projectVersion,
              envelope.map({ current.scope.matchesEnvelope($0) }) ?? true else {
            sharingReview = nil
            throw ReelBackend.APIError("The project, recipients or connection changed. Review AI sharing again. Your draft is still here.")
        }
        sharingGeneration = UUID()
        UserDefaults.standard.set(current.grantKey, forKey: "assistant.sharing.grant.v1")
        hasSavedSharingPermission = true
        client = nil; clientID = nil; clientSharingKey = nil; chatgptClient = nil; chatgptClientKey = nil
        activeRunCredential = nil; activeRunAPISecret = nil
        sharingReview = nil; publish()
    }

    func declineSharing(reviewID: UUID) {
        if sharingReview?.id == reviewID { sharingReview = nil }
    }

    func revokeSharing() {
        // Invalidate permission before cancellation can await remote cleanup.
        sharingGeneration = UUID()
        UserDefaults.standard.removeObject(forKey: "assistant.sharing.grant.v1")
        hasSavedSharingPermission = false; sharingReview = nil; clientSharingKey = nil
        cancel()
        client = nil; clientID = nil; chatgptClient = nil; chatgptClientKey = nil
        activeRunCredential = nil; activeRunAPISecret = nil
        publish()
    }

    private func requireSharing(_ review: SharingReview) throws {
        guard UserDefaults.standard.string(forKey: "assistant.sharing.grant.v1") == review.grantKey else {
            sharingReview = review
            throw Assistant.Failure.sharingRequired
        }
    }

    private func currentRunAPIKey() throws -> String {
        if let activeRunAPISecret, !activeRunAPISecret.isEmpty { return activeRunAPISecret }
        return try AssistantCredential.read(access: .userInitiated)
    }

    private func authorizeSharing(key: String, credentialIdentity: String, route: CredentialRoute, generation: UUID, connection: UUID, backend: ReelBackend, run: UUID) throws {
        try Task.checkCancellation()
        guard sharingGeneration == generation, connectionGeneration == connection, activeID == run,
              session?.backend === backend, UserDefaults.standard.string(forKey: "assistant.sharing.grant.v1") == key else { throw CancellationError() }
        let verifiedDigest: String
        switch route {
        case .chatgpt:
            guard let identity = Self.chatgptIdentity() else { throw CancellationError() }
            verifiedDigest = Self.sharingDigest(identity)
        case .api, .bridge:
            if let cached = activeRunCredential, cached.run == run, cached.route == route {
                verifiedDigest = cached.digest
            } else {
                guard let secret = try? (route == .api ? AssistantCredential.read(access: .passive) : BridgeCredential.read(access: .passive)) else { throw CancellationError() }
                verifiedDigest = Self.sharingDigest(secret)
            }
        }
        guard verifiedDigest == credentialIdentity else { throw CancellationError() }
    }

    func send(_ text: String, refs: Any? = nil, inputKind: String? = nil) throws {
        #if DEBUG
        if fixtureMode { throw ReelBackend.APIError("This is a debug fixture. Sending is off.") }
        #endif
        if let inputKind, !["prompt", "script", "screenplay"].contains(inputKind) { throw Assistant.Failure.invalidPrompt }
        #if os(macOS)
        unlockCredentialForExplicitAction()
        #endif
        refreshConfiguration()
        guard configured else { throw ReelBackend.APIError(reason) }
        guard task == nil, stoppingTask == nil else { throw Assistant.Failure.busy }
        guard applyingProposal.map({ $0.finished }) ?? true else { throw ReelBackend.APIError("Wait for the preview to finish applying before sending a new request.") }
        guard let session, let backend = session.backend else { throw ReelBackend.APIError("Open a project before sending the assistant a message.") }
        guard historyBackend === backend else { throw ReelBackend.APIError("Wait for this project’s chat history to load before sending.") }
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty, text.count <= inputCharacterLimit else { throw ReelBackend.APIError("Enter a message of at most \(inputCharacterLimit) characters.") }
        if let refs {
            guard JSONSerialization.isValidJSONObject(refs) else { throw ReelBackend.APIError("Source references must be JSON objects or arrays.") }
            let serialized = JSON(any: refs).text
            guard serialized.utf8.count <= NativeAssistantRoutingPolicy.referenceByteLimit else { throw ReelBackend.APIError("This source selection is too large. Select fewer layers before asking AI.") }
        }
        let sharing = try currentSharingReview(access: .userInitiated)
        try requireSharing(sharing)
        let permissionGeneration = sharingGeneration, connection = connectionGeneration
        let credentialRoute = self.credentialRoute
        let usingAPI = credentialRoute == .api
        let id = UUID()
        let authorize: Assistant.SharingAuthorization = { [weak self] in
            guard let self else { throw CancellationError() }
            try await self.authorizeSharing(key: sharing.grantKey, credentialIdentity: sharing.credentialIdentity, route: credentialRoute, generation: permissionGeneration, connection: connection, backend: backend, run: id)
        }
        if clientSharingKey != sharing.grantKey { client = nil; clientID = nil; chatgptClient = nil; chatgptClientKey = nil }
        clientSharingKey = sharing.grantKey
        let bridge: AgentBridge?
        if credentialRoute == .bridge {
            guard let url = URL(string: endpoint) else { throw AgentBridge.Failure.unavailable }
            bridge = AgentBridge(configuration: try AgentBridge.Configuration(endpoint: url, token: sharing.credentialSecret))
        } else { bridge = nil }
        if credentialRoute == .chatgpt {
            guard let accountIdentity = NativeChatGPTAccount.shared.status.identity else { throw ReelBackend.APIError(reason) }
            let key = accountIdentity + "\n" + sharing.scope.models[0].model + "\n" + sharing.grantKey
            if chatgptClient == nil || clientID == nil || chatgptClientKey != key {
                let generation = UUID()
                clientID = generation
                chatgptClientKey = key
                let service = NativeChatGPTAccount.shared.service
                chatgptClient = ChatGPTAssistant(configuration: .init(model: sharing.scope.models[0].model),
                    // Every turn asks for the account that started this conversation; a switch or sign-out ends it.
                    credential: { try await service.credential(expecting: accountIdentity) },
                    refreshCredential: { try await service.credential(expecting: accountIdentity, forceRefresh: true) },
                    tool: { [weak self] method, path, body in
                        guard let self else { throw CancellationError() }
                        return try await self.runTool(backend: backend, method: method, path: path, body: body)
                    }, still: { [weak self] options in
                        guard let self else { throw CancellationError() }
                        return try await self.capture(backend: backend, options: options)
                    }, diagnostics: { [weak self] error in
                        await self?.recordLocalDiagnostic(error, backend: backend, clientID: generation)
                    }, events: { [weak self] event in await self?.receive(event, clientID: generation) })
            }
        }
        if usingAPI, client == nil {
            let generation = UUID()
            clientID = generation
            client = Assistant(configuration: .init(model: model), apiKey: { [weak self] in
                guard let self else { throw CancellationError() }
                return try await self.currentRunAPIKey()
            }, tool: { [weak self] method, path, body in
                guard let self else { throw CancellationError() }
                return try await self.runTool(backend: backend, method: method, path: path, body: body)
            }, still: { [weak self] options in
                guard let self else { throw CancellationError() }
                return try await self.capture(backend: backend, options: options)
            }, diagnostics: { [weak self] error in
                await self?.recordLocalDiagnostic(error, backend: backend, clientID: generation)
            }, events: { [weak self] event in await self?.receive(event, clientID: generation) })
        }
        activeID = id
        activeRunCredential = (id, credentialRoute, sharing.credentialIdentity)
        activeRunAPISecret = usingAPI ? sharing.credentialSecret : nil
        lastRunEdited = nil
        outcome = ""
        route = [:]
        jobOutcomes = [:]
        toolOutcomes = AssistantToolOutcomes()
        let userMessage = append(role: "you", text: text, refs: refs, providerID: routingMode == "auto" ? nil : provider)
        state = "working"; partialReply = ""
        startedAt = Date(); updatedAt = startedAt; finishedAt = nil
        localDiagnostic = nil
        // Names what this request carries. Tool calls then say what is read next, such as a rendered frame.
        progress = NativeAskAryaSentChips.reading(refs)
        publish()
        let client = self.client, chatgptClient = credentialRoute == .chatgpt ? self.chatgptClient : nil
        let selectedProvider = provider, selectedModel = routingMode == "manual" ? sharing.scope.models[0].model : model, selectedAgent = agent, selectedMode = routingMode
        let bridgeProvider = selectedMode == "auto" ? (sharing.scope.models.first?.provider ?? "codex") : (selectedProvider == "anthropic" ? "codex" : selectedProvider)
        let bridgeModel: String? = selectedMode == "auto" ? nil : (selectedModel.isEmpty ? nil : selectedModel)
        var selectedRouting: JSON? = routingMode == "auto" || catalogBound || !effort.isEmpty ? .some(routingPreferences) : .none
        if let value = selectedRouting, var fields = try JSON.parse(value.text) as? [String: Any] {
            // Freeze current eligible recipients. A later catalog refresh cannot revive saved rows.
            if routingMode == "auto" {
                fields["provider"] = bridgeProvider
                fields["model"] = ""
                fields["enabledModels"] = sharing.scope.models.map { ["provider": $0.provider, "model": $0.model] }
            } else { fields["model"] = selectedModel }
            selectedRouting = JSON(any: fields)
        }
        let editor = session.nativeEditor
        let context = JSON.compact([("project", JSON.str(editor.project?.name)), ("version", .int(editor.version)),
                                    ("playhead", .number(editor.time)), ("composition", JSON.str(editor.composition)),
                                    ("selection", .array(editor.selectedIDs.sorted().map { .string($0) })),
                                    ("inputKind", .string(inputKind ?? editor.assistantInputKind)),
                                    ("refs", refs.map { JSON(any: $0) }), ("review", previewChanges ? .bool(true) : nil)])
        let preview = previewChanges
        previewRunID = preview ? id : nil
        let focusState = JSON.object([("selection", .array(editor.selectedIDs.sorted().map { .string($0) })), ("playhead", .number(editor.time)), ("openComp", JSON.str(editor.composition) ?? .null)])
        let eventGeneration = credentialRoute != .bridge ? clientID! : UUID()
        if credentialRoute == .bridge { clientID = eventGeneration }
        task = Task { [weak self] in
            do {
                try await self?.retain(userMessage, backend: backend, run: id)
                try Task.checkCancellation()
                guard self?.activeID == id, session.backend === backend else { throw CancellationError() }
                let initialVersion = await backend.currentVersion()
                // The outline's focus describes what the editor showed when the request was sent.
                _ = try? await backend.handle(method: "POST", path: "/api/ui-state", body: focusState.text)
                self?.runBaseline = (id, await backend.currentProject() ?? "", initialVersion)
                let reply: Assistant.Reply
                if let bridge {
                    reply = try await bridge.run(text, provider: bridgeProvider, model: bridgeModel, agent: selectedAgent.isEmpty ? nil : selectedAgent, routing: selectedRouting, sharing: sharing.scope, authorize: authorize, routed: { [weak self] value in
                        await self?.receiveRoute(value, clientID: eventGeneration)
                    }, context: context,
                        tool: { [weak self] method, path, body in
                            guard let self else { throw CancellationError() }; return try await self.runTool(backend: backend, method: method, path: path, body: body)
                        }, still: { [weak self] options in
                            guard let self else { throw CancellationError() }; return try await self.capture(backend: backend, options: options)
                        }, diagnostics: { [weak self] error in
                            await self?.recordLocalDiagnostic(error, backend: backend, clientID: eventGeneration)
                        }, events: { [weak self] event in await self?.receive(event, clientID: eventGeneration) })
                } else if let chatgptClient { reply = try await chatgptClient.run(text, sharing: sharing.scope, authorize: authorize, requestContext: context, review: preview) }
                else if let client { reply = try await client.run(text, sharing: sharing.scope, authorize: authorize, requestContext: context, review: preview) }
                else { throw Assistant.Failure.unconfigured }
                guard let self, self.activeID == id else { return }
                if !self.activeJobs.isEmpty {
                    let jobs = try await backend.handle(method: "GET", path: "/api/jobs", body: nil)
                    try Task.checkCancellation()
                    guard self.activeID == id, session.backend === backend else { throw CancellationError() }
                    self.retireFinishedJobs(jobs)
                    guard self.activeJobs.isEmpty else { throw ReelBackend.APIError("The agent ended before its processing finished. Unfinished jobs were cancelled. Ask it to finish the edit and verify the output.") }
                }
                try Task.checkCancellation()
                guard self.activeID == id, session.backend === backend else { throw CancellationError() }
                let replyMessage = self.append(role: "assistant", text: reply.text, providerID: self.route["provider"] as? String ?? (selectedMode == "manual" ? selectedProvider : nil))
                try await self.retain(replyMessage, backend: backend, run: id)
                let failedJobs = self.jobOutcomes.values.filter { ["failed", "cancelled"].contains($0.string("state")) || $0["applied"] as? Bool == false }
                let finalVersion = await backend.currentVersion()
                try Task.checkCancellation()
                guard self.activeID == id, session.backend === backend else { throw CancellationError() }
                self.outcome = self.toolOutcomes.completionMessage(failedJobCount: failedJobs.count, projectChanged: finalVersion != initialVersion)
                self.state = "done"
                self.finishedAt = Date()
                self.progress = ""
            } catch {
                if let self, error as? AgentBridge.Failure == .stopUnconfirmed, self.stopID != nil { self.stopHadFailure = true }
                guard let self, self.activeID == id else { return }
                self.cancelOwnedJobs()
                if Task.isCancelled || error is CancellationError { self.state = "cancelled"; self.finishedAt = Date(); self.progress = "" }
                else {
                    self.state = "error"
                    self.finishedAt = Date()
                    self.progress = error.localizedDescription
                    let errorMessage = self.append(role: "assistant", text: error.localizedDescription, providerID: self.route["provider"] as? String ?? (selectedMode == "manual" ? selectedProvider : nil), error: true)
                    try? await self.retain(errorMessage, backend: backend, run: id)
                }
            }
            guard let self, self.activeID == id else { return }
            await self.recordRunChange(id: id, backend: backend)
            self.activeRunCredential = nil
            self.activeRunAPISecret = nil
            self.activeID = nil
            self.task = nil
            self.publish()
        }
    }

    private func persistCredentialRecovery() {
        UserDefaults.standard.set(Array(credentialRecoveryKeys).sorted(), forKey: "assistant.credentials.recovery")
    }

    private func refreshConfiguration() {
        #if DEBUG
        if fixtureMode { return }
        #endif
        guard credentialRecoveryKeys.isEmpty else {
            configured = false; reason = AssistantCredentialTransaction.Failure.rollbackFailed.localizedDescription
            return
        }
        if credentialRoute == .chatgpt { refreshChatGPTConfiguration(); return }
        #if os(macOS)
        if provider == "anthropic" && routingMode == "manual" {
            if let apiKeyAccessError {
                configured = false
                reason = "Keychain did not allow Arya to read your saved API key. Check the saved API key in Assistant settings. " + apiKeyAccessError
                return
            }
            if !cachedAPIConfigured { probePassiveCredentials() }
        }
        #endif
        if routingMode == "auto" {
            #if os(macOS)
            if let bridgeTokenAccessError {
                configured = false
                reason = "Keychain did not allow Arya to read your companion token. Check the saved connection in Assistant settings. " + bridgeTokenAccessError
                return
            }
            #endif
            configured = routingSupported && !autoModels.isEmpty && (try? bridgeConfiguration(access: .passive)) != nil
            if !configured { reason = "Connect a supported subscription account and refresh its models before using Auto." }
        } else if provider == "anthropic" {
            configured = apiConfigured
            reason = configured ? "Claude uses your Anthropic API account. Requests include the project outline and frames you ask Claude to inspect." : "Check your saved Anthropic API key or add one in Assistant settings to direct edits with Claude."
        } else if (try? bridgeConfiguration(access: .passive)) == nil {
            configured = false
            #if os(macOS)
            if let bridgeTokenAccessError {
                reason = "Keychain did not allow Arya to read your companion token. Check the saved connection in Assistant settings. " + bridgeTokenAccessError
            } else {
                reason = "Open Assistant settings to turn on the assistant with your \(providerName) account."
            }
            #elseif targetEnvironment(macCatalyst)
            reason = "Connect a companion in Assistant settings, or add an Anthropic API key (billed separately)."
            #else
            reason = "Pair with Arya running on your Mac, or add an Anthropic API key (billed separately) in Assistant settings."
            #endif
        } else {
            let selected = providers.first { $0.string("id") == provider }
            configured = accountStatusVerified && selected?.flag("installed") == true && (selected?.flag("authenticated") == true || provider == "custom" && selected?.flag("adapterManaged") == true)
                && selected?["available"] as? Bool == true && selected?["adapterSupported"] as? Bool == true
            if let issue = manualReadinessReason {
                configured = false; reason = issue
            } else if !configured { reason = "Retry the account check before using your \(providerName) editing connection." }
        }
    }

    /// The ChatGPT route needs the direct Mac build, a sign-in with plan usage and an exact listed model.
    private func refreshChatGPTConfiguration() {
        let account = NativeChatGPTAccount.shared
        configured = false
        if !NativeChatGPT.supported { reason = NativeChatGPT.unavailable; return }
        let status = account.status
        switch status.storage {
        case .unchecked: reason = "Checking for a saved ChatGPT sign-in."; return
        case .unavailable: reason = "Keychain did not allow Arya to read your ChatGPT sign-in. Check the saved connection in Assistant settings."; return
        case .unreadable: reason = "The saved ChatGPT sign-in in Keychain could not be decoded. Check again or sign in again in Assistant settings."; return
        default: break
        }
        if !status.signedIn { reason = status.warning ?? "Continue with ChatGPT in Assistant settings to use your ChatGPT plan."; return }
        if !status.planUsage { reason = "ChatGPT plan usage is off for this sign-in. Turn it on in Assistant settings."; return }
        if let modelIssue = manualReadinessReason { reason = modelIssue; return }
        if !account.models.isEmpty, !account.models.contains(where: { $0.slug == model }) {
            reason = "OpenAI no longer lists the selected ChatGPT model. Choose another model in Assistant settings."; return
        }
        configured = true
        reason = "Arya uses your ChatGPT plan through OpenAI's Responses API. Each request includes the project outline and the frames the assistant inspects."
    }

    func recordSendFailure(_ error: Error) {
        guard sharingReview == nil else { return }
        _ = append(role: "assistant", text: error.localizedDescription, providerID: provider, error: true)
        publish()
    }

    @discardableResult private func append(role: String, text: String, refs: Any? = nil, providerID: String? = nil, error: Bool? = nil) -> JSON {
        let message = JSON.compact([("role", .string(role)), ("text", .string(text)), ("provider", providerID.map(JSON.string)),
                                    ("at", .number((Date().timeIntervalSince1970 * 1000).rounded(.down))),
                                    ("refs", refs.map { JSON(any: $0) }), ("error", error.map(JSON.bool))])
        chat = NativeAssistantChatHistory.boundedLive(chat + [message])
        publish()
        return message
    }

    private func retain(_ message: JSON, backend: ReelBackend, run: UUID) async throws {
        try Task.checkCancellation()
        guard activeID == run, session?.backend === backend, historyBackend === backend else { throw CancellationError() }
        do {
            let snapshot = try await backend.appendAssistantHistory(message)
            try Task.checkCancellation()
            guard activeID == run, session?.backend === backend, historyBackend === backend else { throw CancellationError() }
            if let fields = try JSON.parse(snapshot.text) as? [String: Any] { chatHistoryStatus = JSON(any: fields["status"]) }
            publish()
        } catch {
            if Task.isCancelled || error is CancellationError { throw CancellationError() }
            guard activeID == run, session?.backend === backend, historyBackend === backend else { throw CancellationError() }
            chatHistoryStatus = .object([("restored", 0), ("warning", "Chat history could not be saved. Messages remain visible for this session; the previous saved file is unchanged."), ("savingAvailable", false)])
            publish()
        }
    }

    private func receive(_ event: Assistant.Event, clientID: UUID) {
        guard activeID != nil, self.clientID == clientID else { return }
        switch event {
        case .text(let text):
            partialReply = String((partialReply + text).prefix(128_000))
            progress = "Generating a response"
        case .tool(let name): progress = Self.toolProgressLabel(name)
        case .progress(let label): if !label.isEmpty { progress = label }
        }
        publish()
    }

    private static func toolProgressLabel(_ name: String) -> String {
        switch name {
        case "reel_frame": return "Inspecting a rendered frame"
        case "reel_get": return "Reading the timeline and project"
        case "reel_edit": return "Editing the timeline"
        case "reel_import": return "Importing media"
        case "reel_analyze": return "Analyzing media"
        case "reel_render": return "Rendering the timeline"
        case "reel_figma": return "Reading or importing from Figma"
        case "reel_interchange": return "Handling timeline interchange or captions"
        case "reel_new": return "Creating a new project"
        case "reel_api": return "Reading or editing the project"
        default: return "Reading or editing the project"
        }
    }

    private func receiveRoute(_ value: JSON, clientID: UUID) {
        guard activeID != nil, self.clientID == clientID else { return }
        route = (try? JSON.parse(value.text) as? [String: Any]) ?? [:]
        progress = "Requested model: \(route.string("modelName", route.string("model", "the selected model")))"
        updatedAt = Date(); publish()
    }

    private func recordLocalDiagnostic(_ error: Error, backend: ReelBackend, clientID: UUID) {
        guard !Task.isCancelled, activeID != nil, self.clientID == clientID, session?.backend === backend else { return }
        localDiagnostic = error.localizedDescription
    }

    private func publish() {
        updatedAt = Date()
        session?.push("chat", JSON.array(chat).text)
        session?.push("chatHistory", chatHistoryStatus.text)
        session?.push("claude", claude.text)
    }

    static func isAllowedFigmaAssetURL(_ raw: String) -> Bool {
        guard let components = URLComponents(string: raw),
              components.user == nil, components.password == nil,
              let scheme = components.scheme?.lowercased(),
              let rawHost = components.host?.lowercased(), !rawHost.isEmpty else { return false }
        let host = rawHost.hasPrefix("[") && rawHost.hasSuffix("]") ? String(rawHost.dropFirst().dropLast()) : rawHost
        if scheme == "https" {
            return host == "figma.com" || host.hasSuffix(".figma.com") || host == "figma-alpha-api.s3.us-west-2.amazonaws.com"
        }
        if scheme == "http" {
            return ["127.0.0.1", "localhost", "::1"].contains(host) && components.port == 3845
        }
        return false
    }

    static func validateFigmaMCPAssets(_ body: String?, folder: ProjectFolder) throws {
        guard let fields = try JSON.parse(body ?? "{}") as? [String: Any] else {
            throw ReelBackend.APIError("Figma import expects a JSON object.")
        }
        guard let rawAssets = fields["assets"], !(rawAssets is NSNull) else { return }
        guard let assets = rawAssets as? [String: Any] else {
            throw ReelBackend.APIError("Figma assets must be an object mapping node IDs to URLs, data: URLs or project files.")
        }
        for (_, rawValue) in assets {
            guard let source = rawValue as? String else {
                throw ReelBackend.APIError("Figma asset values must be URLs, data: URLs or project file paths.")
            }
            let trimmed = source.trimmingCharacters(in: .whitespacesAndNewlines)
            guard !trimmed.isEmpty, !trimmed.contains("\0") else {
                throw ReelBackend.APIError("Figma asset values must be non-empty URLs, data: URLs or project file paths.")
            }
            let lowered = trimmed.lowercased()
            if lowered.hasPrefix("http:") || lowered.hasPrefix("https:") {
                guard isAllowedFigmaAssetURL(trimmed) else {
                    throw ReelBackend.APIError("Agents can download Figma assets only from Figma or the Figma desktop app.")
                }
            } else if lowered.hasPrefix("data:") {
                continue
            } else if trimmed.range(of: #"^[a-zA-Z][a-zA-Z0-9+.-]*:"#, options: .regularExpression) != nil {
                throw ReelBackend.APIError("Agents can download Figma assets only from Figma or the Figma desktop app.")
            } else {
                guard !trimmed.contains("\\") else {
                    throw ReelBackend.APIError("Use a file inside this project.")
                }
                _ = try folder.resolve(trimmed)
            }
        }
    }

    private func runTool(backend: ReelBackend, method: String, path: String, body: String?) async throws -> JSON {
        try Task.checkCancellation()
        guard let session, session.backend === backend else { throw CancellationError() }
        let route = URLComponents(string: path)?.path ?? path
        if let answer = try await assistantRoute(backend: backend, method: method, path: path, route: route, body: body) { return answer }
        if method == "POST", ["/api/jobs/cancel", "/api/analysis/jobs/cancel"].contains(route) {
            guard let fields = try JSON.parse(body ?? "{}") as? [String: Any],
                  let id = fields["id"] as? String, !id.isEmpty,
                  activeJobs[id] === backend else {
                throw ReelBackend.APIError("Agents can cancel only processing jobs created by their own run.")
            }
        }
        if method == "POST", route == "/api/figma/import-mcp" {
            try Self.validateFigmaMCPAssets(body, folder: backend.folder)
        }
        let body = Self.agentBody(route: route, body: body)
        if method == "POST", ["/api/export", "/api/video/denoise", "/api/stabilize/render", "/api/retime", "/api/analysis/person-mask", "/api/analyze", "/api/captions/from-transcript", "/api/audio/clean", "/api/audio/loudnorm", "/api/multicam/sync", "/api/analysis/track", "/api/analysis/saliency", "/api/analysis/autoreframe"].contains(route) {
            guard var request = try JSON.parse(body ?? "{}") as? [String: Any] else { throw ReelBackend.APIError("Processing needs a JSON object.") }
            request["wait"] = false
            let job = try await backend.handle(method: method, path: path, body: JSON(any: request).text)
            guard let id = (try JSON.parse(job.text) as? [String: Any])?["id"] as? String else { throw ReelBackend.APIError("Processing did not return a job ID.") }
            if Task.isCancelled || session.backend !== backend {
                let cleanup = Task { try await backend.handle(method: "POST", path: "/api/jobs/cancel", body: JSON.object([("id", .string(id))]).text) }
                do { _ = try await cleanup.value }
                catch { if stopID != nil { stopHadFailure = true } }
                throw CancellationError()
            }
            activeJobs[id] = backend
            retireFinishedJobs(job)
            return boundedTranscriptResult(job)
        }
        let result: JSON
        if route.hasPrefix("/api/figma/") || route == "/api/caps" { result = try await session.request(method: method, path: path, body: body) }
        else if method == "GET", route == "/api/transcript" {
            var components = URLComponents(string: path) ?? URLComponents()
            var query = components.queryItems ?? []
            if !query.contains(where: { $0.name == "offset" }) { query.append(URLQueryItem(name: "offset", value: "0")) }
            if !query.contains(where: { $0.name == "limit" }) { query.append(URLQueryItem(name: "limit", value: "500")) }
            components.queryItems = query
            result = try await backend.handle(method: method, path: components.string ?? path, body: nil)
        }
        else if method == "GET", ["/api/jobs/wait", "/api/analysis/jobs/wait"].contains(route) {
            let query = URLComponents(string: path)?.queryItems ?? []
            let id = query.first { $0.name == "id" }?.value ?? ""
            let requested = Double(query.first { $0.name == "timeout" }?.value ?? "") ?? 20000
            let timeout = requested.isFinite ? max(0, min(20000, requested)) : 20000
            result = try await backend.handleAssistant(method: method, path: nativeQuery(route, ["id": id, "timeout": String(timeout)]), body: nil)
        } else { result = try await backend.handleAssistant(method: method, path: path, body: body) }
        try Task.checkCancellation()
        guard session.backend === backend else { throw CancellationError() }
        if (method == "GET" && ["/api/jobs", "/api/jobs/wait", "/api/analysis/jobs", "/api/analysis/jobs/wait"].contains(route))
            || (method == "POST" && ["/api/jobs/cancel", "/api/analysis/jobs/cancel"].contains(route)) {
            retireFinishedJobs(result)
        }
        if method == "POST", ["/api/audio/compose", "/api/audio/compose/place"].contains(route),
           let fields = try JSON.parse(result.text) as? [String: Any], let request = try JSON.parse(body ?? "{}") as? [String: Any] {
            toolOutcomes.record(method: method, path: route, body: request, result: fields)
        }
        return boundedTranscriptResult(result)
    }

    private func boundedTranscriptResult(_ result: JSON) -> JSON {
        guard var fields = try? JSON.parse(result.text) as? [String: Any] else { return result }
        func bounded(_ object: [String: Any]) -> [String: Any] {
            var value = object
            if var transcript = value["result"] as? [String: Any], let words = transcript["words"] as? [[String: Any]] {
                transcript.removeValue(forKey: "words"); transcript["totalWords"] = words.count
                transcript["readRoute"] = nativeQuery("/api/transcript", ["src": transcript.string("src"), "locale": transcript.string("locale", "en-US"), "offset": "0", "limit": "500"])
                value["result"] = transcript
            }
            if var payload = value["result"] as? [String: Any], JSON(any: payload).text.utf8.count > 64 * 1024 {
                if let items = payload["items"] as? [Any] { payload["itemCount"] = items.count; payload.removeValue(forKey: "items") }
                if let ops = payload["ops"] as? [Any] { payload["operationCount"] = ops.count; payload.removeValue(forKey: "ops") }
                if payload.removeValue(forKey: "project") != nil { payload["readRoute"] = "/api/outline" }
                value["result"] = payload
            }
            if var spec = value["spec"] as? [String: Any], let words = spec["words"] as? [Any] {
                spec["wordCount"] = words.count; spec.removeValue(forKey: "words"); value["spec"] = spec
            }
            if let words = value["words"] as? [[String: Any]], JSON(any: value).text.utf8.count > 128 * 1024 {
                var page = words
                while page.count > 1, JSON(any: page).text.utf8.count > 64 * 1024 { page = Array(page.prefix(max(1, page.count / 2))) }
                value["words"] = page; value["totalWords"] = value["totalWords"] ?? words.count
                value["nextOffset"] = value.number("offset") + Double(page.count)
            }
            return value
        }
        if let jobs = fields["jobs"] as? [[String: Any]] { fields["jobs"] = jobs.map(bounded) }
        fields = bounded(fields)
        return JSON(any: fields)
    }

    private func retireFinishedJobs(_ result: JSON) {
        guard let fields = try? JSON.parse(result.text) as? [String: Any] else { return }
        let jobs = fields["jobs"] as? [[String: Any]] ?? [fields]
        for job in jobs where ["done", "failed", "cancelled"].contains(job.string("state")) {
            if let id = job["id"] as? String, activeJobs.removeValue(forKey: id) != nil { jobOutcomes[id] = job }
        }
    }

    private func capture(backend: ReelBackend, options: JSON) async throws -> Assistant.Image {
        try Task.checkCancellation()
        guard let session, session.backend === backend else { throw ReelBackend.APIError("Open a project before inspecting a frame.") }
        let input = (try JSON.parse(options.text) as? [String: Any]) ?? [:]
        if let src = input["src"] as? String {
            let file = try backend.folder.resolve(src)
            let attributes = try FileManager.default.attributesOfItem(atPath: file.path)
            guard let length = attributes[.size] as? NSNumber, length.intValue <= 50 * 1024 * 1024,
                  ProjectFolder.isMedia(file.lastPathComponent), let source = CGImageSourceCreateWithURL(file as CFURL, nil), CGImageSourceGetCount(source) > 0,
                  let type = CGImageSourceGetType(source), UTType(type as String)?.conforms(to: .image) == true,
                  let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
                  let imageWidth = properties[kCGImagePropertyPixelWidth] as? Int, let imageHeight = properties[kCGImagePropertyPixelHeight] as? Int,
                  imageWidth > 0, imageHeight > 0, imageWidth <= 30000, imageHeight <= 30000, Double(imageWidth) * Double(imageHeight) <= 300_000_000,
                  let image = CGImageSourceCreateThumbnailAtIndex(source, 0, [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceThumbnailMaxPixelSize: 1920, kCGImageSourceCreateThumbnailWithTransform: true] as CFDictionary) else { throw ReelBackend.APIError("The reference must be an image inside this project.") }
            let data = NSMutableData()
            guard let destination = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { throw ReelBackend.APIError("The reference image could not be encoded.") }
            CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.85] as CFDictionary)
            guard CGImageDestinationFinalize(destination), data.length <= 4 * 1024 * 1024 else { throw ReelBackend.APIError("The reference image is larger than 4 MB.") }
            try Task.checkCancellation()
            guard session.backend === backend else { throw CancellationError() }
            return Assistant.Image(data: data as Data, mediaType: "image/jpeg")
        }
        let at = (input["at"] as? NSNumber)?.doubleValue ?? 0
        let width = (input["width"] as? NSNumber)?.intValue ?? 960
        guard at.isFinite, at >= 0, at < 1_000_000 else { throw ReelBackend.APIError("The frame time is out of range.") }
        let comp = input["comp"] as? String
        // Free App Store users get a frame that fits 1080p rather than the Pro lock error.
        let canvas = try await backend.canvasSize(comp: comp)
        let fitted = ProExportGate.shared.stillWidth(requested: max(320, min(1920, width)), canvasWidth: canvas.width, canvasHeight: canvas.height)
        let spec = JSON.compact([("at", .number(at)), ("width", .int(fitted)), ("comp", JSON.str(comp))])
        let result = (try JSON.parse(try await backend.handle(method: "POST", path: "/api/frame", body: spec.text).text) as? [String: Any]) ?? [:]
        try Task.checkCancellation()
        guard session.backend === backend, let name = result["path"] as? String, name.hasPrefix(".reel/frames/"), name.hasSuffix(".png") else { throw ReelBackend.APIError("The editor did not return a still frame.") }
        let file = try backend.folder.resolve(name)
        let frames = backend.folder.root.appendingPathComponent(".reel/frames").resolvingSymlinksInPath().path + "/"
        guard file.resolvingSymlinksInPath().path.hasPrefix(frames) else { throw ReelBackend.APIError("The still frame is outside the project's frames folder.") }
        let attributes = try FileManager.default.attributesOfItem(atPath: file.path)
        guard let size = attributes[.size] as? NSNumber, size.intValue <= 4 * 1024 * 1024 else { throw ReelBackend.APIError("The still frame is larger than 4 MB. Try a smaller width.") }
        return Assistant.Image(data: try Data(contentsOf: file))
    }

}

private enum BridgeCredential {
    private static let service = "app.reel.assistant.bridge"
    private static var query: [String: Any] { [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "pairing-token"] }
    static func read(access: NativeCredentialReadAccess = .passive) throws -> String {
        guard let token = try readOptional(access: access) else { throw AgentBridge.Failure.unavailable }
        return token
    }
    static func readOptional(access: NativeCredentialReadAccess = .passive) throws -> String? {
        var request = NativeCredentialReadAccess.request(query, access: access); request[kSecReturnData as String] = true; request[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = try NativeCredentialReadAccess.perform(access: access) { SecItemCopyMatching(request as CFDictionary, &result) }
        if status == errSecItemNotFound { return nil }
        #if os(macOS)
        guard status == errSecSuccess else { throw ReelBackend.APIError("Keychain could not read the saved companion token. Retry the account check and allow access if asked.") }
        #endif
        guard status == errSecSuccess, let data = result as? Data, let token = String(data: data, encoding: .utf8) else { throw AgentBridge.Failure.unavailable }
        return token
    }
    static func store(_ token: String) throws {
        try NativeCredentialReadAccess.perform(access: .userInitiated) {
            let values: [String: Any] = [kSecValueData as String: Data(token.utf8), kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
            let updated = SecItemUpdate(query as CFDictionary, values as CFDictionary)
            let result = updated == errSecItemNotFound ? SecItemAdd(query.merging(values) { _, new in new } as CFDictionary, nil) : updated
            guard result == errSecSuccess else { throw ReelBackend.APIError("Keychain could not save the agent pairing token.") }
        }
    }
    static func remove() throws {
        try NativeCredentialReadAccess.perform(access: .userInitiated) {
            let status = SecItemDelete(query as CFDictionary)
            guard status == errSecSuccess || status == errSecItemNotFound else { throw ReelBackend.APIError("Keychain could not remove the agent pairing token.") }
        }
    }
}

private enum AssistantCredential {
    private static let service = "app.reel.assistant.anthropic"
    private static let account = "api-key"
    private static var query: [String: Any] { [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: account] }
    static func exists(access: NativeCredentialReadAccess = .passive) -> Bool {
        #if os(macOS)
        return (try? readOptional(access: access)) != nil
        #else
        var request = NativeCredentialReadAccess.request(query, access: access)
        request[kSecReturnAttributes as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        return SecItemCopyMatching(request as CFDictionary, nil) == errSecSuccess
        #endif
    }
    static func read(access: NativeCredentialReadAccess = .passive) throws -> String {
        guard let key = try readOptional(access: access) else { throw Assistant.Failure.unconfigured }
        return key
    }
    static func readOptional(access: NativeCredentialReadAccess = .passive) throws -> String? {
        var request = NativeCredentialReadAccess.request(query, access: access)
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = try NativeCredentialReadAccess.perform(access: access) { SecItemCopyMatching(request as CFDictionary, &result) }
        if status == errSecItemNotFound { return nil }
        #if os(macOS)
        guard status == errSecSuccess else { throw ReelBackend.APIError("Keychain could not read the saved API key. Retry the saved key check and allow access if asked.") }
        #endif
        guard status == errSecSuccess,
              let data = result as? Data, let key = String(data: data, encoding: .utf8), !key.isEmpty else { throw Assistant.Failure.unconfigured }
        return key
    }
    static func store(_ key: String) throws {
        try NativeCredentialReadAccess.perform(access: .userInitiated) {
            let values: [String: Any] = [kSecValueData as String: Data(key.utf8), kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
            let updated = SecItemUpdate(query as CFDictionary, values as CFDictionary)
            if updated == errSecItemNotFound {
                guard SecItemAdd(query.merging(values) { _, new in new } as CFDictionary, nil) == errSecSuccess else { throw CredentialError() }
            } else if updated != errSecSuccess { throw CredentialError() }
        }
    }
    static func remove() throws {
        try NativeCredentialReadAccess.perform(access: .userInitiated) {
            let result = SecItemDelete(query as CFDictionary)
            guard result == errSecSuccess || result == errSecItemNotFound else { throw CredentialError() }
        }
    }
    private struct CredentialError: Error, LocalizedError { var errorDescription: String? { "Arya could not update the API key in Keychain. Unlock your device and try again." } }
}

// MARK: Sign in with ChatGPT

/// ChatGPT plan usage through Sign in with ChatGPT. OpenAI offers it to open-source apps that run
/// on the user's device. Arya is open source and runs on the device in every build, so the direct
/// Mac app, the Mac App Store app, iPhone and iPad all offer it.
enum NativeChatGPT {
    static let supported = true
    // Neutral on purpose: Store, iPhone and iPad builds must not point people to another download.
    static let unavailable = "Sign in with ChatGPT is not available in this edition of Arya yet."
    static let destination = "OpenAI Responses API (https://api.openai.com/v1) with your Sign in with ChatGPT account"
    static let companion = URL(string: "https://api.openai.com/")!
}

/// The whole ChatGPT vault is one Keychain item, readable only on this device while it is unlocked.
final class ChatGPTKeychainVault: ChatGPTVaultStore, @unchecked Sendable {
    private static let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: "app.reel.assistant.chatgpt", kSecAttrAccount as String: "vault"]

    func read(userInitiated: Bool) throws -> Data? {
        let access: NativeCredentialReadAccess = userInitiated ? .userInitiated : .passive
        var request = NativeCredentialReadAccess.request(Self.query, access: access)
        request[kSecReturnData as String] = true
        request[kSecMatchLimit as String] = kSecMatchLimitOne
        var result: CFTypeRef?
        let status = try NativeCredentialReadAccess.perform(access: access) { SecItemCopyMatching(request as CFDictionary, &result) }
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = result as? Data else { throw ChatGPTAccountError("Keychain could not read the saved ChatGPT sign-in.", code: "chatgpt_storage") }
        return data
    }

    func write(_ data: Data) throws {
        try NativeCredentialReadAccess.perform(access: .userInitiated) {
            let values: [String: Any] = [kSecValueData as String: data, kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]
            let updated = SecItemUpdate(Self.query as CFDictionary, values as CFDictionary)
            let result = updated == errSecItemNotFound ? SecItemAdd(Self.query.merging(values) { _, new in new } as CFDictionary, nil) : updated
            guard result == errSecSuccess else { throw ChatGPTAccountError("Keychain could not save the ChatGPT sign-in.", code: "chatgpt_storage") }
        }
    }
}

#if os(iOS)
/// iPhone, iPad and the Mac App Store build show OpenAI's sign-in page in an in-app sheet. The app
/// stays in the foreground, so its loopback listener receives the callback. The callback scheme is
/// never used: the sheet closes once the account service leaves its waiting phase.
@MainActor
final class NativeChatGPTWebSignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
    static let shared = NativeChatGPTWebSignIn()
    private var session: ASWebAuthenticationSession?
    private var token: UUID?

    func present(_ url: URL) -> Bool {
        dismiss()
        let token = UUID()
        let session = ASWebAuthenticationSession(url: url, callbackURLScheme: "reelchatgpt") { [weak self] _, error in
            Task { @MainActor in
                // A sheet Arya closed itself, or one replaced by a newer sheet, changes nothing.
                guard let self, self.token == token else { return }
                self.session = nil; self.token = nil
                // The person closed the sheet before finishing: end the attempt.
                if (error as? ASWebAuthenticationSessionError)?.code == .canceledLogin {
                    let service = NativeChatGPTAccount.shared.service
                    if await service.status().phase == .waiting { _ = await service.cancelSignIn() }
                    await NativeChatGPTAccount.shared.sync()
                }
            }
        }
        // Reuse the person's existing chatgpt.com sign-in in Safari, so most sign-ins take one tap.
        session.prefersEphemeralWebBrowserSession = false
        session.presentationContextProvider = self
        self.session = session; self.token = token
        guard session.start() else { self.session = nil; self.token = nil; return false }
        return true
    }

    func dismiss() {
        guard let session else { return }
        self.session = nil; token = nil
        session.cancel()
    }

    nonisolated func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
        MainActor.assumeIsolated {
            let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
            let active = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
            return active?.windows.first { $0.isKeyWindow } ?? active?.windows.first ?? ASPresentationAnchor()
        }
    }
}
#endif

/// One account service per process, shared by every window. Tokens stay inside the service actor.
@MainActor
final class NativeChatGPTAccount: ObservableObject {
    static let shared = NativeChatGPTAccount()
    let service: ChatGPTAccountService
    @Published private(set) var status = ChatGPTStatus()
    @Published private(set) var models: [ChatGPTModel] = []
    @Published private(set) var modelsError: String?
    @Published private(set) var loadingModels = false
    private var modelsIdentity: String?

    private init() {
        service = ChatGPTAccountService(store: ChatGPTKeychainVault(), opener: { url in await NativeChatGPTAccount.open(url) })
        guard NativeChatGPT.supported else { return }
        let service = self.service
        Task { [weak self] in
            _ = await service.subscribe { _ in Task { @MainActor in await NativeChatGPTAccount.shared.sync() } }
            // A passive read never shows a Keychain prompt. An unreadable vault stays unknown.
            await service.load(userInitiated: false)
            await self?.sync()
        }
    }

    nonisolated static func open(_ url: URL) async -> Bool {
        #if os(macOS)
        return await MainActor.run { NSWorkspace.shared.open(url) }
        #else
        return await MainActor.run { NativeChatGPTWebSignIn.shared.present(url) }
        #endif
    }

    func sync() async {
        let value = await service.status()
        if value != status { status = value }
        #if os(iOS)
        // The callback reached Arya, or the attempt ended: close OpenAI's sign-in sheet.
        if value.phase != .waiting { NativeChatGPTWebSignIn.shared.dismiss() }
        #endif
        if value.identity != modelsIdentity {
            modelsIdentity = value.identity
            models = []; modelsError = nil
            if value.identity != nil { await refreshModels() }
        }
    }

    func load(userInitiated: Bool) async {
        guard NativeChatGPT.supported else { return }
        await service.load(userInitiated: userInitiated)
        await sync()
    }

    func refreshModels() async {
        guard NativeChatGPT.supported, status.planUsage, !loadingModels else { return }
        let identity = status.identity
        loadingModels = true
        defer {
            loadingModels = false
            // A switch can arrive while the previous account's request is in flight.
            // Its result is discarded below; fetch the current account after releasing the lock.
            if status.planUsage && status.identity != identity {
                Task { await self.refreshModels() }
            }
        }
        do {
            let listed = try await service.models()
            guard status.identity == identity else { return }
            models = listed
            modelsError = listed.isEmpty ? "OpenAI lists no ChatGPT models for this account." : nil
        } catch {
            guard status.identity == identity else { return }
            modelsError = error.localizedDescription
        }
    }

    func signIn(account: String? = nil, newAccount: Bool = false, enablePlan: Bool = false) async throws -> Bool {
        guard NativeChatGPT.supported else { throw ReelBackend.APIError(NativeChatGPT.unavailable) }
        defer { Task { await sync() } }
        return try await service.signIn(account: account, newAccount: newAccount, enablePlan: enablePlan)
    }

    func signOut(account: String? = nil) async -> ChatGPTAccountService.SignOutResult {
        let result = await service.signOut(account: account)
        await sync()
        return result
    }
}

/// "Use your ChatGPT plan" in Assistant settings. Only the direct Mac build shows it. Other
/// editions say under Other connections that it is not offered yet.
struct NativeChatGPTSettings: View {
    @ObservedObject var assistant: NativeAssistant
    @ObservedObject private var account = NativeChatGPTAccount.shared
    @State private var working = false
    @State private var notice = ""

    private var status: ChatGPTStatus { account.status }
    private var waiting: Bool { status.phase == .waiting || status.phase == .exchanging }
    private var blocked: Bool { working || assistant.isWorking }

    var body: some View {
        if NativeChatGPT.supported {
            Section("Use your ChatGPT plan") { content }
        }
    }

    @ViewBuilder private var content: some View {
        Text("Complete eligible AI requests in Arya with usage included in your ChatGPT plan or credits balance. Arya adds no charge for AI requests.")
            .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        if let warning = status.warning {
            Text(warning).font(.caption).fixedSize(horizontal: false, vertical: true)
        }
        if status.signOutCleanupRequired {
            Button("Finish signing out") { signOut() }.frame(minHeight: 44).disabled(blocked)
        }
        if status.welcome && status.signedIn {
            VStack(alignment: .leading, spacing: 4) {
                Text("You’re using your ChatGPT plan").font(.subheadline.weight(.semibold))
                Text("Eligible AI requests in Arya use your ChatGPT plan or credits balance. Check and manage usage in your ChatGPT settings.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            Button("Got it") { run { try await account.service.acknowledgeWelcome(); await account.sync() } }
                .frame(minHeight: 44).disabled(working)
        }
        if status.storage == .unavailable {
            Text("Keychain could not be read. Unlock this device, then check again. Your saved ChatGPT sign-in was not changed.")
                .font(.caption).fixedSize(horizontal: false, vertical: true)
            Button("Check again") { run { await account.load(userInitiated: true) } }.frame(minHeight: 44).disabled(working)
        } else if status.storage == .unreadable {
            Text("Your saved ChatGPT sign-in in Keychain could not be decoded. Check again after unlocking this device, or sign in again to replace the damaged entry.")
                .font(.caption).fixedSize(horizontal: false, vertical: true)
            Button("Check again") { run { await account.load(userInitiated: true) } }.frame(minHeight: 44).disabled(working)
        }
        if waiting {
            Label(status.phase == .exchanging ? "Finishing sign-in…" : "Waiting for ChatGPT sign-in", systemImage: "hourglass")
            Text(status.phase == .exchanging ? "Arya is confirming the sign-in with OpenAI." : "Finish signing in on the ChatGPT page. Arya never sees your password.")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            if status.phase == .waiting {
                Button("Open the sign-in page again") {
                    run {
                        // A closed sign-in connection ends the attempt with its own message instead.
                        if !(await account.service.reopenSignInPage()), await account.service.status().phase == .waiting {
                            notice = "Arya could not open your browser. Cancel, then continue with ChatGPT again."
                        }
                    }
                }.frame(minHeight: 44).disabled(working)
            }
            Button("Cancel sign-in") {
                run {
                    _ = await account.service.cancelSignIn(); await account.sync()
                    notice = "ChatGPT sign-in cancelled. Manual editing still works without an account."
                }
            }.frame(minHeight: 44).disabled(working)
        } else if !status.signedIn {
            if [.failed, .cancelled, .expired].contains(status.phase), !status.message.isEmpty {
                Text(status.message).font(.caption).fixedSize(horizontal: false, vertical: true)
            }
            Button { start() } label: { NativeChatGPTProminentTitle(title: "Continue with ChatGPT") }.buttonStyle(.borderedProminent).frame(minHeight: 44).disabled(blocked)
            if !status.accounts.isEmpty {
                Button("Use a different account") { start(newAccount: true) }.frame(minHeight: 44).disabled(blocked)
            }
            Text("One tap opens OpenAI's sign-in page. Your ChatGPT plan decides which requests are eligible and how much you can use.")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        } else {
            Label(status.planUsage ? "Using ChatGPT plan" : "ChatGPT plan usage is off", systemImage: status.planUsage ? "checkmark.circle.fill" : "exclamationmark.circle")
            Text("Signed in as \(status.email.isEmpty ? "your ChatGPT account" : status.email).\(status.planUsage ? "" : " Turn on plan usage to send assistant requests with ChatGPT.")")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            if !status.planUsage {
                Button { start(account: status.active, enablePlan: true) } label: { NativeChatGPTProminentTitle(title: "Turn on ChatGPT plan usage") }
                    .buttonStyle(.borderedProminent).frame(minHeight: 44).disabled(blocked)
            } else if assistant.provider == "chatgpt" && assistant.routingMode == "manual" {
                Text("ChatGPT is your assistant.").font(.caption)
                modelPicker
            } else {
                Button { choose() } label: { NativeChatGPTProminentTitle(title: "Use ChatGPT for the assistant") }.buttonStyle(.borderedProminent).frame(minHeight: 44).disabled(blocked)
            }
            Link("Manage usage", destination: ChatGPTAccountService.usageURL).frame(minHeight: 44)
            Button("Use a different account") { start(newAccount: true) }.frame(minHeight: 44).disabled(blocked)
            Button("Sign out", role: .destructive) { signOut() }.frame(minHeight: 44).disabled(working)
        }
        ForEach(status.accounts.filter { !$0.active }) { item in
            HStack {
                Text("Saved account: \(item.email.isEmpty ? "ChatGPT account" : item.email)\(item.signedIn ? "" : " · signed out")")
                    .font(.caption).fixedSize(horizontal: false, vertical: true)
                Spacer(minLength: 8)
                Button("Switch") { start(account: item.id) }.disabled(blocked || waiting)
            }.frame(minHeight: 44)
        }
        if !notice.isEmpty { Text(notice).font(.caption).fixedSize(horizontal: false, vertical: true) }
    }

    @ViewBuilder private var modelPicker: some View {
        Picker("Model", selection: Binding(get: { assistant.model }, set: { value in
            do { try assistant.update(apiKey: nil, model: value) } catch { notice = error.localizedDescription }
        })) {
            if !account.models.contains(where: { $0.slug == assistant.model }) {
                Text(assistant.model.isEmpty ? "Choose a model" : assistant.model).tag(assistant.model)
            }
            ForEach(account.models, id: \.slug) { model in Text(model.displayName).tag(model.slug) }
        }.frame(minHeight: 44).disabled(blocked || account.models.isEmpty)
        if account.loadingModels {
            Text("Checking which models OpenAI lists for this account…").font(.caption).foregroundStyle(.secondary)
        } else if let error = account.modelsError {
            Text(error).font(.caption).fixedSize(horizontal: false, vertical: true)
            Button("Check models again") { run { await account.refreshModels() } }.frame(minHeight: 44).disabled(working)
        }
    }

    private func run(_ work: @escaping @MainActor () async throws -> Void) {
        guard !working else { return }
        working = true; notice = ""
        Task { @MainActor in
            do { try await work() } catch { notice = error.localizedDescription }
            working = false
        }
    }

    private func start(account id: String? = nil, newAccount: Bool = false, enablePlan: Bool = false) {
        run {
            guard !assistant.isWorking else { notice = "Cancel or finish the current assistant request before changing ChatGPT accounts."; return }
            assistant.beginChatGPTChoice()
            let opened: Bool
            do { opened = try await account.signIn(account: id, newAccount: newAccount, enablePlan: enablePlan) }
            catch { assistant.abandonChatGPTChoice(); throw error }
            notice = opened ? "" : "Arya could not open the sign-in page. Use Open the sign-in page again."
        }
    }

    private func choose() {
        do { try assistant.selectProvider("chatgpt"); notice = "" }
        catch { notice = error.localizedDescription }
    }

    private func signOut() {
        run {
            let result = await assistant.signOutChatGPT(account: status.signOutCleanupRequired ? nil : status.active)
            guard result.signedOut else { notice = "No ChatGPT sign-in was saved."; return }
            notice = status.signOutCleanupRequired ? "Unlock this device, then choose Finish signing out to remove the saved tokens." : result.revocationConfirmed
                ? "Signed out of ChatGPT. Arya removed the sign-in from this device."
                : "Signed out on this device, but OpenAI did not confirm the revocation. An unused sign-in expires within 30 days."
        }
    }
}

/// On iPhone, iPad and Mac Catalyst a prominent button draws its title in a pale colour, which is
/// hard to read on the gold fill. This gives the title the dark ink, and the muted colour while
/// the button is disabled. The Mac keeps its own title colour.
private struct NativeChatGPTProminentTitle: View {
    @Environment(\.isEnabled) private var isEnabled
    let title: String

    var body: some View {
        Text(title).foregroundStyle(isEnabled ? NativeEditorStyle.accentInk : NativeEditorStyle.muted)
    }
}

struct NativeAssistantSettings: View {
    @ObservedObject var assistant: NativeAssistant
    @Environment(\.scenePhase) private var scenePhase
    @State private var reviewingSharing = false
    @State private var key = ""
    @State private var model = ""
    @State private var agent = ""
    @State private var endpoint = ""
    @State private var token = ""
    @State private var message = ""
    @State private var connecting = false
    @State private var results: [SetupSection: String] = [:]
    @State private var resultReceipts: [String: SetupReceipt] = [:]
    @State private var accountResults: [String: String] = [:]
    @State private var accountSignInResults: [String: String] = [:]
    @State private var companionLauncherResult = ""
    @State private var verifiedResultEndpoint: String?
    @State private var resultRequests: [SetupSection: UUID] = [:]
    @State private var viewEpoch = UUID()
    @State private var viewActive = false
    @State private var connectionRequestID: UUID?
    @State private var connectionTask: Task<Void, Never>?
    @State private var accountCheckTask: Task<Void, Never>?
    @State private var savedKeyTask: Task<Void, Never>?
    @State private var savedKeyRequestID: UUID?
    @State private var checkingSavedKey = false
    @State private var advancedExpanded = false
    @State private var expandedAccounts: Set<String> = ["claude-code"]
    @State private var needsPrivateToken = false
    #if os(macOS)
    @State private var mobileEndpoint = ""
    @State private var mobileOffer: CompanionPairingOffer?
    #endif

    private var busy: Bool { assistant.isWorking || connecting || checkingSavedKey }
    private enum SetupSection: String {
        case companion, accounts, chatgpt, models, sharing, advanced
        var title: String {
            switch self {
            case .chatgpt: return "Use your ChatGPT plan"
            #if targetEnvironment(macCatalyst)
            case .companion: return "Connect a companion"
            case .accounts: return "Choose how to connect"
            #elseif os(iOS)
            case .companion: return "Connect to your Mac"
            case .accounts: return "Choose how to connect"
            #else
            case .companion: return "Turn on the assistant"
            case .accounts: return "Choose an account"
            #endif
            case .models: return "Choose model"
            case .sharing: return "Review sharing"
            case .advanced: return "Advanced options"
            }
        }
    }
    private struct SetupFacts {
        let working: Bool
        let state: String
        let connecting: Bool
        let checking: Bool
        let checkingKey: Bool
        let provider: String
        let mode: String
        let endpointEmpty: Bool
        let verified: Bool
        let selectedAccountReady: Bool
        let configured: Bool
        let reason: String
        let routingLabel: String
    }
    private struct SetupSummary {
        let title: String
        let detail: String
        let section: SetupSection?
    }
    private static func setupSummary(_ facts: SetupFacts) -> SetupSummary {
        if facts.working { return .init(title: facts.state == "cancelling" ? "Stopping the assistant" : "Assistant request in progress", detail: "Wait for the active request before changing setup. You can withdraw sharing permission below.", section: nil) }
        if facts.connecting { return .init(title: "Connecting the assistant", detail: "The saved connection stays in use until this check and secure save succeed.", section: nil) }
        if facts.checkingKey { return .init(title: "Checking the saved API key", detail: "Wait for the local key check. It does not verify model access or sharing permission.", section: nil) }
        if facts.checking { return .init(title: "Checking accounts and models", detail: "Wait for the current result. Starting a check does not confirm access.", section: nil) }
        if facts.provider == "anthropic" && facts.mode == "manual" {
            #if os(iOS)
            if !facts.configured { return .init(title: "Add your API key", detail: facts.reason, section: .accounts) }
            #else
            if !facts.configured { return .init(title: "Check or add your API key", detail: facts.reason, section: .advanced) }
            #endif
            return .init(title: "Review API sharing before Send", detail: "The Anthropic API route is selected. API requests are billed separately from subscriptions; Send checks the exact sharing scope.", section: .sharing)
        }
        if facts.provider == "chatgpt" && facts.mode == "manual" {
            if !facts.configured { return .init(title: "Finish ChatGPT setup", detail: facts.reason, section: .chatgpt) }
            return .init(title: "Review sharing before Send", detail: "Your ChatGPT plan is selected. Requests go directly to OpenAI; Send checks the exact sharing scope.", section: .sharing)
        }
        if facts.mode == "manual" && ["custom", "gemini-cli"].contains(facts.provider) { return .init(title: "Choose a supported editing connection", detail: "This connection cannot send project data here. Use Claude Code or Codex, or continue manual editing.", section: .accounts) }
        #if targetEnvironment(macCatalyst)
        if facts.endpointEmpty { return .init(title: "Connect a companion", detail: "Enter the address and pairing token of an Arya companion, or use Continue with ChatGPT above to sign in with one tap.", section: .companion) }
        #elseif os(iOS)
        if facts.endpointEmpty { return .init(title: "Connect to your Mac", detail: "Enter the address and pairing token of Arya on your Mac. Or use Continue with ChatGPT above to sign in with one tap.", section: .companion) }
        #else
        if facts.endpointEmpty { return .init(title: "Turn on the assistant", detail: "Choose your account and sign in below, then turn on the helper to check its status.", section: .companion) }
        #endif
        if !facts.verified { return .init(title: "Reconnect the assistant", detail: "Restart the helper and reconnect below to check your saved account.", section: .companion) }
        if !facts.configured {
            if facts.mode == "auto" { return .init(title: "Review the available Auto pool", detail: facts.reason, section: .models) }
            if !facts.selectedAccountReady { return .init(title: "Check the selected account", detail: facts.reason, section: .accounts) }
            return .init(title: "Choose an available model or effort", detail: facts.reason, section: .models)
        }
        return .init(title: "Review sharing before Send", detail: "\(facts.routingLabel) is selected. Account connection is separate from permission; Send rechecks the exact scope.", section: .sharing)
    }
    private var setupSummary: SetupSummary {
        let row = assistant.providers.first { $0.string("id") == assistant.provider }
        let ready = assistant.accountStatusVerified && row?.flag("installed") == true && row?.flag("authenticated") == true && row?.flag("adapterSupported") == true && row?.flag("available") == true
        return Self.setupSummary(.init(working: assistant.isWorking, state: assistant.state, connecting: connecting, checking: assistant.checking, checkingKey: checkingSavedKey,
            provider: assistant.provider, mode: assistant.routingMode, endpointEmpty: assistant.endpoint.isEmpty,
            verified: assistant.accountStatusVerified, selectedAccountReady: ready, configured: assistant.configured,
            reason: assistant.reason, routingLabel: assistant.routingLabel))
    }
    private var setupIdentity: String {
        let pool = assistant.enabledModelKeys.map { JSON(any: Array($0).sorted()).text } ?? "null"
        return JSON(any: [assistant.provider, assistant.model, assistant.agent, assistant.routingMode, assistant.routingPriority, assistant.effort, assistant.catalogBound ? "catalog-bound" : "unbound", pool]).text
    }
    private var setupStatusIdentity: String {
        return JSON(any: [assistant.accountStatusVerified ? "verified" : "unverified", assistant.configured ? "configured" : "unconfigured", assistant.reason, JSON(any: assistant.providers).text, JSON(any: assistant.modelOptions).text]).text
    }
    private var setupDraftIdentity: String {
        #if os(macOS)
        return JSON(any: [normalizedEndpoint, model, agent, mobileEndpoint]).text
        #else
        return JSON(any: [normalizedEndpoint, model, agent]).text
        #endif
    }
    private struct SetupReceipt {
        let epoch: UUID
        let configuration: String
        let endpoint: String
        let status: String
        let draft: String
    }
    private var currentSetupReceipt: SetupReceipt {
        return SetupReceipt(epoch: viewEpoch, configuration: setupIdentity, endpoint: assistant.endpoint, status: setupStatusIdentity, draft: setupDraftIdentity)
    }
    private static func acceptsPublishedSetupResult(_ receipt: SetupReceipt, current: SetupReceipt, active: Bool) -> Bool {
        return active && receipt.epoch == current.epoch && receipt.configuration == current.configuration && receipt.endpoint == current.endpoint && receipt.status == current.status && receipt.draft == current.draft
    }
    private func isCurrentSetupReceipt(_ receipt: SetupReceipt) -> Bool {
        return Self.acceptsPublishedSetupResult(receipt, current: currentSetupReceipt, active: viewActive)
    }
    static let helperOpenedMessage = "Helper opened. Keep its Terminal window open and wait for the secure connection."
    private func visibleSetupResult(_ text: String?, key: String) -> String? {
        guard let text, !text.isEmpty, let receipt = resultReceipts[key], isCurrentSetupReceipt(receipt) else { return nil }
        return text
    }
    private func discardStaleSetupResults() {
        resultReceipts = resultReceipts.filter { isCurrentSetupReceipt($0.value) }
        results = results.filter { resultReceipts["section.\($0.key.rawValue)"] != nil }
        accountResults = accountResults.filter { resultReceipts["account.\($0.key)"] != nil }
        accountSignInResults = accountSignInResults.filter { resultReceipts["sign-in.\($0.key)"] != nil }
        if resultReceipts["launcher"] == nil { companionLauncherResult = "" }
        if resultReceipts["section.companion"] == nil { verifiedResultEndpoint = nil }
    }
    private struct SetupRequest {
        let id: UUID
        let epoch: UUID
        let configuration: String
        let endpoint: String
    }
    private static func acceptsSetupResult(_ request: SetupRequest, currentID: UUID?, currentEpoch: UUID, active: Bool, configuration: String, endpoint: String, cancelled: Bool) -> Bool {
        return !cancelled && active && request.id == currentID && request.epoch == currentEpoch && request.configuration == configuration && request.endpoint == endpoint
    }
    private func beginSetupRequest(_ section: SetupSection) -> SetupRequest {
        let request = SetupRequest(id: UUID(), epoch: viewEpoch, configuration: setupIdentity, endpoint: assistant.endpoint)
        resultRequests[section] = request.id
        results.removeValue(forKey: section)
        resultReceipts.removeValue(forKey: "section.\(section.rawValue)")
        return request
    }
    private func canPublishSetupResult(_ request: SetupRequest, section: SetupSection, expectedEndpoint: String, cancelled: Bool) -> Bool {
        let admitted = SetupRequest(id: request.id, epoch: request.epoch, configuration: request.configuration, endpoint: expectedEndpoint)
        return Self.acceptsSetupResult(admitted, currentID: resultRequests[section], currentEpoch: viewEpoch, active: viewActive, configuration: setupIdentity, endpoint: assistant.endpoint, cancelled: cancelled)
    }
    private func setResult(_ text: String, for section: SetupSection) {
        resultRequests.removeValue(forKey: section)
        if section == .companion { verifiedResultEndpoint = nil }
        results[section] = text
        resultReceipts["section.\(section.rawValue)"] = currentSetupReceipt
    }
    private func invalidateSetupChecks() {
        connectionTask?.cancel(); accountCheckTask?.cancel(); savedKeyTask?.cancel()
        connectionTask = nil; accountCheckTask = nil; savedKeyTask = nil
        savedKeyRequestID = nil; checkingSavedKey = false
        resultRequests.removeAll()
        if connectionRequestID != nil { token = "" }
        connectionRequestID = nil; connecting = false
        discardStaleSetupResults()
    }
    private func completeConnection(_ request: SetupRequest, address: String, error: String?, cancelled: Bool) {
        let expected = error == nil ? address : request.endpoint
        let publish = canPublishSetupResult(request, section: .companion, expectedEndpoint: expected, cancelled: cancelled)
        guard connectionRequestID == request.id else { return }
        token = ""; connecting = false; connectionRequestID = nil; connectionTask = nil
        guard publish else { return }
        if let error { setResult("Could not connect to \(address). \(error)", for: .companion) }
        else {
            needsPrivateToken = false
            setResult("Companion connection verified. Review the reported accounts next.", for: .companion)
            verifiedResultEndpoint = address
        }
    }
    private func connectCompanion() {
        guard !busy, canConnectCompanion else { return }
        let address = normalizedEndpoint, privateToken = token
        let request = beginSetupRequest(.companion)
        connectionRequestID = request.id; connecting = true
        connectionTask = Task {
            do {
                try await assistant.connectBridge(endpoint: address, token: privateToken.isEmpty ? nil : privateToken)
                completeConnection(request, address: address, error: nil, cancelled: Task.isCancelled)
            } catch is CancellationError {
                completeConnection(request, address: address, error: nil, cancelled: true)
            } catch {
                completeConnection(request, address: address, error: error.localizedDescription, cancelled: Task.isCancelled)
            }
        }
    }
    private func completeAccountCheck(_ request: SetupRequest, cancelled: Bool) {
        let publish = canPublishSetupResult(request, section: .accounts, expectedEndpoint: request.endpoint, cancelled: cancelled)
        guard resultRequests[.accounts] == request.id else { return }
        accountCheckTask = nil
        guard publish else { return }
        setResult(assistant.reason, for: .accounts)
    }
    private func checkAccounts() {
        guard !busy, !assistant.checking, !assistant.endpoint.isEmpty else { return }
        let request = beginSetupRequest(.accounts)
        accountCheckTask = Task {
            await refreshIfIdle(userInitiated: true)
            completeAccountCheck(request, cancelled: Task.isCancelled)
        }
    }
    #if os(macOS)
    private func completeSavedAPIKeyCheck(_ request: SetupRequest, cancelled: Bool) {
        let publish = canPublishSetupResult(request, section: .advanced, expectedEndpoint: request.endpoint, cancelled: cancelled)
        guard savedKeyRequestID == request.id else { return }
        savedKeyTask = nil; savedKeyRequestID = nil; checkingSavedKey = false
        guard publish else { return }
        setResult(assistant.reason, for: .advanced)
    }
    private func checkSavedAPIKey() {
        guard !busy, !assistant.checking else { return }
        let request = beginSetupRequest(.advanced)
        savedKeyRequestID = request.id; checkingSavedKey = true
        savedKeyTask = Task {
            await assistant.checkSavedConnection()
            completeSavedAPIKeyCheck(request, cancelled: Task.isCancelled)
        }
    }
    #endif
    private func navigateSetup(to section: SetupSection, proxy: ScrollViewProxy, receipt: SetupReceipt? = nil) {
        guard !busy, !assistant.checking else { return }
        if let receipt, !isCurrentSetupReceipt(receipt) { return }
        if section == .accounts { expandedAccounts.insert(assistant.provider) }
        if section == .advanced { advancedExpanded = true }
        proxy.scrollTo(section, anchor: .top)
    }
    private func nextButton(to section: SetupSection, proxy: ScrollViewProxy, receipt: SetupReceipt? = nil) -> some View {
        Button("Next: \(section.title)") { navigateSetup(to: section, proxy: proxy, receipt: receipt) }
            .frame(minHeight: 44).disabled(busy || assistant.checking)
    }
    @ViewBuilder private func inlineResult(_ section: SetupSection, next: SetupSection?, proxy: ScrollViewProxy) -> some View {
        if let result = visibleSetupResult(results[section], key: "section.\(section.rawValue)") {
            Text(result).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
            if let next { nextButton(to: next, proxy: proxy, receipt: resultReceipts["section.\(section.rawValue)"]) }
        }
    }

    private var selectedModel: [String: Any]? {
        assistant.modelOptions.first { $0.string("provider") == assistant.provider && ($0.string("id") == assistant.model || assistant.model.isEmpty && $0.flag("isDefault")) }
    }
    private var manualEfforts: [String] { selectedModel?["reasoningEfforts"] as? [String] ?? [] }
    private var normalizedEndpoint: String { endpoint.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var canConnectCompanion: Bool {
        !normalizedEndpoint.isEmpty && ((!needsPrivateToken && normalizedEndpoint == assistant.endpoint) || !token.isEmpty)
    }
    private var autoAvailabilityMessage: String? {
        if assistant.endpoint.isEmpty { return "Connect the companion to discover the models Auto can use." }
        if !assistant.accountStatusVerified { return "Retry the account and model check before enabling Auto." }
        if !assistant.routingSupported { return "This companion does not advertise Auto routing. Update it before enabling Auto." }
        if assistant.eligibleAutoModels.isEmpty { return "No eligible subscription models are available in the latest account check." }
        if assistant.autoModels.isEmpty { return "Select at least one model in the Auto pool before enabling Auto." }
        return nil
    }

    private var autoSetupAvailabilityMessage: String? {
        if assistant.endpoint.isEmpty { return "Connect the companion before setting up Auto." }
        if !assistant.accountStatusVerified { return "Retry the account and model check before setting up Auto." }
        if !assistant.routingSupported { return "Update the companion to a version that supports Auto, then retry the account and model check." }
        let eligible = Set(assistant.eligibleAutoModels.map(NativeAssistant.modelKey))
        if eligible.isEmpty { return "No eligible models are available. Sign in on the Mac running your companion and retry the account and model check." }
        if (assistant.enabledModelKeys ?? []).union(eligible).count > 256 { return "This pool would exceed 256 saved choices. Remove unwanted saved choices before setting up Auto." }
        return nil
    }

    private func enableEligibleModelsAndUseAuto() {
        guard !busy, !assistant.checking else { message = "Wait for the active request or account check to finish before setting up Auto."; return }
        if let issue = autoSetupAvailabilityMessage { message = issue; return }
        let eligible = Set(assistant.eligibleAutoModels.map(NativeAssistant.modelKey))
        guard !eligible.isEmpty else { message = "The eligible model list changed. Retry the account and model check before setting up Auto."; return }
        let keys = (assistant.enabledModelKeys ?? []).union(eligible)
        guard keys.count <= 256 else { message = "This pool would exceed 256 saved choices. Remove unwanted saved choices before setting up Auto."; return }
        do {
            try assistant.setRouting(mode: "auto", enabled: keys, effort: "", priority: "balanced")
            message = "Enabled \(eligible.count) eligible models and selected Auto · Balanced. Saved unavailable choices remain saved."
        } catch { message = error.localizedDescription }
    }

    var body: some View {
        ScrollViewReader { proxy in
            Form {
                Section {
                    VStack(alignment: .leading, spacing: 8) {
                        Label("Your direction. Editable results.", systemImage: "sparkles").font(.headline)
                        Text("AI is optional. Manual editing and native export work without an account.").font(.caption).foregroundStyle(.secondary)
                        Text(setupSummary.title).font(.subheadline.weight(.semibold))
                        Text(setupSummary.detail).font(.caption).foregroundStyle(.secondary)
                        if let section = setupSummary.section { nextButton(to: section, proxy: proxy) }
                    }.fixedSize(horizontal: false, vertical: true)
                }
                NativeChatGPTSettings(assistant: assistant).id(SetupSection.chatgpt)
                accountSettings(proxy: proxy).id(SetupSection.accounts)
                companionSettings(proxy: proxy).id(SetupSection.companion)
                requestSettings(proxy: proxy).id(SetupSection.models)
                sharingSettings(proxy: proxy).id(SetupSection.sharing)
                Section("Other connections") {
                    if !NativeChatGPT.supported {
                        Text(NativeChatGPT.unavailable).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    }
                    Text("Google retired individual-account Gemini CLI sign-in. Use Google Antigravity above. Existing Gemini preferences are preserved until you choose a new connection.")
                        .font(.caption).foregroundStyle(.secondary)
                    Text("Provider eligibility, available models and usage limits apply. Signing in does not establish remaining usage or an exact price.")
                        .font(.caption).foregroundStyle(.secondary)
                }
                advancedSettings(proxy: proxy).id(SetupSection.advanced)
            }.formStyle(.grouped)
        }
        .task {
            viewEpoch = UUID(); viewActive = true
            loadFields(); endpoint = assistant.endpoint; expandedAccounts.insert(assistant.provider)
            await refreshIfIdle()
        }
        .onChange(of: scenePhase) { previous, current in
            if current == .active && previous != .active { Task { await refreshIfIdle() } }
        }
        .onChange(of: assistant.provider) { _, _ in loadFields() }
        .onChange(of: setupIdentity) { _, _ in invalidateSetupChecks() }
        .onChange(of: setupStatusIdentity) { _, _ in discardStaleSetupResults() }
        .onChange(of: setupDraftIdentity) { _, _ in discardStaleSetupResults() }
        .onChange(of: assistant.configured) { _, configured in
            // Pairing finished, so the "wait for the secure connection" hint is stale.
            if configured && companionLauncherResult == Self.helperOpenedMessage { companionLauncherResult = "" }
        }
        .onChange(of: assistant.endpoint) { _, current in
            accountCheckTask?.cancel(); accountCheckTask = nil; resultRequests.removeValue(forKey: .accounts)
            endpoint = current; token = ""; needsPrivateToken = false
            discardStaleSetupResults()
        }
        .onDisappear { viewActive = false; viewEpoch = UUID(); invalidateSetupChecks(); key = ""; token = "" }
        .sheet(isPresented: $reviewingSharing) { NativeAssistantSharingReview(assistant: assistant) }
    }

    #if os(iOS)
    /// iPhone and iPad cannot run Claude Code, Codex or Antigravity, so setup offers only what works
    /// from the device: an Anthropic API key here, or a subscription app running on a Mac.
    private var phoneUsesAPIKey: Bool { assistant.provider == "anthropic" }
    private var phoneUsesMac: Bool { ["claude-code", "codex", "antigravity", "gemini-cli", "custom"].contains(assistant.provider) }

    private func phoneAccountSettings(proxy: ScrollViewProxy) -> some View {
        Group {
            Section("Other ways to connect") {
                Text("Nothing to install on this device. ChatGPT above signs in with one tap.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                Button {
                    do { try assistant.selectProvider("anthropic"); try assistant.setRouting(mode: "manual", effort: ""); loadFields() }
                    catch { message = error.localizedDescription }
                } label: {
                    Label("Claude on this device · Anthropic API key", systemImage: phoneUsesAPIKey ? "checkmark.circle.fill" : "circle")
                }.frame(minHeight: 44).disabled(busy)
                Button {
                    do {
                        if !phoneUsesMac { try assistant.selectProvider("claude-code") }
                        try assistant.setRouting(mode: "manual", effort: ""); loadFields()
                    } catch { message = error.localizedDescription }
                } label: {
                    #if targetEnvironment(macCatalyst)
                    Label("Your Claude or ChatGPT subscription · through a companion", systemImage: phoneUsesMac ? "checkmark.circle.fill" : "circle")
                    #else
                    Label("Your Claude or ChatGPT subscription · through your Mac", systemImage: phoneUsesMac ? "checkmark.circle.fill" : "circle")
                    #endif
                }.frame(minHeight: 44).disabled(busy)
                #if targetEnvironment(macCatalyst)
                Text("Anthropic does not let other apps sign in to Claude subscriptions. Use an Anthropic API key here, or Claude Code through a companion.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                #else
                Text("Anthropic does not let other apps sign in to Claude subscriptions. Use an Anthropic API key here, or Claude Code on your Mac.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                #endif
            }
            if phoneUsesAPIKey {
                Section("Add your Anthropic API key") {
                    Text("Requests go straight from this device to Anthropic. Anthropic bills API usage separately from a Claude subscription. The key stays in this device's Keychain.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    if assistant.apiConfigured { Label("API key saved on this device", systemImage: "checkmark.circle.fill").font(.caption) }
                    SecureField(assistant.apiConfigured ? "Replace Anthropic API key" : "Anthropic API key", text: $key)
                        .textContentType(.password).textInputAutocapitalization(.never).autocorrectionDisabled()
                        .frame(minHeight: 44).disabled(busy)
                    TextField("Anthropic API model ID", text: $model)
                        .textInputAutocapitalization(.never).autocorrectionDisabled()
                        .frame(minHeight: 44).disabled(busy)
                    Button("Save API key") {
                        defer { key = "" }
                        let targetModel = model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? (assistant.model.isEmpty ? Assistant.Configuration().model : assistant.model) : model
                        do { try assistant.update(apiKey: key, model: targetModel); loadFields(); message = "API key saved in this device's Keychain." }
                        catch { message = error.localizedDescription }
                    }.frame(minHeight: 44).disabled(key.isEmpty || busy)
                    Button("Save model") {
                        do { try assistant.update(apiKey: nil, model: model); loadFields(); message = "Anthropic API model saved." }
                        catch { message = error.localizedDescription }
                    }.frame(minHeight: 44).disabled(model.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || busy)
                    Link("Get an API key from Anthropic", destination: URL(string: "https://platform.claude.com/settings/keys")!).frame(minHeight: 44)
                    if assistant.apiConfigured {
                        Button("Remove API key", role: .destructive) {
                            do { try assistant.removeAPIKey(); message = "API key removed." }
                            catch { message = error.localizedDescription }
                        }.frame(minHeight: 44).disabled(busy)
                    }
                    if !message.isEmpty { Text(message).font(.caption).fixedSize(horizontal: false, vertical: true) }
                }
            } else if phoneUsesMac {
                #if targetEnvironment(macCatalyst)
                Section("Use a subscription through a companion") {
                    Text("An Arya companion runs the app you choose with your own account sign-in. Connect to it below.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    ForEach(["claude-code", "codex", "antigravity"], id: \.self) { id in
                        Button {
                            do { try assistant.selectProvider(id); try assistant.setRouting(mode: "manual", effort: ""); loadFields() }
                            catch { message = error.localizedDescription }
                        } label: {
                            Label(id == "claude-code" ? "Claude Code · Claude account" : id == "codex" ? "Codex · ChatGPT account" : "Google Antigravity · Google account", systemImage: assistant.provider == id ? "checkmark.circle.fill" : "circle")
                        }.frame(minHeight: 44).disabled(busy)
                    }
                    DisclosureGroup("Account and model details") {
                        ForEach(["claude-code", "codex", "antigravity"], id: \.self) { id in accountRow(id, proxy: proxy) }
                    }
                    if !message.isEmpty { Text(message).font(.caption).fixedSize(horizontal: false, vertical: true) }
                    inlineResult(.accounts, next: assistant.accountStatusVerified ? .models : nil, proxy: proxy)
                }
                #else
                Section("Use a subscription from your Mac") {
                    Text("Arya on your Mac runs the app you choose with your own account sign-in. Connect this device to it below.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    ForEach(["claude-code", "codex", "antigravity"], id: \.self) { id in
                        Button {
                            do { try assistant.selectProvider(id); try assistant.setRouting(mode: "manual", effort: ""); loadFields() }
                            catch { message = error.localizedDescription }
                        } label: {
                            Label(id == "claude-code" ? "Claude Code · Claude account" : id == "codex" ? "Codex · ChatGPT account" : "Google Antigravity · Google account", systemImage: assistant.provider == id ? "checkmark.circle.fill" : "circle")
                        }.frame(minHeight: 44).disabled(busy)
                    }
                    DisclosureGroup("Account and model details") {
                        ForEach(["claude-code", "codex", "antigravity"], id: \.self) { id in accountRow(id, proxy: proxy) }
                    }
                    if !message.isEmpty { Text(message).font(.caption).fixedSize(horizontal: false, vertical: true) }
                    inlineResult(.accounts, next: assistant.accountStatusVerified ? .models : nil, proxy: proxy)
                }
                #endif
            }
        }
    }
    #endif

    @ViewBuilder private func accountSettings(proxy: ScrollViewProxy) -> some View {
        #if os(iOS)
        phoneAccountSettings(proxy: proxy)
        #else
        desktopAccountSettings(proxy: proxy)
        #endif
    }

    private func desktopAccountSettings(proxy: ScrollViewProxy) -> some View {
        let selected = assistant.providers.first { $0.string("id") == assistant.provider }
        let known = assistant.accountStatusVerified
        let installed = known ? selected?["installed"] as? Bool : nil
        let signedIn = known ? selected?["authenticated"] as? Bool : nil
        return Group {
            Section("1. Choose your assistant") {
                ForEach(["claude-code", "codex", "antigravity"], id: \.self) { id in
                    Button {
                        do { try assistant.selectProvider(id); try assistant.setRouting(mode: "manual", effort: ""); loadFields() }
                        catch { message = error.localizedDescription }
                    } label: {
                        Label(id == "claude-code" ? "Claude Code · Claude account" : id == "codex" ? "Codex · ChatGPT account" : "Google Antigravity · Google account", systemImage: assistant.provider == id ? "checkmark.circle.fill" : "circle")
                    }.frame(minHeight: 44).disabled(busy)
                }
                Text(installed == true ? "\(assistant.providerName) is installed." : installed == false ? "Install \(assistant.providerName), then refresh status." : "Installation status will be checked when you turn on the assistant.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                if ["claude-code", "codex", "antigravity"].contains(assistant.provider) {
                Link("Install \(assistant.providerName)", destination: URL(string: assistant.provider == "codex" ? "https://developers.openai.com/codex/cli/" : assistant.provider == "antigravity" ? "https://antigravity.google/docs/getting-started/?tab=cli" : "https://code.claude.com/docs/en/setup")!)
                    .buttonStyle(.bordered).frame(minHeight: 44)
                } else if assistant.provider == "gemini-cli" {
                    Link("Install Gemini CLI", destination: URL(string: "https://geminicli.com/docs/get-started/installation/")!)
                        .buttonStyle(.bordered).frame(minHeight: 44)
                } else if assistant.provider == "chatgpt" {
                    Text("Your ChatGPT plan is selected above. Choose one of these apps to switch.").font(.caption).foregroundStyle(.secondary)
                } else {
                    Text("For the Anthropic API, add your API key in Advanced. API requests are billed separately.").font(.caption).foregroundStyle(.secondary)
                }
            }
            Section("2. Sign in") {
                Text(assistant.provider == "gemini-cli" ? "Gemini CLI individual sign-in is retired. Choose Google Antigravity." : signedIn == true ? "Signed in. Confirmed by the provider’s CLI." : assistant.provider == "antigravity" ? "Sign in to Arya’s separate Antigravity profile. Your normal CLI settings stay separate; extra AI credits are disabled." : "Sign in through the provider’s own account flow. Your credentials stay with the provider.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                #if os(macOS)
                Button("Sign in to \(assistant.providerName)") {
                    do { try assistant.launchSignIn(); message = "Complete sign-in in the provider’s window, then turn on the assistant or refresh status." }
                    catch { message = error.localizedDescription }
                    accountSignInResults[assistant.provider] = message
                    resultReceipts["sign-in.\(assistant.provider)"] = currentSetupReceipt
                }.frame(minHeight: 44).disabled(busy || installed == false || !["claude-code", "codex", "antigravity"].contains(assistant.provider))
                if let result = visibleSetupResult(accountSignInResults[assistant.provider], key: "sign-in.\(assistant.provider)") {
                    Text(result).font(.caption).fixedSize(horizontal: false, vertical: true)
                }
                #elseif targetEnvironment(macCatalyst)
                Text("CLI accounts run through a companion. Pair below, or add an Anthropic API key in Advanced (billed separately).")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                #else
                Text("CLI accounts run on your Mac. Pair below, or add an Anthropic API key in Advanced (billed separately).")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                #endif
                DisclosureGroup("Account and model details") {
                    ForEach(["claude-code", "codex", "antigravity"], id: \.self) { id in accountRow(id, proxy: proxy) }
                }
                if !message.isEmpty { Text(message).font(.caption).fixedSize(horizontal: false, vertical: true) }
                inlineResult(.accounts, next: assistant.accountStatusVerified ? .models : nil, proxy: proxy)
            }
        }
    }

    private func sharingSettings(proxy: ScrollViewProxy) -> some View {
        Section("Sharing before Send") {
            Text("Review the exact AI recipients, companion destination and project data before sending. Permission is separate from account connection and applies to the disclosed scope.")
                .font(.caption).foregroundStyle(.secondary)
            Button("Review sharing permission") {
                do { try assistant.reviewSharing(); reviewingSharing = true; setResult("Sharing review opened. No request has been sent.", for: .sharing) }
                catch { setResult(error.localizedDescription, for: .sharing) }
            }.frame(minHeight: 44).disabled(busy || !assistant.configured)
            if assistant.hasSavedSharingPermission {
                Text("Permission is saved for a previously approved scope. Send checks whether it matches the current recipients, models, destination and credentials.")
                    .font(.caption).foregroundStyle(.secondary)
                Button("Withdraw permission and stop", role: .destructive) {
                    assistant.revokeSharing()
                    setResult("AI sharing permission withdrawn. Review any committed edits and confirm the active run stops.", for: .sharing)
                }.frame(minHeight: 44)
            }
            Text("Withdrawal blocks further assistant sends and asks the active agent to stop. It cannot delete data already received by a provider or companion. Manual editing and undo remain available.")
                .font(.caption).foregroundStyle(.secondary)
            inlineResult(.sharing, next: nil, proxy: proxy)
            Text("Return to your draft and press Send when you choose. Sharing review and Next never send a request.")
                .font(.caption).foregroundStyle(.secondary)
        }
    }

    private func accountRow(_ id: String, proxy: ScrollViewProxy) -> some View {
        let row = assistant.providers.first { $0.string("id") == id }
        let models = assistant.modelOptions.filter { $0.string("provider") == id }
        let reportedDefault = models.first { $0.flag("isDefault") }
        let selectionLabel = reportedDefault.map { "Use \($0.string("name", $0.string("id")))" } ?? (id == "codex" ? "Choose Codex model below" : "Use Claude Code default")
        let known = row != nil && assistant.accountStatusVerified
        let installed = row?["installed"] as? Bool
        let authenticated = row?["authenticated"] as? Bool
        let supported = row?["adapterSupported"] as? Bool
        let ready = assistant.accountStatusVerified && installed == true && authenticated == true && supported == true && row?["available"] as? Bool == true
        return DisclosureGroup(isExpanded: Binding(get: { expandedAccounts.contains(id) }, set: { expanded in
            if expanded { expandedAccounts.insert(id) } else { expandedAccounts.remove(id) }
        })) {
            VStack(alignment: .leading, spacing: 10) {
                if !assistant.accountStatusVerified && row != nil {
                    Text("The latest account check is unavailable. These are previous results; retry before using this connection.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
                statusRow("Installation", value: known ? installed.map { $0 ? "Installed on companion Mac" : "Install required" } ?? "Not checked" : "Not checked", confirmed: known && installed == true)
                statusRow("Sign-in", value: known ? authenticated.map { $0 ? "Provider reports signed in" : "Sign-in required" } ?? "Not checked" : "Not checked", confirmed: known && authenticated == true)
                statusRow("Editing tools", value: ready ? "Editing available" : supported == false || row?["available"] as? Bool == false ? "Unavailable" : "Not verified", confirmed: ready)
                statusRow("Model discovery", value: models.isEmpty ? "No verified models listed" : "\(models.count) eligible models listed", confirmed: !models.isEmpty)
                if let reason = row?.string("catalogReason"), !reason.isEmpty {
                    Text(reason).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
                if let reason = row?.string("reason"), !reason.isEmpty && !ready {
                    Text(reason).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
                if id == "claude-code" {
                    #if targetEnvironment(macCatalyst)
                    Text("Anthropic does not let other apps offer Claude sign-in without its approval, so Arya has no Claude sign-in button. Sign in to Claude Code where your companion runs. Arya runs it there and never sees your password or tokens.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    #elseif os(iOS)
                    Text("Anthropic does not let other apps offer Claude sign-in without its approval, so Arya has no Claude sign-in button. Sign in to Claude Code on your Mac. Arya there runs it and never sees your password or tokens.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    #else
                    Text("Anthropic does not let other apps offer Claude sign-in without its approval, so Arya has no Claude sign-in button. Install Claude Code and sign in to it yourself. Arya runs it where it is installed and never sees your password or tokens.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    #endif
                    Text("Claude Code's provider default remains a manual choice when no verified account model list is available.")
                        .font(.caption).foregroundStyle(.secondary)
                } else if id == "antigravity" {
                    Text("Use Google sign-in in Arya’s separate Antigravity profile. Only the two project tools are available, and extra AI credits are disabled. Choose a listed model below; image capabilities and prices are not reported by the CLI.")
                        .font(.caption).foregroundStyle(.secondary)
                } else {
                    Text("Use the official Codex sign-in with ChatGPT. Model choices appear after this companion discovers your eligible account models.")
                        .font(.caption).foregroundStyle(.secondary)
                }
                #if os(macOS)
                Link("Installation instructions", destination: URL(string: id == "claude-code" ? "https://code.claude.com/docs/en/setup" : id == "antigravity" ? "https://antigravity.google/docs/getting-started/?tab=cli" : "https://developers.openai.com/codex/cli/")!)
                    .frame(minHeight: 44, alignment: .leading)
                Button("Open official \(NativeAssistant.providerName(id)) sign-in") {
                    do {
                        try assistant.launchSignIn(provider: id)
                        message = "The provider's CLI sign-in opens in Terminal. Complete it there; Arya will check the paired companion when you return. Opening Terminal does not confirm sign-in."
                    } catch { message = error.localizedDescription }
                    accountSignInResults[id] = message
                    resultReceipts["sign-in.\(id)"] = currentSetupReceipt
                }.frame(minHeight: 44).disabled(busy)
                if let result = visibleSetupResult(accountSignInResults[id], key: "sign-in.\(id)") {
                    Text(result).font(.caption).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    nextButton(to: .accounts, proxy: proxy, receipt: resultReceipts["sign-in.\(id)"])
                }
                #elseif targetEnvironment(macCatalyst)
                Text("This CLI runs through a companion outside the App Store sandbox. Sign in to it where your companion runs.")
                    .font(.caption).foregroundStyle(.secondary)
                #else
                Text("This app runs on your Mac, not on this device. Sign in to it there.")
                    .font(.caption).foregroundStyle(.secondary)
                #endif
                Button(selectionLabel) {
                    do {
                        if let reportedDefault {
                            try assistant.chooseModel(reportedDefault)
                            message = "Selected \(NativeAssistant.providerName(id)) with \(reportedDefault.string("name", reportedDefault.string("id")))."
                        } else if ["claude-code", "antigravity"].contains(id) {
                            try assistant.selectProvider(id)
                            try assistant.update(apiKey: nil, model: "")
                            try assistant.setRouting(mode: "manual", effort: "")
                            message = "Selected \(NativeAssistant.providerName(id)) with its configured default model."
                        }
                        loadFields()
                    } catch { message = error.localizedDescription }
                    accountResults[id] = message
                    resultReceipts["account.\(id)"] = currentSetupReceipt
                }.frame(minHeight: 44).disabled(busy || assistant.checking || !ready || id == "codex" && reportedDefault == nil)
                if let result = visibleSetupResult(accountResults[id], key: "account.\(id)") {
                    Text(result).font(.caption).textSelection(.enabled).fixedSize(horizontal: false, vertical: true)
                    if ready && assistant.provider == id { nextButton(to: .models, proxy: proxy, receipt: resultReceipts["account.\(id)"]) }
                }
                if id == "codex" && reportedDefault == nil && !models.isEmpty {
                    Text("Codex did not report a default model. Choose an exact available model in Model and routing below.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }.padding(.vertical, 8)
        } label: {
            VStack(alignment: .leading, spacing: 4) {
                Text(id == "claude-code" ? "Claude Code · Claude account" : id == "codex" ? "Codex · ChatGPT account" : "Google Antigravity · Google account").font(.body.weight(.medium))
                Text(accountSummary(id, known: known, ready: ready, installed: installed, authenticated: authenticated, modelCount: models.count))
                    .font(.caption).foregroundStyle(.secondary)
            }.frame(minHeight: 44, alignment: .leading)
        }
    }

    private func accountSummary(_ id: String, known: Bool, ready: Bool, installed: Bool?, authenticated: Bool?, modelCount: Int) -> String {
        guard known else { return "Not checked" }
        if ready {
            if modelCount > 0 { return "Connected · models available" }
            return id == "claude-code" ? "Connected · provider default" : "Connected · model check needed"
        }
        if installed == false { return "Installation needed" }
        if authenticated == false { return "Sign-in needed" }
        return "Editing connection unavailable"
    }

    private func statusRow(_ title: String, value: String, confirmed: Bool) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Label(title, systemImage: confirmed ? "checkmark.circle" : "circle.dashed").font(.caption.weight(.medium))
            Text(value).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }.accessibilityElement(children: .combine)
    }

    private func requestSettings(proxy: ScrollViewProxy) -> some View {
        Section("Model preferences") {
            Picker("Selection", selection: Binding(get: { assistant.routingMode }, set: { value in
                do { try assistant.setRouting(mode: value, effort: value == "auto" ? "" : nil); setResult("Selected \(assistant.routingLabel). Review sharing for this route.", for: .models) }
                catch { setResult(error.localizedDescription, for: .models) }
            })) {
                Text("Manual").tag("manual")
                Text("Auto").tag("auto").disabled(autoAvailabilityMessage != nil)
            }.disabled(busy || assistant.checking).frame(minHeight: 44)
            if let autoAvailabilityMessage {
                Text(autoAvailabilityMessage).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            if assistant.routingMode == "auto" {
                Picker("Auto priority", selection: Binding(get: { assistant.routingPriority }, set: { value in
                    do { try assistant.setRouting(mode: "auto", effort: "", priority: value); setResult("Selected \(assistant.routingLabel). Review sharing for this route.", for: .models) }
                    catch { setResult(error.localizedDescription, for: .models) }
                })) {
                    ForEach(NativeAssistantRoutingPolicy.priorities, id: \.self) { value in
                        Text(NativeAssistantRoutingPolicy.priorityLabel(value)).tag(value)
                    }
                }.frame(minHeight: 44).disabled(busy || assistant.checking)
                Text("Balanced follows the request's scope. Speed and Quality prefer models described by the provider for those tasks. These are estimates, not measured benchmarks.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                Text("Auto uses the subscription pool and excludes models reported as requiring additional credits. Arya does not enable API billing. Exact price and remaining allowance are not reported; provider usage settings still apply.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            if assistant.routingMode == "manual" {
                Menu {
                    ForEach(Array(Set(assistant.modelOptions.map { $0.string("provider") })).sorted(), id: \.self) { provider in
                        let options = assistant.modelOptions.filter { $0.string("provider") == provider }
                        if !options.isEmpty {
                            Section(provider == "custom" ? "Custom agent · editing unavailable here" : NativeAssistant.providerName(provider)) {
                                ForEach(Array(options.enumerated()), id: \.offset) { _, item in
                                    Button(item.string("name", item.string("id"))) {
                                        do { try assistant.chooseModel(item); loadFields(); setResult("Selected \(assistant.routingLabel). Review sharing for this route.", for: .models) }
                                        catch { setResult(error.localizedDescription, for: .models) }
                                    }
                                }
                            }
                        }
                    }
                } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("Model").font(.caption).foregroundStyle(.secondary)
                        Label(assistant.routingLabel, systemImage: "chevron.up.chevron.down")
                    }.frame(minHeight: 44, alignment: .leading)
                }.disabled(busy || assistant.checking || assistant.modelOptions.isEmpty)
                if assistant.modelOptions.isEmpty {
                    Text("No verified model list is available yet. Connect an account and retry; the account row offers its provider default where supported.")
                        .font(.caption).foregroundStyle(.secondary)
                }
                if !manualEfforts.isEmpty {
                    Picker("Reasoning effort", selection: Binding(get: { assistant.effort }, set: { value in
                        do { try assistant.setRouting(mode: "manual", effort: value); setResult("Reasoning effort saved. Review sharing for this route.", for: .models) }
                        catch { setResult(error.localizedDescription, for: .models) }
                    })) {
                        Text("Provider default").tag("")
                        ForEach(manualEfforts, id: \.self) { value in Text(value).tag(value) }
                    }.frame(minHeight: 44).disabled(busy || assistant.checking)
                }
            }
            Button("Enable eligible models and use Auto") { enableEligibleModelsAndUseAuto(); setResult(message, for: .models) }
                .frame(minHeight: 44).disabled(busy || assistant.checking || autoSetupAvailabilityMessage != nil)
                .accessibilityHint("Adds currently eligible subscription models to your saved pool and selects Auto with Balanced routing")
            Text("This adds the currently eligible models and keeps saved unavailable choices. Your provider may still apply plan access and usage limits. If models are missing or access expires, sign in on the companion Mac and retry the account and model check.")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            if let issue = autoSetupAvailabilityMessage {
                Text(issue).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            DisclosureGroup("Auto model pool · \(assistant.autoModels.count) enabled and eligible") {
                if !assistant.agent.isEmpty {
                    Text("Your named Claude agent limits Auto to Claude Code models. Clear that choice in Advanced to use the other connected accounts.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
                Text("Auto chooses one model for each request from this exact pool. Its task-fit estimate uses provider descriptions; it cannot guarantee the lowest cost or the best result. API billing and models marked as requiring additional credits are excluded.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                if assistant.routingMode == "auto" && assistant.autoModels.count == 1 {
                    Text("Switch to Manual before removing the last selected Auto model.")
                        .font(.caption).foregroundStyle(.secondary)
                }
                ForEach(Array(assistant.eligibleAutoModels.enumerated()), id: \.offset) { _, item in
                    Toggle(isOn: Binding(get: { assistant.autoModels.contains { NativeAssistant.modelKey($0) == NativeAssistant.modelKey(item) } }, set: { enabled in
                        var keys = assistant.enabledModelKeys ?? Set(assistant.eligibleAutoModels.map(NativeAssistant.modelKey))
                        if enabled { keys.insert(NativeAssistant.modelKey(item)) } else { keys.remove(NativeAssistant.modelKey(item)) }
                        do { try assistant.setRouting(mode: assistant.routingMode, enabled: keys); setResult("Auto pool saved. Review sharing for this pool.", for: .models) }
                        catch { setResult(error.localizedDescription, for: .models) }
                    })) {
                        VStack(alignment: .leading, spacing: 3) {
                            Text(item.string("name", item.string("id")))
                            Text("\(NativeAssistant.providerName(item.string("provider"))) · \(item.string("id"))").font(.caption).foregroundStyle(.secondary)
                            if !item.string("description").isEmpty {
                                Text(item.string("description")).font(.caption).foregroundStyle(.secondary)
                            }
                            Text(item["additionalSpend"] as? Bool == false ? "Provider reports no additional credits required" : "Additional credits requirement not reported")
                                .font(.caption).foregroundStyle(.secondary)
                        }.fixedSize(horizontal: false, vertical: true)
                    }
                    .toggleStyle(SubscriptionModelToggleStyle())
                    .frame(minHeight: 44).disabled(busy || assistant.checking || assistant.routingMode == "auto" && assistant.autoModels.count == 1 && assistant.autoModels.contains { NativeAssistant.modelKey($0) == NativeAssistant.modelKey(item) })
                }
                if assistant.eligibleAutoModels.isEmpty {
                    Text("No eligible subscription models. Retry model discovery after connecting the companion.").font(.caption).foregroundStyle(.secondary)
                }
                unavailableSavedModelRows
            }
            inlineResult(.models, next: assistant.configured ? .sharing : nil, proxy: proxy)
            Text("Exact price and remaining allowance: not reported. Check your provider account for usage.")
                .font(.caption).foregroundStyle(.secondary)
        }
    }

    private struct SavedAutoModel: Identifiable {
        let id: String
        let provider: String
        let model: String
        let reason: String
    }

    private struct SavedAutoModelFacts {
        let provider: String
        let model: String
        let namedAgent: Bool
        let verified: Bool
        let accountPresent: Bool
        let installed: Bool?
        let authenticated: Bool?
        let adapterSupported: Bool?
        let accountAvailable: Bool?
        let modelSelectionSupported: Bool?
        let accountReason: String
        let catalogPresent: Bool
        let catalogComplete: Bool
        let catalogFresh: Bool
        let catalogReason: String
        let modelPresent: Bool
        let modelHidden: Bool
        let modelListed: Bool?
        let modelAvailable: Bool?
        let modelRetired: Bool
        let imageSupported: Bool
        let additionalSpend: Bool?
    }

    private func savedAutoModelReason(_ facts: SavedAutoModelFacts) -> String {
        if facts.provider.isEmpty || facts.model.isEmpty { return "This saved entry does not contain a provider and exact model ID." }
        if facts.provider != "claude-code" && facts.provider != "codex" { return "This provider is excluded from native Auto. Subscription access and billing are not assumed." }
        if facts.namedAgent && facts.provider != "claude-code" { return "Your named Claude agent limits Auto to Claude Code models. This choice stays saved until you remove it." }
        if !facts.verified { return "The current account check is unavailable. Retry discovery; this saved choice is not currently eligible." }
        if !facts.accountPresent { return "The companion did not report this provider in the current account check." }
        if facts.installed == false { return "The companion reports that this provider is not installed." }
        if facts.authenticated == false { return "The companion reports that this provider needs sign-in." }
        if facts.adapterSupported == false || facts.accountAvailable == false || facts.modelSelectionSupported == false {
            return facts.accountReason.isEmpty ? "The companion reports that editing or exact model selection is unavailable for this provider." : facts.accountReason
        }
        if facts.authenticated != true || facts.adapterSupported != true || facts.accountAvailable != true || facts.modelSelectionSupported != true { return "The current account check does not verify sign-in, editing and exact model selection for this provider." }
        if !facts.catalogPresent || !facts.catalogComplete {
            return facts.catalogReason.isEmpty ? "The provider has not supplied a complete model catalog. Retry discovery." : facts.catalogReason
        }
        if !facts.catalogFresh { return "The model catalog is stale or its check time is unavailable. Refresh discovery before using this choice." }
        if !facts.modelPresent { return "This exact model is absent from the fresh provider catalog." }
        if facts.modelHidden { return "The provider marks this model as hidden in the fresh catalog." }
        if facts.modelListed == false { return "This exact model is not listed in the fresh provider catalog." }
        if facts.modelAvailable == false { return "The provider marks this exact model as unavailable in the fresh catalog." }
        if facts.modelAvailable != true { return "The fresh catalog does not verify availability for this exact model." }
        if facts.modelRetired { return "The provider reports that this model has retired." }
        if facts.additionalSpend == true { return "The provider reports additional usage credits. Native Auto excludes this model." }
        if !facts.imageSupported { return "Frame inspection support is unknown or unavailable for this model. Native Auto requires it." }
        return "This saved choice is not eligible for the current Auto pool. Refresh discovery to check it again."
    }

    private var unavailableSavedModels: [SavedAutoModel] {
        guard let keys = assistant.enabledModelKeys else { return [] }
        let eligible = Set(assistant.eligibleAutoModels.map(NativeAssistant.modelKey))
        let now = Date().timeIntervalSince1970 * 1000
        return keys.sorted().filter { !eligible.contains($0) }.map { key in
            let parts = key.split(separator: ":", maxSplits: 1, omittingEmptySubsequences: false)
            let provider = parts.count == 2 ? String(parts[0]) : ""
            let model = parts.count == 2 ? String(parts[1]) : key
            let account = assistant.providers.first { $0.string("id") == provider }
            let catalog = assistant.catalogs.first { $0.string("provider") == provider }
            let item = (catalog?["models"] as? [[String: Any]] ?? []).first { $0.string("provider") == provider && $0.string("id") == model }
            let checkedAt = catalog?["checkedAt"] as? Double
            let fresh = checkedAt.map { $0.isFinite && $0 <= now + 5_000 && now - $0 < 300_000 } ?? false
            let retired = (item?["retirementAt"] as? Double).map { $0 <= now } ?? false
            let facts = SavedAutoModelFacts(provider: provider, model: model, namedAgent: !assistant.agent.isEmpty,
                verified: assistant.accountStatusVerified, accountPresent: account != nil,
                installed: account?["installed"] as? Bool, authenticated: account?["authenticated"] as? Bool,
                adapterSupported: account?["adapterSupported"] as? Bool, accountAvailable: account?["available"] as? Bool,
                modelSelectionSupported: account?["modelSelectionSupported"] as? Bool, accountReason: account?.string("reason") ?? "",
                catalogPresent: catalog != nil, catalogComplete: catalog?["complete"] as? Bool == true,
                catalogFresh: fresh, catalogReason: account?.string("catalogReason") ?? "",
                modelPresent: item != nil, modelHidden: item?["hidden"] as? Bool == true, modelListed: item?["listed"] as? Bool,
                modelAvailable: item?["available"] as? Bool, modelRetired: retired,
                imageSupported: (item?["inputModalities"] as? [String] ?? []).contains("image"), additionalSpend: item?["additionalSpend"] as? Bool)
            return SavedAutoModel(id: key, provider: provider, model: model, reason: savedAutoModelReason(facts))
        }
    }

    private var unavailableRemovalNeedsManual: Bool {
        assistant.routingMode == "auto" && (!assistant.routingSupported || assistant.autoModels.isEmpty)
    }

    @ViewBuilder private var unavailableSavedModelRows: some View {
        let rows = unavailableSavedModels
        let useManual = unavailableRemovalNeedsManual
        if !rows.isEmpty {
            Text("Saved choices unavailable for Auto").font(.caption.weight(.semibold))
            Text("These choices remain saved, but Auto cannot use them now. Other saved choices stay unchanged when you remove one.")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            if useManual {
                Text("Auto is unavailable. The removal button explicitly switches to Manual so you can update these saved choices.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            ForEach(rows) { row in
                VStack(alignment: .leading, spacing: 5) {
                    Text("\(row.provider.isEmpty ? "Saved entry" : NativeAssistant.providerName(row.provider)) · \(row.model)")
                        .font(.caption.weight(.medium)).textSelection(.enabled)
                    Text(row.reason).font(.caption).foregroundStyle(.secondary)
                    Button(useManual ? "Remove and use Manual" : "Remove saved choice") {
                        removeUnavailableSavedModel(row.id, useManual: useManual); setResult(message, for: .models)
                    }.frame(minHeight: 44).disabled(busy || assistant.checking)
                }.fixedSize(horizontal: false, vertical: true).padding(.vertical, 4)
            }
            Text("Exact price and remaining allowance for these saved choices are not reported. Removing a choice does not change your provider account or its billing.")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
        }
    }

    private func removeUnavailableSavedModel(_ key: String, useManual: Bool) {
        guard !busy, !assistant.checking else { return }
        guard var keys = assistant.enabledModelKeys, keys.contains(key) else { message = "The saved pool changed. Review its current choices before removing one."; return }
        guard !assistant.eligibleAutoModels.contains(where: { NativeAssistant.modelKey($0) == key }) else {
            message = "This model is eligible again. Use its Auto toggle to change the current pool."; return
        }
        guard !unavailableRemovalNeedsManual || useManual else {
            message = "Auto is now unavailable. Review the pool and choose Remove and use Manual to update this saved choice."; return
        }
        keys.remove(key)
        do {
            try assistant.setRouting(mode: useManual ? "manual" : assistant.routingMode, enabled: keys)
            message = useManual ? "Saved choice removed and Manual selected. Other saved model choices are unchanged." : "Saved choice removed. Other saved model choices are unchanged."
        } catch { message = error.localizedDescription }
    }

    @ViewBuilder private func companionSettings(proxy: ScrollViewProxy) -> some View {
        #if targetEnvironment(macCatalyst)
        // A saved pairing stays manageable even after switching to ChatGPT, an API key or Auto.
        if phoneUsesMac || !assistant.endpoint.isEmpty || assistant.routingMode == "auto" { Section("Connect a companion") { companionContent(proxy: proxy) } }
        #elseif os(iOS)
        // A saved pairing stays manageable even after switching to ChatGPT, an API key or Auto.
        if phoneUsesMac || !assistant.endpoint.isEmpty || assistant.routingMode == "auto" { Section("Connect to your Mac") { companionContent(proxy: proxy) } }
        #else
        Section("3. Turn on the assistant") { companionContent(proxy: proxy) }
        #endif
    }

    @ViewBuilder private func companionContent(proxy: ScrollViewProxy) -> some View {
            #if os(iOS)
            if let offer = assistant.mobileCompanionOffer {
                VStack(alignment: .leading, spacing: 8) {
                    Text("Review supplied companion address").font(.headline)
                    Text(offer.endpoint).textSelection(.enabled)
                    Text("Confirm this full address with the trusted person running the Mac companion. The link provides no token and does not verify the host or connect this device.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    Button("Use this address") {
                        guard !busy, assistant.mobileCompanionOffer == offer else { return }
                        endpoint = offer.endpoint; token = ""; needsPrivateToken = true
                        assistant.dismissMobileCompanionOffer(offer)
                        setResult("Address filled for review. Enter its pairing token privately, then connect. Your saved companion remains in use until the new connection is verified.", for: .companion)
                    }.frame(minHeight: 44).disabled(busy)
                    Button("Dismiss address offer", role: .cancel) { assistant.dismissMobileCompanionOffer(offer) }.frame(minHeight: 44)
                }
            }
            #endif
            #if os(macOS)
            Text("A small Terminal helper window runs the provider’s official CLI outside Arya’s sandbox and must stay open.")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Button(assistant.endpoint.isEmpty ? "Turn on the assistant" : "Restart helper and reconnect") {
                connecting = true
                connectionTask = Task {
                    defer { connecting = false; connectionTask = nil }
                    do { try await assistant.restartBridge(); message = Self.helperOpenedMessage }
                    catch { message = error.localizedDescription }
                    companionLauncherResult = message
                    resultReceipts["launcher"] = currentSetupReceipt
                }
            }.frame(minHeight: 44).disabled(busy)
                .accessibilityLabel(assistant.endpoint.isEmpty ? "Turn on the assistant" : "Restart helper and reconnect")
            if let result = visibleSetupResult(companionLauncherResult, key: "launcher") { Text(result).font(.caption).fixedSize(horizontal: false, vertical: true) }
            Text(assistant.configured ? "Assistant is on. \(assistant.providerName) is ready." : assistant.checking ? "Checking account status…" : "\(assistant.providerName): setup needed.")
                .font(.caption).foregroundStyle(.secondary)
            Button(assistant.checking ? "Checking…" : "Refresh status") { checkAccounts() }
                .frame(minHeight: 44).disabled(busy || assistant.checking || assistant.endpoint.isEmpty)
                .accessibilityLabel(assistant.checking ? "Checking account status" : "Refresh assistant status")
            DisclosureGroup("Advanced") {
            Text(assistant.bridgeRuntimeDescription).font(.caption).foregroundStyle(.secondary)
            #if DEBUG
            Link("Node.js installation for source builds", destination: URL(string: "https://nodejs.org/en/download")!)
            #endif
            manualCompanionSettings(proxy: proxy)
            mobilePairingGuide
            }
            #elseif targetEnvironment(macCatalyst)
            Text("Enter the secure HTTPS address and pairing token of your Arya companion. An address link does not connect or include a token.")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Text("A localhost address points to this Mac. AI sharing is reviewed separately before Send.")
                .font(.caption).foregroundStyle(.secondary)
            #else
            Text("Enter the secure HTTPS address and pairing token of Arya on your Mac. An address link does not connect this device or include a token.")
                .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            Text("A localhost address points to this device. AI sharing is reviewed separately before Send.")
                .font(.caption).foregroundStyle(.secondary)
            #endif
            #if os(iOS)
            manualCompanionSettings(proxy: proxy)
            #endif
    }

    @ViewBuilder private func manualCompanionSettings(proxy: ScrollViewProxy) -> some View {
            if !assistant.endpoint.isEmpty {
                Text("Saved companion: \(assistant.endpoint)").font(.caption).textSelection(.enabled)
            }
            TextField("Companion address", text: $endpoint).textContentType(.URL)
                #if os(iOS)
                .keyboardType(.URL).textInputAutocapitalization(.never).autocorrectionDisabled()
                #endif
                .frame(minHeight: 44).disabled(busy)
            SecureField(!needsPrivateToken && assistant.endpoint == normalizedEndpoint && !assistant.endpoint.isEmpty ? "Pairing token · saved on this device" : "Pairing token · enter privately", text: $token)
                .textContentType(.password).frame(minHeight: 44).disabled(busy)
            if !normalizedEndpoint.isEmpty && (needsPrivateToken || normalizedEndpoint != assistant.endpoint) && token.isEmpty {
                Text("Enter this companion's pairing token privately to connect. An imported address does not reuse your saved token.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            Button(connecting ? "Connecting…" : "Connect companion") { connectCompanion() }
                .frame(minHeight: 44).disabled(busy || !canConnectCompanion)
                .accessibilityLabel(connecting ? "Connecting companion" : "Connect companion")
            inlineResult(.companion, next: verifiedResultEndpoint != nil && verifiedResultEndpoint == assistant.endpoint ? .accounts : nil, proxy: proxy)
            if !assistant.endpoint.isEmpty {
                if needsPrivateToken || normalizedEndpoint != assistant.endpoint {
                    Button("Return to saved address") {
                        guard !busy else { return }
                        endpoint = assistant.endpoint; token = ""; needsPrivateToken = false
                    }.frame(minHeight: 44).disabled(busy)
                }
                Button("Disconnect companion", role: .destructive) {
                    do { try assistant.disconnectBridge(); endpoint = ""; needsPrivateToken = false; message = "Companion disconnected." }
                    catch { message = error.localizedDescription }
                    setResult(message, for: .companion)
                }.frame(minHeight: 44).disabled(busy)
            }
            Text("Pairing tokens stay in this device's Keychain. Remote HTTPS access must be secured by the person running the companion.")
                .font(.caption).foregroundStyle(.secondary)
            #if os(iOS)
            DisclosureGroup("Connection and network help") {
                Text("If verification fails, confirm the full address, phone-trusted TLS certificate, private gateway access and current token with the owner. Redirects and certificate exceptions are not accepted. A restart rotates the token; obtain the new token privately. Your saved connection remains until a new authenticated check and Keychain save succeed.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                Text("Ask the owner for a reachable, secured HTTPS root address. Scan their address QR with Camera, open their link, or enter the address manually. The link never includes credentials. Connect to verify the companion, then inspect its account and model results.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            #endif
    }

    #if os(macOS)
    private var mobilePairingGuide: some View {
        DisclosureGroup("Connect iPhone or iPad") {
            VStack(alignment: .leading, spacing: 10) {
                Text("Supply a separate secured HTTPS address reachable from the phone. Starting the local Mac companion does not create a remote address; its loopback address cannot connect another device.")
                    .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                TextField("Owner-managed HTTPS root address", text: $mobileEndpoint).textContentType(.URL).frame(minHeight: 44)
                    .onChange(of: mobileEndpoint) { _, _ in mobileOffer = nil }
                Button("Create address QR and link") {
                    do {
                        mobileOffer = try CompanionPairingOffer(endpoint: mobileEndpoint.trimmingCharacters(in: .whitespacesAndNewlines))
                        message = "Address offer created. Remote reachability and ownership have not been verified."
                    } catch { mobileOffer = nil; message = error.localizedDescription }
                    setResult(message, for: .companion)
                }.frame(minHeight: 44).disabled(mobileEndpoint.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                if let offer = mobileOffer {
                    Text("Address to review: \(offer.endpoint)").textSelection(.enabled)
                    if let image = mobileQRCode(offer.link) {
                        Image(decorative: image, scale: 1).resizable().interpolation(.none)
                            .frame(width: 220, height: 220).padding(12).background(Color.white)
                            .accessibilityLabel("Companion address QR. Contains only the address and offer version.")
                    } else {
                        Text("QR generation is unavailable for this address. Copy or share the link, or enter the address manually.").font(.caption).foregroundStyle(.secondary)
                    }
                    Button("Copy address link") {
                        NSPasteboard.general.clearContents()
                        if NSPasteboard.general.setString(offer.link.absoluteString, forType: .string) { message = "Address-only link copied. Share the token privately in a separate step." }
                        else { message = "Could not copy the link. Use Share address link or enter the address manually." }
                        setResult(message, for: .companion)
                    }.frame(minHeight: 44)
                    ShareLink("Share address link", item: offer.link).frame(minHeight: 44)
                    Text("On iPhone or iPad, scan with Camera or open the link in Arya, review the full host, and choose Use this address. Enter the token privately and connect. You can also enter both fields manually in Assistant settings.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
                DisclosureGroup("Set up a private HTTPS gateway") {
                    Text("The companion owner must supply and secure the gateway. Use a certificate trusted normally by the phone, restrict who can reach it, and forward only the companion API to its actual loopback port. Preserve Bearer authentication and the companion's Host and Origin checks. Avoid logging or caching credentials and project data. Never expose Arya's editor service as the companion.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    Text("Start the companion with --public-endpoint followed by the exact HTTPS root address. That option advertises an address; it does not create HTTPS, a certificate or access controls. Keep the local Mac connection on its actual loopback address.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    Text("A restart rotates the pairing token and can change the loopback port. Confirm the actual port, update the private gateway target, and privately supply the new token to each device. This reusable token grants companion access; the address QR is not a one-time invitation. If a token is exposed, stop and restart the companion, then reconnect devices.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    Text("If connection fails, check the exact advertised address, gateway routing, phone-trusted certificate, access controls and current token with the owner. Arya does not bypass TLS errors or redirects. A failed check preserves the saved connection; return to its saved address or retry after fixing setup.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
            }.padding(.vertical, 8)
        }
    }
    private func mobileQRCode(_ link: URL) -> CGImage? {
        let filter = CIFilter.qrCodeGenerator()
        filter.message = Data(link.absoluteString.utf8)
        filter.correctionLevel = "M"
        guard let output = filter.outputImage else { return nil }
        let enlarged = output.transformed(by: CGAffineTransform(scaleX: 8, y: 8))
        return CIContext().createCGImage(enlarged, from: enlarged.extent)
    }
    #endif

    private func advancedSettings(proxy: ScrollViewProxy) -> some View {
        Section {
            DisclosureGroup("Advanced · custom agents and API", isExpanded: $advancedExpanded) {
                Picker("Provider", selection: Binding(get: { assistant.provider }, set: { value in
                    do { try assistant.selectProvider(value); try assistant.setRouting(mode: "manual", effort: ""); loadFields(); setResult("Selected \(assistant.providerName). Check its configuration before sharing.", for: .advanced) }
                    catch { setResult(error.localizedDescription, for: .advanced) }
                })) {
                    ForEach(["claude-code", "codex", "antigravity", "gemini-cli", "custom", "anthropic"], id: \.self) { id in Text(id == "custom" ? "Custom agent · editing unavailable here" : NativeAssistant.providerName(id)).tag(id) }
                }.frame(minHeight: 44).disabled(busy)
                TextField(assistant.provider == "anthropic" ? "Anthropic API model ID" : "Exact model ID · blank for CLI default", text: $model).frame(minHeight: 44).disabled(busy)
                if assistant.provider == "claude-code" { TextField("Named Claude agent · optional", text: $agent).frame(minHeight: 44).disabled(busy) }
                Button("Save manual agent options") {
                    do { try assistant.update(apiKey: nil, model: model, agent: assistant.provider == "claude-code" ? agent : ""); try assistant.setRouting(mode: "manual", effort: ""); message = "Manual agent options saved." }
                    catch { message = error.localizedDescription }
                    setResult(message, for: .advanced)
                }.frame(minHeight: 44).disabled(busy)
                if assistant.provider == "custom" {
                    Text("This host does not expose custom editing with reviewed AI sharing. Your saved custom options are kept, but this connection cannot send project data to that adapter.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                    Text("Models reported by a custom adapter do not verify subscription access, billing or an executed model. Custom models are excluded from native Auto. Use Claude Code or Codex for subscription editing here.")
                        .font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
                if assistant.provider == "anthropic" {
                    SecureField(assistant.apiConfigured ? "Replace Anthropic API key" : "Anthropic API key", text: $key).textContentType(.password).frame(minHeight: 44).disabled(busy)
                    Button("Save API key") {
                        defer { key = "" }
                        do { try assistant.update(apiKey: key, model: model); message = "API key saved in this device's Keychain." }
                        catch { message = error.localizedDescription }
                        setResult(message, for: .advanced)
                    }.frame(minHeight: 44).disabled(key.isEmpty || busy)
                    #if os(macOS)
                    Button(checkingSavedKey ? "Checking saved API key…" : "Check saved API key") { checkSavedAPIKey() }
                        .frame(minHeight: 44).disabled(busy || assistant.checking)
                    #endif
                    if assistant.apiConfigured {
                        Button("Remove API key", role: .destructive) {
                            do { try assistant.removeAPIKey(); message = "API key removed." }
                            catch { message = error.localizedDescription }
                            setResult(message, for: .advanced)
                        }.frame(minHeight: 44).disabled(busy)
                    }
                    Link("Create an Anthropic API key", destination: URL(string: "https://platform.claude.com/settings/keys")!).frame(minHeight: 44)
                    Text("Anthropic bills API requests separately from Claude subscriptions. An API key is not a subscription sign-in.").font(.caption).foregroundStyle(.secondary)
                    Text(assistant.reason).font(.caption).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
                }
                inlineResult(.advanced, next: assistant.configured ? .sharing : nil, proxy: proxy)
            }
        }
    }

    private struct SubscriptionModelToggleStyle: ToggleStyle {
        func makeBody(configuration: Configuration) -> some View {
            Button { configuration.isOn.toggle() } label: {
                HStack(spacing: 10) {
                    Image(systemName: configuration.isOn ? "checkmark.square.fill" : "square")
                        .foregroundStyle(configuration.isOn ? NativeEditorStyle.accent : NativeEditorStyle.muted)
                    configuration.label
                    Spacer(minLength: 0)
                }.frame(minWidth: 0, maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
            }.buttonStyle(.plain)
                .accessibilityValue(configuration.isOn ? "Included in Auto" : "Excluded from Auto")
                .accessibilityHint("Change whether Auto can use this exact model")
                .accessibilityAddTraits(configuration.isOn ? .isSelected : [])
        }
    }

    private func refreshIfIdle(userInitiated: Bool = false) async {
        guard !busy, !Task.isCancelled else { return }
        if assistant.provider == "chatgpt" && assistant.routingMode == "manual" {
            if userInitiated, [.unavailable, .unreadable, .unchecked].contains(NativeChatGPTAccount.shared.status.storage) {
                await NativeChatGPTAccount.shared.load(userInitiated: true)
            }
            if NativeChatGPTAccount.shared.status.planUsage {
                await NativeChatGPTAccount.shared.refreshModels()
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
    private func loadFields() { model = assistant.model; agent = assistant.agent }
}

struct NativeAssistantSharingReview: View {
    @ObservedObject var assistant: NativeAssistant
    @Environment(\.dismiss) private var dismiss
    @State private var message = ""
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 12) {
                    if let review = assistant.sharingReview {
                        Text("Allow AI sharing for this scope?").font(.headline)
                        Text(review.projectName).font(.subheadline)
                        Text("Recipients").font(.subheadline.weight(.semibold))
                        ForEach(review.scope.models, id: \.self) { model in
                            Text("\(NativeAssistant.providerName(model.provider)) · \(model.model.isEmpty ? "provider default" : model.model)")
                        }
                        if !review.agentName.isEmpty { Text("Claude agent: \(review.agentName)").font(.caption) }
                        if review.scope.providers.contains("claude-code") {
                            Text("Claude Code sends requests to Anthropic's Claude service, which processes data off this device.").font(.caption).foregroundStyle(.secondary)
                        }
                        if review.scope.providers.contains("codex") {
                            Text("Codex sends requests to OpenAI's ChatGPT service, which processes data off this device.").font(.caption).foregroundStyle(.secondary)
                        }
                        if review.scope.providers.contains("antigravity") {
                            Text("Antigravity sends requests to Google and the selected model provider using your signed-in Arya profile. AI processing leaves this device.").font(.caption).foregroundStyle(.secondary)
                        }
                        if review.scope.providers.contains("anthropic") {
                            Text("Requests go directly to Anthropic's Claude Messages API, which processes data off this device.").font(.caption).foregroundStyle(.secondary)
                        }
                        if review.scope.providers.contains("chatgpt") {
                            Text("Requests go directly to OpenAI's Responses API with your Sign in with ChatGPT account and count toward your ChatGPT plan. OpenAI processes data off this device. Arya asks OpenAI not to keep responses for later retrieval; OpenAI's own retention terms still apply.").font(.caption).foregroundStyle(.secondary)
                        }
                        Text("Destination").font(.subheadline.weight(.semibold))
                        Text(review.scope.companion).textSelection(.enabled)
                        if review.scope.providers != ["anthropic"], review.scope.providers != ["chatgpt"] {
                            Text("The companion at this address receives the request and project context, then forwards it to the approved subscription agent. A remote companion's operator also receives this data.")
                                .font(.caption).foregroundStyle(.secondary)
                        }
                        Text("Data the assistant can receive").font(.subheadline.weight(.semibold))
                        Text("Your prompt and prior API conversation when using the Anthropic API or your ChatGPT plan; project name, outline, timeline, selection, layer IDs and attached references; full project content, text, file names and paths; tool results including transcripts and analysis; rendered project frames, project images and imported reference images requested by its tools.")
                        Text("Tools can read data across the open project, beyond the selected layers, and edit the project with undo. This permission covers the same data classes for future sends in this project to this exact scope. Opening another project or changing recipients, Auto models, destination or credentials requires another review.")
                            .font(.caption).foregroundStyle(.secondary)
                        Text("Provider and companion retention depend on their services. Allowing sharing does not confirm model access, remaining usage or price. You can withdraw in Assistant settings. Withdrawal stops further sends and requests Stop; data already received cannot be recalled.")
                            .font(.caption).foregroundStyle(.secondary)
                        if !message.isEmpty { Text(message).foregroundStyle(.secondary) }
                        Button {
                            do { try assistant.allowSharing(reviewID: review.id); dismiss() }
                            catch { message = error.localizedDescription }
                        } label: {
                            Text("Allow sharing").foregroundStyle(NativeEditorStyle.accentInk)
                        }.buttonStyle(.borderedProminent).tint(NativeEditorStyle.accent).frame(minHeight: 44)
                        Text("After allowing, review your draft and press Send or Ask AI. No request is sent by this button.")
                            .font(.caption).foregroundStyle(.secondary)
                        Button("Don't allow", role: .cancel) { assistant.declineSharing(reviewID: review.id); dismiss() }.frame(minHeight: 44)
                    } else {
                        Text(message.isEmpty ? "The sharing review changed or closed. Return to your draft and review again before sending." : message)
                        Button("Return to draft") { dismiss() }.frame(minHeight: 44)
                    }
                }.padding(16).frame(maxWidth: .infinity, alignment: .leading)
            }.navigationTitle("AI sharing")
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { if let review = assistant.sharingReview { assistant.declineSharing(reviewID: review.id) }; dismiss() } } }
        }
        #if os(macOS)
        .frame(minWidth: 360, minHeight: 460)
        #endif
        .preferredColorScheme(.dark).tint(NativeEditorStyle.accent)
    }
}


// BEGIN ASSISTANT PREVIEW
/// A proposed change the user has not applied: ops, processing steps and what they produce.
struct NativeAssistantProposal: Identifiable {
    let id = UUID()
    let runID: UUID?
    /// The backend, version and exact project the preview was checked against.
    let base: ReelBackend.AssistantBase
    var baseVersion: Int { base.version }
    var baseProject: String { base.project }
    var ops: [Any]
    var steps: [[String: Any]]
    var previews: [[String: String]]
    var summaries: [String]
    var replaced: String
    var receipt: NativeChangeReceipt?
    /// Clip names as the timeline shows them: label, title text or media file name.
    var names: [String: String] = [:]
    var summary: String { summaries.joined(separator: "; ") }
}

/// A preview being applied, or the step that stopped it.
struct NativeAssistantApplying {
    let summary: String
    let total: Int
    var index: Int
    var title: String
    var error: String
    var finished: Bool
}

/// The latest assistant change, which can be undone as one edit while nothing else changed.
struct NativeAssistantChange: Identifiable {
    let id = UUID()
    /// The backend of the project the change was made in; another open project cannot undo it.
    let backend: ObjectIdentifier
    let kind: String
    let before: String
    let after: String
    /// The version the change left the project at. Redo on the card moves it to the new version.
    var afterVersion: Int
    let edits: Int
    let safe: Bool
    /// For kind "history", the assistant's Undo and Redo presses in order.
    var moves: [String] = []
    /// Set by Undo on the card: the version that Undo left the project at. Redo is offered while
    /// the project is still at that version.
    var undoneVersion: Int?
}

struct NativeAssistantSuggestion: Identifiable, Hashable {
    let id: String
    let label: String
    let prompt: String
}

extension NativeAssistant {
    static let previewStepRoutes = ["/api/stabilize/render", "/api/retime", "/api/video/denoise", "/api/audio/clean", "/api/audio/compose", "/api/audio/compose/place"]
    private static let excludedPreviewOps: Set<String> = ["replace", "import", "library_save", "library_register", "library_apply", "library_rename", "library_remove"]
    /// Routes that only read, measure or preview, which a request in Preview changes may still call.
    private static let previewSafeRoutes: Set<String> = ["/api/analyze", "/api/export", "/api/jobs/cancel", "/api/analysis/jobs/cancel", "/api/interchange/export", "/api/figma/frames",
                                                        "/api/shorts/propose", "/api/multicam/sync", "/api/luts/inspect", "/api/analysis/saliency"]
    /// Routes that change the project only with apply:true.
    private static let previewWhenNotApplied: Set<String> = ["/api/shorts/build", "/api/captions/from-transcript", "/api/transcript/edit", "/api/interchange/import", "/api/looks/match", "/api/analysis/track", "/api/analysis/autoreframe"]
    private static let agentAttributed: Set<String> = ["/api/ops", "/api/undo", "/api/redo", "/api/new", "/api/import", "/api/captions/from-transcript", "/api/shorts/build", "/api/transcript/edit", "/api/luts/apply", "/api/looks/match", "/api/interchange/import",
                                                       "/api/figma/import", "/api/figma/import-mcp",
                                                       "/api/stabilize/render", "/api/retime", "/api/video/denoise", "/api/analysis/person-mask", "/api/audio/clean", "/api/audio/loudnorm",
                                                       "/api/analysis/track", "/api/analysis/autoreframe", "/api/audio/compose", "/api/audio/compose/place"]

    /// Marks the assistant's edits as its own, so receipts and one-step undo can tell them apart.
    static func agentBody(route: String, body: String?) -> String? {
        // Undo and Redo take no body, so theirs is made here.
        guard agentAttributed.contains(route), var fields = try? JSON.parse(body ?? "{}") as? [String: Any] else { return body }
        fields["who"] = "agent"
        if route == "/api/ops" { fields["returnProject"] = false }
        return JSON(any: fields).text
    }

    private static func withoutProject(_ value: JSON) -> JSON {
        guard var fields = try? JSON.parse(value.text) as? [String: Any] else { return value }
        fields.removeValue(forKey: "project")
        return JSON(any: fields)
    }

    private func assistantRoute(backend: ReelBackend, method: String, path: String, route: String, body: String?) async throws -> JSON? {
        guard method == "POST" else { return nil }
        if route == "/api/assistant/propose" { return try await stageProposal(backend: backend, body: body) }
        if route == "/api/ui/show" { return try showInEditor(body: body) }
        if let previewRunID, previewRunID == activeID {
            let fields = (try? JSON.parse(body ?? "{}") as? [String: Any]) ?? [:]
            let allowed = Self.previewSafeRoutes.contains(route) || Self.previewWhenNotApplied.contains(route) && fields["apply"] as? Bool != true
            if !allowed {
                throw ReelBackend.APIError("Preview changes is on, so this request cannot change the project directly. Send the edit to POST /api/assistant/propose {ops, steps, summary} for the user to review.")
            }
        }
        guard ["/api/ops", "/api/undo", "/api/redo", "/api/new", "/api/luts/apply"].contains(route) else { return nil }
        // These answer with the whole project, which can exceed the result budget after the edit landed.
        let value = try await backend.handleAssistant(method: method, path: path, body: Self.agentBody(route: route, body: body))
        try Task.checkCancellation()
        guard session?.backend === backend else { throw CancellationError() }
        return Self.withoutProject(value)
    }

    /// Checks ops and steps against the project without saving them and shows them as a preview.
    private func stageProposal(backend: ReelBackend, body: String?) async throws -> JSON {
        guard let fields = try JSON.parse(body ?? "{}") as? [String: Any] else { throw ReelBackend.APIError("Send a JSON object to preview.") }
        let ops = fields["ops"] as? [Any] ?? [], steps = fields["steps"] as? [[String: Any]] ?? []
        guard !ops.isEmpty || !steps.isEmpty else { throw ReelBackend.APIError("Send nonempty ops or steps to preview.") }
        for op in ops {
            guard let name = (op as? [String: Any])?["op"] as? String else { throw ReelBackend.APIError("Each op must be an object with an op name.") }
            if Self.excludedPreviewOps.contains(name) { throw ReelBackend.APIError("\(name) cannot be previewed. Library actions, imports and project replacement apply only with Preview changes turned off.") }
        }
        for step in steps where !(Self.previewStepRoutes.contains(step.string("path")) && step["body"] is [String: Any]) {
            throw ReelBackend.APIError("Each step is {path, body} with path one of \(Self.previewStepRoutes.joined(separator: ", ")).")
        }
        guard let base = await backend.assistantBase() else { throw ReelBackend.APIError("No project yet: create one first.") }
        let version = base.version, runID = activeID
        let same = proposal.map { $0.runID == runID && $0.base.belongs(to: backend) && fields["reset"] as? Bool != true } ?? false
        if same, let current = proposal, current.base != base {
            throw ReelBackend.APIError("The project changed after this request's earlier preview (\(current.ops.count) ops, \(current.steps.count) steps). Send the complete edit again with reset:true.")
        }
        let allOps = (same ? proposal?.ops ?? [] : []) + ops
        // Earlier steps go back to the agent's own request, so their source range is filled again
        // from the project this call's ops would make.
        let earlier = (same ? proposal?.steps ?? [] : []).map { ["path": $0.string("path"), "body": $0["request"] ?? $0["body"] ?? [:]] as [String: Any] }
        var allSteps = earlier + steps.map { ["path": $0.string("path"), "body": $0["body"] ?? [:]] as [String: Any] }
        let preview = try await backend.previewAssistantChange(ops: JSON(any: allOps).text, steps: allSteps.map { JSON(any: $0).text })
        guard await backend.isCurrent(base), session?.backend === backend else { throw ReelBackend.APIError("The project changed while the preview was checked. Send the edit again.") }
        var previews: [[String: String]] = []
        for (index, text) in preview.steps.enumerated() {
            let value = (try? JSON.parse(text) as? [String: Any]) ?? [:]
            if let error = value["error"] as? String { throw ReelBackend.APIError("Step \(index + 1) (\(allSteps[index].string("path"))): \(error)") }
            // The shared rules fill in the clip's source range; Apply sends that request.
            if let completed = value["body"] as? [String: Any] { allSteps[index]["request"] = allSteps[index]["body"]; allSteps[index]["body"] = completed }
            previews.append(["title": value.string("title"), "produces": value.string("produces"), "lands": value.string("lands")])
        }
        let summary = (fields["summary"] as? String).map { String($0.trimmingCharacters(in: .whitespacesAndNewlines).prefix(240)) } ?? ""
        // The summaries join into the title the user reads, so a summary the preview already has is not added again.
        let held = same ? proposal?.summaries ?? [] : []
        let summaries = held + (summary.isEmpty || held.contains(summary) ? [] : [summary])
        let replaced = proposal.flatMap { $0.runID != runID ? ($0.summary.isEmpty ? "\($0.ops.count + $0.steps.count) earlier edits" : $0.summary) : $0.replaced } ?? ""
        let receipt = NativeChangeReceipt.make(before: (try? JSON.parse(base.project) as? [String: Any]), after: (try? JSON.parse(preview.project) as? [String: Any]) ?? [:],
                                               previousVersion: version, version: version + 1, who: "agent")
        var names: [String: String] = [:]
        if let trial = try? JSON.parse(preview.project) as? [String: Any] {
            let scopes = [trial] + ((trial["comps"] as? [String: Any])?.values.compactMap { $0 as? [String: Any] } ?? [])
            for clip in scopes.flatMap({ ($0["tracks"] as? [[String: Any]] ?? []).flatMap { $0["clips"] as? [[String: Any]] ?? [] } }) {
                let title = (clip["title"] as? [String: Any])?["text"] as? String
                names[clip.string("id")] = clip["label"] as? String ?? title ?? (clip["src"] as? String).map { ($0 as NSString).lastPathComponent } ?? clip.string("id")
            }
        }
        let staged = NativeAssistantProposal(runID: runID, base: base, ops: allOps, steps: allSteps, previews: previews, summaries: summaries, replaced: replaced, receipt: receipt, names: names)
        proposal = staged; proposalStale = false
        return JSON.object([("previewed", true), ("applied", false), ("proposal", .string(staged.id.uuidString)), ("baseVersion", .int(version)), ("ops", .int(allOps.count)),
                            ("steps", JSON(any: previews)), ("log", .raw(preview.log)), ("created", .raw(preview.created)), ("outline", .string(preview.outline)),
                            ("note", "Not applied. The user reviews this preview and applies or discards it. Steps render only after the user applies.")])
    }

    /// Changes the visible workspace, composition, selection or playhead without editing the project.
    private func showInEditor(body: String?) throws -> JSON {
        guard let fields = try JSON.parse(body ?? "{}") as? [String: Any], let editor = session?.nativeEditor, let project = editor.project?.fields else { throw ReelBackend.APIError("Open a project first.") }
        var shown: [(String, JSON)] = [("shown", true)]
        var composition = editor.composition
        if let comp = fields["comp"] {
            if comp is NSNull { composition = nil }
            else if let id = comp as? String, (project["comps"] as? [String: Any])?[id] is [String: Any] { composition = id }
            else { throw ReelBackend.APIError("No composition \(comp).") }
            shown.append(("comp", JSON.str(composition) ?? .null))
        }
        var ids: [String]?
        if let requested = fields["ids"] {
            let scope = composition.flatMap { (project["comps"] as? [String: Any])?[$0] as? [String: Any] } ?? project
            let known = Set((scope["tracks"] as? [[String: Any]] ?? []).flatMap { ($0["clips"] as? [[String: Any]] ?? []).map { $0.string("id") } })
            guard let list = requested as? [String], list.count <= 256, list.allSatisfy({ known.contains($0.hasPrefix("tr:") ? String($0.dropFirst(3)) : $0) }) else {
                throw ReelBackend.APIError("ids must name up to 256 clips in the shown timeline. Pass comp to show clips inside a composition.")
            }
            ids = list.filter { !$0.hasPrefix("tr:") }
            shown.append(("ids", .array(list.map { .string($0) })))
        }
        var at: Double?
        if let value = fields["at"] {
            guard let seconds = (value as? NSNumber)?.doubleValue, seconds.isFinite, seconds >= 0, seconds < 1_000_000 else { throw ReelBackend.APIError("at must be timeline seconds from 0 to 1000000.") }
            at = seconds; shown.append(("at", .number(seconds)))
        }
        var page: NativePanel?
        if let value = fields["page"] {
            guard let name = value as? String, let panel = NativePanel(rawValue: name), NativePanel.workflow.contains(panel) else {
                throw ReelBackend.APIError("page must be media, edit, motion, color, audio or deliver.")
            }
            page = panel; shown.append(("page", .string(name)))
        }
        guard fields["comp"] != nil || ids != nil || at != nil || page != nil else { throw ReelBackend.APIError("Pass at, ids, comp or page.") }
        if fields["comp"] != nil || ids != nil || at != nil { editor.showingSource = false }
        if composition != editor.composition { editor.composition = composition }
        if let ids { editor.select(ids: Set(ids), primary: ids.first, feedback: false) }
        if let at { editor.seek(at) }
        if let page { editor.requestedWorkspace = page }
        return JSON.object(shown)
    }

    /// Records the request's edits as one change when every commit since it started was the assistant's.
    func recordRunChange(id: UUID, backend: ReelBackend) async {
        defer { if previewRunID == id { previewRunID = nil } }
        lastRunEdited = nil
        guard let baseline = runBaseline, baseline.id == id else { return }
        runBaseline = nil
        let version = await backend.currentVersion()
        lastRunEdited = version > baseline.version
        // A request whose Undo and Redo presses cancel out leaves nothing to undo.
        guard version > baseline.version, let after = await backend.currentProject(), after != baseline.project else { return }
        let owners = await backend.commitOwners(after: baseline.version)
        // A request that only pressed Undo or Redo is a history move, and undoing it moves back the same way.
        let moves = await backend.historyMoves(after: baseline.version) ?? []
        guard session?.backend === backend else { return }
        lastChange = NativeAssistantChange(backend: ObjectIdentifier(backend), kind: moves.isEmpty ? "request" : "history", before: baseline.project, after: after, afterVersion: version, edits: version - baseline.version,
                                           safe: owners?.allSatisfy { ["agent", "claude"].contains($0) } ?? false, moves: moves)
    }

    /// Whether "Undo this change" can restore the project from before the latest assistant change.
    func canUndoLastChange(version: Int) -> Bool {
        guard let change = lastChange, change.safe, change.undoneVersion == nil, !isWorking, applyingProposal.map({ $0.finished }) ?? true,
              session?.backend.map(ObjectIdentifier.init) == change.backend else { return false }
        return version == change.afterVersion
    }

    /// Whether Redo on the card can bring back the assistant change its Undo just reversed.
    func canRedoLastChange(version: Int) -> Bool {
        guard let change = lastChange, change.safe, let undone = change.undoneVersion, !isWorking, applyingProposal.map({ $0.finished }) ?? true,
              session?.backend.map(ObjectIdentifier.init) == change.backend else { return false }
        return version == undone
    }

    /// True between Undo or Redo on the card being pressed and the editor showing the project it
    /// saved. The card keeps the change and turns its button off for that moment, so it never
    /// flashes "the project changed" about its own move.
    func lastChangeSettling(version: Int) -> Bool {
        guard let change = lastChange, change.safe, session?.backend.map(ObjectIdentifier.init) == change.backend else { return false }
        return movingLastChange || version < (change.undoneVersion ?? change.afterVersion)
    }

    /// The run the result card is about: one its Undo can reverse, one its Redo can bring back,
    /// or one moving between the two.
    func cardChange(version: Int) -> NativeAssistantChange? {
        canUndoLastChange(version: version) || canRedoLastChange(version: version) || lastChangeSettling(version: version) ? lastChange : nil
    }

    func undoLastChange() async {
        guard !movingLastChange, let change = lastChange, let session, let backend = session.backend else { return }
        guard canUndoLastChange(version: await backend.currentVersion()) else {
            session.nativeEditor.status = "Can't undo this run: the project changed after it. Use Undo in the editor."
            return
        }
        movingLastChange = true
        defer { movingLastChange = false }
        do {
            let version = try await backend.restoreAssistantChange(change.before, expected: change.after, line: "Undo assistant change", historyMove: change.kind == "history")
            // The change stays on the card with the same identity, so its Undo can become Redo.
            guard lastChange?.id == change.id, self.session?.backend === backend else { return }
            lastChange?.undoneVersion = version
            if applyingProposal?.finished == true { applyingProposal = nil }
        } catch { session.nativeEditor.status = error.localizedDescription }
    }

    /// Brings back the change that Undo on the card reversed. Nothing else has happened since
    /// that Undo, so the change is one step away in history and comes back as a history move:
    /// pressing Undo and Redo on the card any number of times adds no edits to Undo history.
    func redoLastChange() async {
        guard !movingLastChange, let change = lastChange, let session, let backend = session.backend else { return }
        guard canRedoLastChange(version: await backend.currentVersion()) else {
            session.nativeEditor.status = "Can't redo this run: the project changed after its Undo."
            return
        }
        movingLastChange = true
        defer { movingLastChange = false }
        do {
            let version = try await backend.restoreAssistantChange(change.after, expected: change.before, line: "Redo assistant change", historyMove: true)
            guard lastChange?.id == change.id, self.session?.backend === backend else { return }
            lastChange?.afterVersion = version
            lastChange?.undoneVersion = nil
        } catch { session.nativeEditor.status = error.localizedDescription }
    }

    func discardProposal() { proposal = nil; proposalStale = false }

    /// Clears previews, a finished apply and the undoable change, so nothing staged on one project
    /// can apply to or undo in the next. reset() calls this when a project closes.
    func clearPreviewState() {
        proposal = nil; applyingProposal = nil; lastChange = nil; proposalStale = false
        previewRunID = nil; runBaseline = nil; lastRunEdited = nil
    }

    /// Rechecks the pending preview against the open project's backend, version and exact text.
    func refreshProposalCurrency() async {
        guard let staged = proposal else { proposalStale = false; return }
        guard let backend = session?.backend else { proposalStale = true; return }
        let current = await backend.isCurrent(staged.base)
        if proposal?.id == staged.id { proposalStale = !current }
    }
    /// The request now running, if any; a preview from another request says so on its card.
    var currentRunID: UUID? { activeID }
    func dismissApplyFailure() { if applyingProposal?.finished == true { applyingProposal = nil } }

    /// Starts applying the staged preview inside a tracked task so Stop or project close cancels it.
    func startApplyProposal() {
        guard applyTask == nil, proposal != nil, !isWorking, applyingProposal.map({ $0.finished }) ?? true else { return }
        let generation = applyGeneration
        applyTask = Task { [weak self] in
            defer {
                if let self, self.applyGeneration == generation {
                    self.applyTask = nil
                    self.applyJob = nil
                }
            }
            await self?.applyProposal()
        }
    }

    func cancelApplyProposal() {
        let running = applyTask
        let job = applyJob
        applyTask = nil
        applyJob = nil
        running?.cancel()
        if let job {
            Task { _ = try? await job.backend.handle(method: "POST", path: "/api/jobs/cancel", body: JSON.object([("id", .string(job.id))]).text) }
        }
    }

    /// Commits the preview's ops, then runs each step in order, then records one undoable change.
    func applyProposal() async {
        guard let staged = proposal, !isWorking, applyingProposal.map({ $0.finished }) ?? true, let session, let backend = session.backend else { return }
        // Every project opens at version 1, so the backend and the exact project must match too.
        guard staged.base.belongs(to: backend), await backend.isCurrent(staged.base), session.backend === backend, proposal?.id == staged.id else {
            proposalStale = true
            session.nativeEditor.status = "The project changed after this preview. Ask the assistant again for a current preview."
            return
        }
        let generation = applyGeneration
        let before = staged.baseProject
        proposal = nil
        applyingProposal = NativeAssistantApplying(summary: staged.summary, total: staged.steps.count, index: -1, title: "", error: "", finished: false)
        var failure = ""
        do {
            if !staged.ops.isEmpty {
                try Task.checkCancellation()
                let body = JSON(any: ["ops": staged.ops, "who": "agent", "summary": String("Applied preview: \(staged.summary.isEmpty ? "\(staged.ops.count) assistant ops" : staged.summary)".prefix(300)),
                                      "expectedVersion": staged.baseVersion, "returnProject": false] as [String: Any]).text
                _ = try await backend.handle(method: "POST", path: "/api/ops", body: body)
            }
            for (index, step) in staged.steps.enumerated() {
                try Task.checkCancellation()
                let path = step.string("path"), title = staged.previews[index]["title"] ?? path
                applyingProposal?.index = index; applyingProposal?.title = title
                var request = step["body"] as? [String: Any] ?? [:]
                request["expectedVersion"] = await backend.currentVersion()
                request["who"] = "agent"
                if ["/api/stabilize/render", "/api/retime", "/api/video/denoise"].contains(path) { request["wait"] = false }
                var result = (try JSON.parse(try await backend.handle(method: "POST", path: path, body: JSON(any: request).text).text) as? [String: Any]) ?? [:]
                while let id = result["id"] as? String, ["running", "queued"].contains(result.string("state")) {
                    applyJob = (id, backend)
                    try Task.checkCancellation()
                    result = (try JSON.parse(try await backend.handle(method: "GET", path: "/api/jobs/wait?id=\(id)&timeout=20000", body: nil).text) as? [String: Any]) ?? [:]
                }
                applyJob = nil
                let problem = ["failed", "cancelled"].contains(result.string("state")) ? result.string("error", "The step was \(result.string("state")).")
                    : result.string("state") == "asset_ready" ? result.string("applyError", "The music is saved in Media, but it was not placed.")
                    : result["applied"] as? Bool == false ? result.string("applyError", "The result was not applied.") : ""
                if !problem.isEmpty {
                    let remaining = staged.steps.count - index - 1
                    failure = "\(title) did not finish: \(problem)\(remaining > 0 ? " The remaining \(remaining) step\(remaining == 1 ? " was" : "s were") not run." : "")"
                    break
                }
            }
        } catch {
            if let job = applyJob {
                applyJob = nil
                let cleanup = Task { _ = try? await job.backend.handle(method: "POST", path: "/api/jobs/cancel", body: JSON.object([("id", .string(job.id))]).text) }
                await cleanup.value
            }
            if Task.isCancelled || error is CancellationError {
                failure = "Stopped applying the preview. Review or undo any completed steps."
            } else {
                failure = error.localizedDescription
            }
        }
        applyJob = nil
        let version = await backend.currentVersion()
        let after = await backend.currentProject(), owners = await backend.commitOwners(after: staged.baseVersion)
        // A project closed or switched during the apply: its state was cleared and stays cleared.
        guard self.session?.backend === backend else { return }
        guard self.applyGeneration == generation else { return }
        if version > staged.baseVersion, let after {
            lastChange = NativeAssistantChange(backend: ObjectIdentifier(backend), kind: "preview", before: before, after: after, afterVersion: version, edits: version - staged.baseVersion,
                                               safe: owners?.allSatisfy { ["agent", "claude"].contains($0) } ?? false)
        }
        applyingProposal = failure.isEmpty ? nil : NativeAssistantApplying(summary: staged.summary, total: staged.steps.count, index: applyingProposal?.index ?? -1, title: applyingProposal?.title ?? "", error: failure, finished: true)
    }

    #if DEBUG
    /// Debug builds: shows a display-only conversation for screenshots. Nothing is sent or saved,
    /// and account checks stop changing the state while it is shown.
    func stageFixtureConversation(_ kind: String) async {
        for _ in 0..<100 where historyBackend == nil || historyBackend !== session?.backend { try? await Task.sleep(for: .milliseconds(100)) }
        fixtureMode = true
        let now = (Date().timeIntervalSince1970 * 1000).rounded(.down)
        func row(_ role: String, _ text: String, _ refs: Any? = nil) -> JSON {
            JSON(any: ["role": role, "text": text, "provider": provider, "at": now, "refs": refs ?? NSNull()] as [String: Any])
        }
        // "checking" is the setup state while an account check runs: the header reads "Checking".
        if kind == "setup" || kind == "checking" {
            configured = false; checking = kind == "checking"
            reason = "Choose your signed-in subscription agent in Assistant settings."
            return
        }
        // Connected with no conversation yet: the sentence and the suggestions.
        if kind == "empty" { configured = true; chat = []; return }
        // Not set up, with earlier messages: the reason and the setup action must still be in view.
        configured = kind != "setupConversation"
        if !configured { reason = "Your ChatGPT sign-in has expired. Sign in again in Assistant settings." }
        chat = [
            row("you", "Tighten the opening and add a title over the first clip.",
                ["clip": "c1", "clips": ["c1"], "time": 5.5334, "timecode": "00:00:05:16", "inputKind": "prompt",
                 "pinnedTargets": [["kind": "clip", "id": "c1", "label": "clip.mp4", "track": "Video 1", "subtype": "video"]]] as [String: Any]),
            row("assistant", "I trimmed the first 0.8 seconds of clip.mp4 so it starts on movement, and added a Launch day title from 1 s to 5 s on Video 2. Undo removes both changes together."),
            row("you", "Make the title rise in more slowly."),
        ]
        if kind == "working" || kind == "reading" {
            state = "working"; startedAt = Date().addingTimeInterval(-14); updatedAt = Date(); finishedAt = nil
            progress = kind == "reading" ? NativeAskAryaSentChips.reading((try? JSON.parse(chat[0].text) as? [String: Any])?["refs"]) : "Updating the title animation"
            partialReply = kind == "reading" ? "" : "I'm lengthening the rise on the Launch day title to 1.2 seconds"
        } else if kind == "failed" || kind == "stopped" {
            if kind == "failed" {
                chat.append(JSON(any: ["role": "assistant", "text": "The assistant stopped responding before it finished. No edits were made.", "provider": provider, "at": now, "refs": NSNull(), "error": true] as [String: Any]))
            }
            state = kind == "failed" ? "error" : "cancelled"; progress = ""
            startedAt = Date().addingTimeInterval(-9); finishedAt = Date(); updatedAt = finishedAt
        } else if kind == "setupConversation" {
            chat.append(row("assistant", "Done. The title now rises over 1.2 seconds instead of 0.5."))
        } else {
            chat.append(row("assistant", "Done. The title now rises over 1.2 seconds instead of 0.5."))
            state = "done"; startedAt = Date().addingTimeInterval(-21); finishedAt = Date(); updatedAt = finishedAt
            outcome = "Changed 1 layer."
        }
    }

    /// Debug builds: forgets the change "Undo this change" would restore, so the result card
    /// shows "Undo latest edit" as it does for edits from an earlier run. The project is untouched.
    /// The card changes without any of the history's scroll triggers changing, so this asks the
    /// panel to scroll to the latest item once the card has been laid out again.
    func forgetFixtureChange() {
        lastChange = nil
        Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(300))
            fixtureScroll += 1
        }
    }

    /// Debug builds: stages a preview from a JSON body through the agent's own path, so the
    /// card can be checked without a model request.
    func stageFixtureProposal(_ body: String) async {
        guard let backend = session?.backend else { return }
        do { _ = try await stageProposal(backend: backend, body: body) } catch { session?.nativeEditor.status = error.localizedDescription }
    }
    #endif

    /// Requests that fit the selection or the timeline, from the rules the web panel uses.
    func refreshSuggestions(selection: Set<String>, composition: String?) async {
        guard let backend = session?.backend else { suggestions = []; return }
        let text = await backend.assistantSuggestions(selection: selection.sorted(), composition: composition)
        suggestions = ((try? JSON.parse(text) as? [[String: Any]]) ?? []).map { NativeAssistantSuggestion(id: $0.string("id"), label: $0.string("label"), prompt: $0.string("prompt")) }
    }
}
// END ASSISTANT PREVIEW
