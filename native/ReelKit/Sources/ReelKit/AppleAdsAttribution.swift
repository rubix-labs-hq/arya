import Foundation
import os
#if canImport(AdServices)
import AdServices
#endif

// BEGIN APPLE ADS ATTRIBUTION
/// Apple Ads attribution through Apple's AdServices framework, for the App Store iOS app only.
/// The app asks AdServices for a token, posts it to Apple's attribution API once per install
/// and keeps the record on this device. No IDFA, no App Tracking Transparency prompt, and no
/// data goes to Rubix Labs or any other party: the only network request goes to Apple.
///
/// Everything here is off unless the `AppleAdsAttributionEnabled` Info.plist key is true.
/// With the flag off, `AppleAdsAttributionService.makeIfEnabled` returns nil, so no token is
/// requested, nothing is sent or stored and no purchase event is logged.

public enum AppleAdsAttributionFlag {
    /// Info.plist key. Missing or false means off.
    public static let infoKey = "AppleAdsAttributionEnabled"

    /// Apple Ads runs on the iOS and iPadOS App Store. The Mac App Store edition is this same
    /// target built for Mac Catalyst, so it never turns attribution on.
    public static var platformSupported: Bool {
        #if os(iOS) && !targetEnvironment(macCatalyst)
        return true
        #else
        return false
        #endif
    }

    public static func isEnabled(info: [String: Any]? = Bundle.main.infoDictionary,
                                 defaults: UserDefaults = .standard) -> Bool {
        #if DEBUG
        // Debug runs can pass `-AppleAdsAttributionEnabled YES` as a launch argument.
        if defaults.object(forKey: infoKey) != nil { return defaults.bool(forKey: infoKey) }
        #endif
        return info?[infoKey] as? Bool ?? false
    }
}

/// One attribution record from `https://api-adservices.apple.com/api/v1/`. Only `attribution`
/// is always present. Basic campaigns use search match, which returns no `keywordId`.
public struct AppleAdsAttribution: Codable, Equatable, Sendable {
    public let attribution: Bool
    public let orgId: Int64?
    public let campaignId: Int64?
    public let adGroupId: Int64?
    public let keywordId: Int64?
    public let adId: Int64?
    public let conversionType: String?
    public let claimType: String?
    public let countryOrRegion: String?
    public let supplyPlacement: String?

    public init(attribution: Bool, orgId: Int64? = nil, campaignId: Int64? = nil, adGroupId: Int64? = nil,
                keywordId: Int64? = nil, adId: Int64? = nil, conversionType: String? = nil, claimType: String? = nil,
                countryOrRegion: String? = nil, supplyPlacement: String? = nil) {
        self.attribution = attribution; self.orgId = orgId; self.campaignId = campaignId; self.adGroupId = adGroupId
        self.keywordId = keywordId; self.adId = adId; self.conversionType = conversionType; self.claimType = claimType
        self.countryOrRegion = countryOrRegion; self.supplyPlacement = supplyPlacement
    }

    private enum CodingKeys: String, CodingKey {
        case attribution, orgId, campaignId, adGroupId, keywordId, adId, conversionType, claimType, countryOrRegion, supplyPlacement
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        attribution = try c.decode(Bool.self, forKey: .attribution)
        orgId = Self.id(c, .orgId); campaignId = Self.id(c, .campaignId); adGroupId = Self.id(c, .adGroupId)
        keywordId = Self.id(c, .keywordId); adId = Self.id(c, .adId)
        conversionType = try? c.decodeIfPresent(String.self, forKey: .conversionType)
        claimType = try? c.decodeIfPresent(String.self, forKey: .claimType)
        countryOrRegion = try? c.decodeIfPresent(String.self, forKey: .countryOrRegion)
        supplyPlacement = try? c.decodeIfPresent(String.self, forKey: .supplyPlacement)
    }

    /// Apple documents the ids as JSON numbers. A string of digits is accepted too; anything else is dropped.
    private static func id(_ c: KeyedDecodingContainer<CodingKeys>, _ key: CodingKeys) -> Int64? {
        if let value = try? c.decodeIfPresent(Int64.self, forKey: key) { return value }
        if let text = try? c.decodeIfPresent(String.self, forKey: key) { return Int64(text) }
        return nil
    }

    /// Apple returns this sample record (campaign and ad group 1234567890) to installs that did
    /// not come from the App Store, such as Xcode and TestFlight builds.
    public var isSample: Bool { campaignId == 1234567890 && adGroupId == 1234567890 }

    /// Parses a 200 response body. Throws when `attribution` is missing or the body is not JSON.
    public static func parse(_ data: Data) throws -> AppleAdsAttribution {
        try JSONDecoder().decode(AppleAdsAttribution.self, from: data)
    }
}

/// What one launch's lookup ended with.
public enum AppleAdsLookup: Equatable, Sendable {
    /// Apple answered. The record says whether an Apple Ads campaign drove the install.
    case record(AppleAdsAttribution)
    /// Never retry: Apple rejected the token (400), sent a body that does not parse, or the
    /// platform cannot make tokens.
    case giveUp
    /// Try again at a later launch with a fresh token: still 404 after the retries, 500,
    /// another status or a non-network failure. Counts toward the launch-attempt cap.
    case later
    /// A transient network error (`URLError`) prevented reaching Apple. Try again on a later
    /// launch without burning a launch attempt or permanently settling.
    case offline
}

/// Posts a token to Apple's attribution API. Transport and sleep are injected so tests run
/// without network or real delays.
public struct AppleAdsAttributionClient: Sendable {
    public typealias Send = @Sendable (URLRequest) async throws -> (Data, Int)
    public typealias Sleep = @Sendable (Duration) async throws -> Void

    public static let endpoint = URL(string: "https://api-adservices.apple.com/api/v1/")!
    /// Apple's guidance for 404: retry at 5-second intervals, at most three attempts in all.
    public static let maxAttempts = 3
    public static let retryDelay: Duration = .seconds(5)

    private let send: Send
    private let sleep: Sleep

    public init(send: @escaping Send, sleep: @escaping Sleep = { try await Task.sleep(for: $0) }) {
        self.send = send; self.sleep = sleep
    }

    public static func request(token: String) -> URLRequest {
        var request = URLRequest(url: endpoint, timeoutInterval: 15)
        request.httpMethod = "POST"
        request.setValue("text/plain", forHTTPHeaderField: "Content-Type")
        request.httpBody = Data(token.utf8)
        return request
    }

    public func lookup(token: String) async -> AppleAdsLookup {
        for attempt in 1...Self.maxAttempts {
            let data: Data, status: Int
            do {
                (data, status) = try await send(Self.request(token: token))
            } catch is URLError {
                return .offline
            } catch {
                return .later
            }
            switch status {
            case 200:
                guard let record = try? AppleAdsAttribution.parse(data) else { return .giveUp }
                return .record(record)
            case 400:
                return .giveUp
            case 404:
                guard attempt < Self.maxAttempts else { return .later }
                do { try await sleep(Self.retryDelay) } catch { return .later }
            default:
                return .later
            }
        }
        return .later
    }

    /// The real transport: an ephemeral session with no cookies, cache or credentials.
    public static let urlSession: Send = { request in
        let session = URLSession(configuration: .ephemeral)
        defer { session.finishTasksAndInvalidate() }
        let (data, response) = try await session.data(for: request)
        return (data, (response as? HTTPURLResponse)?.statusCode ?? 0)
    }
}

/// The record and lookup progress, kept in UserDefaults on this device only.
public final class AppleAdsAttributionStore: @unchecked Sendable {
    static let recordKey = "ads.appleAds.record"
    static let settledKey = "ads.appleAds.settled"
    static let attemptsKey = "ads.appleAds.attempts"
    /// Launches that may try before Arya stops asking. Tokens are fresh each launch.
    public static let maxLaunchAttempts = 5

    private let defaults: UserDefaults

    public init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    public var record: AppleAdsAttribution? {
        guard let data = defaults.data(forKey: Self.recordKey) else { return nil }
        return try? JSONDecoder().decode(AppleAdsAttribution.self, from: data)
    }

    /// True once Apple answered, rejected the token, or the launch attempts ran out.
    public var isSettled: Bool { defaults.bool(forKey: Self.settledKey) }
    public var attempts: Int { defaults.integer(forKey: Self.attemptsKey) }

    func apply(_ lookup: AppleAdsLookup) {
        switch lookup {
        case .record(let record):
            defaults.set(attempts + 1, forKey: Self.attemptsKey)
            if let data = try? JSONEncoder().encode(record) { defaults.set(data, forKey: Self.recordKey) }
            defaults.set(true, forKey: Self.settledKey)
        case .giveUp:
            defaults.set(attempts + 1, forKey: Self.attemptsKey)
            defaults.set(true, forKey: Self.settledKey)
        case .later:
            let next = attempts + 1
            defaults.set(next, forKey: Self.attemptsKey)
            if next >= Self.maxLaunchAttempts { defaults.set(true, forKey: Self.settledKey) }
        case .offline:
            // Transient network failures never burn a launch attempt or settle permanently.
            break
        }
    }
}

/// What a purchase event knows about the install that led to it.
public enum AppleAdsAttributionState: Equatable, Sendable {
    /// Apple answered. `attribution` may be true or false.
    case resolved(AppleAdsAttribution)
    /// Apple has not answered yet, or never will on this install.
    case unknown
}

/// Runs the lookup once per install and answers what is known at purchase time.
@MainActor
public final class AppleAdsAttributionService {
    public typealias TokenProvider = @Sendable () throws -> String

    private let store: AppleAdsAttributionStore
    private let client: AppleAdsAttributionClient
    private let token: TokenProvider
    private var inFlight: Task<Void, Never>?

    public init(store: AppleAdsAttributionStore, client: AppleAdsAttributionClient, token: @escaping TokenProvider) {
        self.store = store; self.client = client; self.token = token
    }

    /// The only entry point the app uses. Nil unless the flag is on, so with the flag off no
    /// token is requested, nothing is sent or stored and no purchase event is logged.
    public static func makeIfEnabled(enabled: Bool = AppleAdsAttributionFlag.platformSupported && AppleAdsAttributionFlag.isEnabled(),
                                     store: @autoclosure () -> AppleAdsAttributionStore = AppleAdsAttributionStore(),
                                     client: @autoclosure () -> AppleAdsAttributionClient = AppleAdsAttributionClient(send: AppleAdsAttributionClient.urlSession),
                                     token: @escaping TokenProvider = AppleAdsAttributionService.systemToken) -> AppleAdsAttributionService? {
        guard enabled else { return nil }
        return AppleAdsAttributionService(store: store(), client: client(), token: token)
    }

    /// AdServices' token, valid for 24 hours. It throws on platforms that cannot make one,
    /// such as some simulators; that launch then counts as an attempt and is otherwise silent.
    public nonisolated static let systemToken: TokenProvider = {
        #if canImport(AdServices)
        return try AAAttribution.attributionToken()
        #else
        throw CocoaError(.featureUnsupported)
        #endif
    }

    /// Call at launch. Does nothing once settled or while a lookup runs. Never blocks launch.
    public func start() {
        guard inFlight == nil, !store.isSettled else { return }
        let store = store, client = client, token = token
        inFlight = Task { [weak self] in
            // The AdServices call is synchronous, so it runs off the main actor.
            let value = await Task.detached(priority: .utility) { try? token() }.value
            let lookup: AppleAdsLookup
            if let value { lookup = await client.lookup(token: value) } else { lookup = .later }
            store.apply(lookup)
            self?.inFlight = nil
        }
    }

    /// The state for a purchase event. Waits for a lookup that is still running (bounded by
    /// three attempts and the request timeout) so a first-session purchase is not logged as
    /// unknown only because Apple had not answered yet.
    public func state() async -> AppleAdsAttributionState {
        await inFlight?.value
        return store.record.map(AppleAdsAttributionState.resolved) ?? .unknown
    }
}

/// The `pro_purchase` event: one verified App Store purchase that unlocked Pro, with the
/// Apple Ads ids when Apple attributed the install. Not a funnel event: `ProFunnelEvent`
/// stays free of identifiers and prices.
public struct ProPurchaseEvent: Equatable, Sendable {
    public static let name = "pro_purchase"

    public let productID: String
    public let price: Decimal?
    public let currency: String?
    /// StoreKit offer type, for example `introductory` for the Yearly free trial. StoreKit's
    /// price reflects the offer's discount, so a free-trial start is not revenue.
    public let offer: String?
    public let attribution: AppleAdsAttributionState

    public init(productID: String, price: Decimal?, currency: String?, offer: String?, attribution: AppleAdsAttributionState) {
        self.productID = productID; self.price = price; self.currency = currency; self.offer = offer; self.attribution = attribution
    }

    public init(_ transaction: ProTransaction, attribution: AppleAdsAttributionState) {
        self.init(productID: transaction.productID, price: transaction.price, currency: transaction.currency,
                  offer: transaction.offer, attribution: attribution)
    }

    /// Flat string fields. `apple_ads` is `true`, `false`, `unknown` or `sample` (Apple's test
    /// record on non-App Store installs); campaign fields appear only for `true` and `sample`.
    public var payload: [String: String] {
        var fields = ["event": Self.name, "product_id": productID]
        if let price { fields["price"] = "\(price)" }
        if let currency { fields["currency"] = currency }
        if let offer { fields["offer"] = offer }
        switch attribution {
        case .unknown:
            fields["apple_ads"] = "unknown"
        case .resolved(let record) where !record.attribution:
            fields["apple_ads"] = "false"
        case .resolved(let record):
            fields["apple_ads"] = record.isSample ? "sample" : "true"
            let ids: [(String, Int64?)] = [("org_id", record.orgId), ("campaign_id", record.campaignId),
                                           ("ad_group_id", record.adGroupId), ("keyword_id", record.keywordId), ("ad_id", record.adId)]
            for (key, value) in ids { if let value { fields[key] = String(value) } }
            let text: [(String, String?)] = [("claim_type", record.claimType), ("conversion_type", record.conversionType),
                                             ("country_or_region", record.countryOrRegion), ("supply_placement", record.supplyPlacement)]
            for (key, value) in text { if let value { fields[key] = value } }
        }
        return fields
    }

    /// One line with sorted keys, for example
    /// `pro_purchase apple_ads=true ad_group_id=2 campaign_id=1 currency=USD price=… product_id=…`.
    public var logLine: String {
        let fields = payload.filter { $0.key != "event" }.sorted { $0.key < $1.key }
        return ([Self.name] + fields.map { "\($0.key)=\($0.value)" }).joined(separator: " ")
    }
}

/// Receives each verified purchase that unlocked Pro. Restores and renewals are not purchases.
@MainActor
public protocol ProPurchaseRecorder: AnyObject {
    func recordPurchase(_ transaction: ProTransaction)
}

/// Logs `pro_purchase` to the unified log on this device only, the same place as the Pro
/// funnel. Arya has no analytics service. Read it with
/// `log stream --predicate 'subsystem == "app.reel" AND category == "pro-attribution"'`.
@MainActor
public final class ProPurchaseAttributionLog: ProPurchaseRecorder {
    private let logger = Logger(subsystem: "app.reel", category: "pro-attribution")
    private let attribution: AppleAdsAttributionService
    /// Test hook; the app leaves it nil.
    var onEvent: ((ProPurchaseEvent) -> Void)?

    public init(attribution: AppleAdsAttributionService) { self.attribution = attribution }

    public func recordPurchase(_ transaction: ProTransaction) {
        let attribution = attribution
        Task { @MainActor [weak self] in
            let event = ProPurchaseEvent(transaction, attribution: await attribution.state())
            self?.logger.notice("\(event.logLine, privacy: .public)")
            self?.onEvent?(event)
        }
    }
}
// END APPLE ADS ATTRIBUTION
