import Foundation
import XCTest
@testable import ReelKit

/// Apple Ads attribution and the `pro_purchase` payload. No AdServices, network or real sleeps.
@MainActor
final class AppleAdsAttributionTests: XCTestCase {
    // Apple's documented tap-through sample.
    static let sample = """
    {"attribution": true, "orgId": 40669820, "campaignId": 542370539, "conversionType": "Download",
     "clickDate": "2024-10-08T17:17Z", "claimType": "Click", "adGroupId": 542317095, "countryOrRegion": "US",
     "keywordId": 87675432, "adId": 542317136, "supplyPlacement": "APPSTORE_SEARCH_RESULTS"}
    """

    private func defaults() -> UserDefaults {
        let name = "AppleAdsAttributionTests.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        addTeardownBlock { defaults.removePersistentDomain(forName: name) }
        return defaults
    }

    private actor Transport {
        private(set) var requests: [URLRequest] = []
        private var replies: [Result<(Int, String), Error>]
        init(_ replies: [Result<(Int, String), Error>]) { self.replies = replies }
        func send(_ request: URLRequest) throws -> (Data, Int) {
            requests.append(request)
            let (status, body) = try (replies.isEmpty ? .success((500, "")) : replies.removeFirst()).get()
            return (Data(body.utf8), status)
        }
    }

    private actor Sleeps {
        private(set) var values: [Duration] = []
        func add(_ value: Duration) { values.append(value) }
    }

    private struct Offline: Error {}

    private func client(_ transport: Transport, _ sleeps: Sleeps = Sleeps()) -> AppleAdsAttributionClient {
        AppleAdsAttributionClient(send: { try await transport.send($0) }, sleep: { await sleeps.add($0) })
    }

    // MARK: Response parsing

    func testParsesApplesDocumentedTapThroughPayload() throws {
        let record = try AppleAdsAttribution.parse(Data(Self.sample.utf8))
        XCTAssertEqual(record, AppleAdsAttribution(attribution: true, orgId: 40669820, campaignId: 542370539, adGroupId: 542317095,
                                                   keywordId: 87675432, adId: 542317136, conversionType: "Download", claimType: "Click",
                                                   countryOrRegion: "US", supplyPlacement: "APPSTORE_SEARCH_RESULTS"))
    }

    func testParsesNoAttributionAndSearchMatchWithoutKeyword() throws {
        XCTAssertEqual(try AppleAdsAttribution.parse(Data(#"{"attribution": false}"#.utf8)), AppleAdsAttribution(attribution: false))
        // Basic campaigns use search match, which returns no keywordId.
        let basic = try AppleAdsAttribution.parse(Data(#"{"attribution": true, "orgId": 1, "campaignId": 2, "adGroupId": 3, "adId": 4, "claimType": "Impression"}"#.utf8))
        XCTAssertNil(basic.keywordId)
        XCTAssertEqual(basic.campaignId, 2); XCTAssertEqual(basic.adGroupId, 3); XCTAssertEqual(basic.claimType, "Impression")
    }

    func testToleratesStringIdsAndDropsBadOnes() throws {
        let record = try AppleAdsAttribution.parse(Data(#"{"attribution": true, "campaignId": "542370539", "adGroupId": "x", "keywordId": null, "extra": [1]}"#.utf8))
        XCTAssertEqual(record.campaignId, 542370539)
        XCTAssertNil(record.adGroupId); XCTAssertNil(record.keywordId)
    }

    func testRejectsMalformedBodies() {
        for body in ["", "not json", "{}", #"{"attribution": "yes"}"#, "[]"] {
            XCTAssertThrowsError(try AppleAdsAttribution.parse(Data(body.utf8)), body)
        }
    }

    // MARK: Request and retries

    func testRequestIsAPlainTextPostOfTheToken() throws {
        let request = AppleAdsAttributionClient.request(token: "abc+/=")
        XCTAssertEqual(request.url?.absoluteString, "https://api-adservices.apple.com/api/v1/")
        XCTAssertEqual(request.httpMethod, "POST")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "text/plain")
        XCTAssertEqual(request.httpBody, Data("abc+/=".utf8))
    }

    func test404RetriesFiveSecondsApartThenSucceeds() async {
        let transport = Transport([.success((404, "")), .success((404, "")), .success((200, Self.sample))])
        let sleeps = Sleeps()
        let lookup = await client(transport, sleeps).lookup(token: "t")
        guard case .record(let record) = lookup else { return XCTFail("\(lookup)") }
        XCTAssertEqual(record.campaignId, 542370539)
        let requestCount = await transport.requests.count
        let waits = await sleeps.values
        XCTAssertEqual(requestCount, 3)
        XCTAssertEqual(waits, [.seconds(5), .seconds(5)])
    }

    func testStops404AfterThreeAttemptsAndTriesAgainNextLaunch() async {
        let transport = Transport(Array(repeating: .success((404, "")), count: 5))
        let lookup = await client(transport).lookup(token: "t")
        XCTAssertEqual(lookup, .later)
        let requestCount = await transport.requests.count
        XCTAssertEqual(requestCount, AppleAdsAttributionClient.maxAttempts)
    }

    func testTerminalAndTransientStatuses() async {
        let bad = Transport([.success((400, ""))])
        let badLookup = await client(bad).lookup(token: "t")
        XCTAssertEqual(badLookup, .giveUp)
        let garbled = Transport([.success((200, "<html>"))])
        let garbledLookup = await client(garbled).lookup(token: "t")
        XCTAssertEqual(garbledLookup, .giveUp)
        let down = Transport([.success((500, ""))])
        let downLookup = await client(down).lookup(token: "t")
        XCTAssertEqual(downLookup, .later)
        let offline = Transport([.failure(Offline())])
        let offlineLookup = await client(offline).lookup(token: "t")
        XCTAssertEqual(offlineLookup, .later)
        let downCount = await down.requests.count
        XCTAssertEqual(downCount, 1, "500 waits for a later launch")
    }

    // MARK: Flag, storage and once-per-install

    func testFlagDefaultsOffAndOffMeansNothingHappens() async {
        XCTAssertFalse(AppleAdsAttributionFlag.isEnabled(info: [:], defaults: defaults()))
        XCTAssertFalse(AppleAdsAttributionFlag.isEnabled(info: nil, defaults: defaults()))
        XCTAssertFalse(AppleAdsAttributionFlag.isEnabled(info: ["AppleAdsAttributionEnabled": false], defaults: defaults()))
        XCTAssertTrue(AppleAdsAttributionFlag.isEnabled(info: ["AppleAdsAttributionEnabled": true], defaults: defaults()))

        let transport = Transport([.success((200, Self.sample))])
        let store = defaults()
        let service = AppleAdsAttributionService.makeIfEnabled(enabled: false, store: AppleAdsAttributionStore(defaults: store),
                                                               client: self.client(transport), token: { XCTFail("token asked"); return "t" })
        XCTAssertNil(service)
        let requestCount = await transport.requests.count
        XCTAssertEqual(requestCount, 0)
        XCTAssertTrue(store.dictionaryRepresentation().keys.filter { $0.hasPrefix("ads.") }.isEmpty)
    }

    func testShippedInfoPlistKeepsTheFlagOff() throws {
        let plist = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("../../../App/iOS/Info.plist")
        let info = try XCTUnwrap(NSDictionary(contentsOf: plist) as? [String: Any])
        XCTAssertEqual(info[AppleAdsAttributionFlag.infoKey] as? Bool, false)
    }

    func testLooksUpOncePerInstallAndStoresTheRecord() async throws {
        let transport = Transport([.success((200, Self.sample))])
        let defaults = defaults()
        let store = AppleAdsAttributionStore(defaults: defaults)
        let service = try XCTUnwrap(AppleAdsAttributionService.makeIfEnabled(enabled: true, store: store, client: client(transport), token: { "t" }))
        service.start()
        let state = await service.state()
        guard case .resolved(let record) = state else { return XCTFail("\(state)") }
        XCTAssertEqual(record.adGroupId, 542317095)
        XCTAssertTrue(store.isSettled)

        // Next launch: a new service over the same defaults does not ask again.
        let again = AppleAdsAttributionService(store: AppleAdsAttributionStore(defaults: defaults), client: client(transport), token: { "t" })
        again.start()
        let againState = await again.state()
        XCTAssertEqual(againState, state)
        let requestCount = await transport.requests.count
        XCTAssertEqual(requestCount, 1)
    }

    func testTokenFailuresRetryOnLaterLaunchesThenStop() async {
        let defaults = defaults()
        struct NoToken: Error {}
        for _ in 0..<(AppleAdsAttributionStore.maxLaunchAttempts + 2) {
            let service = AppleAdsAttributionService(store: AppleAdsAttributionStore(defaults: defaults),
                                                     client: client(Transport([])), token: { throw NoToken() })
            service.start()
            let state = await service.state()
            XCTAssertEqual(state, .unknown)
        }
        let store = AppleAdsAttributionStore(defaults: defaults)
        XCTAssertTrue(store.isSettled)
        XCTAssertEqual(store.attempts, AppleAdsAttributionStore.maxLaunchAttempts)
        XCTAssertNil(store.record)
    }

    func testOfflineURLErrorsDoNotBurnAttemptsOrSettle() async {
        let offlineLookup = await client(Transport([.failure(URLError(.notConnectedToInternet))])).lookup(token: "t")
        XCTAssertEqual(offlineLookup, .offline)
        let timedOutLookup = await client(Transport([.failure(URLError(.timedOut))])).lookup(token: "t")
        XCTAssertEqual(timedOutLookup, .offline)

        let defaults = defaults()
        for _ in 0..<(AppleAdsAttributionStore.maxLaunchAttempts + 3) {
            let service = AppleAdsAttributionService(store: AppleAdsAttributionStore(defaults: defaults),
                                                     client: client(Transport([.failure(URLError(.notConnectedToInternet))])),
                                                     token: { "t" })
            service.start()
            let state = await service.state()
            XCTAssertEqual(state, .unknown)
        }
        let store = AppleAdsAttributionStore(defaults: defaults)
        XCTAssertFalse(store.isSettled, "Offline launches must not permanently settle attribution")
        XCTAssertEqual(store.attempts, 0, "Offline launches must not burn launch attempts")

        // Coming back online later still fetches and settles attribution cleanly.
        let online = AppleAdsAttributionService(store: AppleAdsAttributionStore(defaults: defaults),
                                                client: client(Transport([.success((200, Self.sample))])),
                                                token: { "t" })
        online.start()
        let resolved = await online.state()
        guard case .resolved(let record) = resolved else { return XCTFail("\(resolved)") }
        XCTAssertEqual(record.campaignId, 542370539)
        XCTAssertTrue(store.isSettled)
        XCTAssertEqual(store.attempts, 1)
    }

    // MARK: pro_purchase payload

    private func transaction(_ plan: ProPlan, price: Decimal?, currency: String? = "USD", offer: String? = nil) -> ProTransaction {
        ProTransaction(id: 7, productID: plan.productID, price: price, currency: currency, offer: offer) {}
    }

    func testPurchasePayloadCarriesAppleAdsIdsWhenAttributed() throws {
        let record = try AppleAdsAttribution.parse(Data(Self.sample.utf8))
        let event = ProPurchaseEvent(transaction(.lifetime, price: Decimal(string: "49.99")), attribution: .resolved(record))
        XCTAssertEqual(event.payload, [
            "event": "pro_purchase", "product_id": "app.reel.ios.pro.lifetime", "price": "49.99", "currency": "USD",
            "apple_ads": "true", "org_id": "40669820", "campaign_id": "542370539", "ad_group_id": "542317095",
            "keyword_id": "87675432", "ad_id": "542317136", "claim_type": "Click", "conversion_type": "Download",
            "country_or_region": "US", "supply_placement": "APPSTORE_SEARCH_RESULTS",
        ])
        XCTAssertTrue(event.logLine.hasPrefix("pro_purchase ad_group_id=542317095 ad_id=542317136 apple_ads=true campaign_id=542370539"), event.logLine)
    }

    func testPurchasePayloadOmitsIdsWhenNotAttributedOrUnknown() {
        let organic = ProPurchaseEvent(transaction(.monthly, price: Decimal(string: "2.99")), attribution: .resolved(AppleAdsAttribution(attribution: false, campaignId: 9)))
        XCTAssertEqual(organic.payload, ["event": "pro_purchase", "product_id": "app.reel.ios.pro.monthly", "price": "2.99",
                                         "currency": "USD", "apple_ads": "false"])
        let unknown = ProPurchaseEvent(transaction(.monthly, price: nil, currency: nil), attribution: .unknown)
        XCTAssertEqual(unknown.payload, ["event": "pro_purchase", "product_id": "app.reel.ios.pro.monthly", "apple_ads": "unknown"])
    }

    func testYearlyTrialPurchaseIsMarkedAsAnIntroductoryOffer() {
        let event = ProPurchaseEvent(transaction(.yearly, price: 0, offer: "introductory"),
                                     attribution: .resolved(AppleAdsAttribution(attribution: true, campaignId: 1, adGroupId: 2)))
        XCTAssertEqual(event.payload["price"], "0")
        XCTAssertEqual(event.payload["offer"], "introductory")
        XCTAssertEqual(event.payload["campaign_id"], "1")
        XCTAssertNil(event.payload["keyword_id"])
    }

    func testApplesSampleRecordIsLabelledAsSample() {
        let sample = AppleAdsAttribution(attribution: true, orgId: 1234567890, campaignId: 1234567890, adGroupId: 1234567890, keywordId: 12323222)
        let event = ProPurchaseEvent(transaction(.lifetime, price: 50), attribution: .resolved(sample))
        XCTAssertEqual(event.payload["apple_ads"], "sample")
        XCTAssertEqual(event.payload["campaign_id"], "1234567890")
        XCTAssertFalse(AppleAdsAttributionFlag.platformSupported, "Tests run on macOS, which never turns attribution on")
    }

    // MARK: Controller hook

    private final class Purchases: ProPurchaseRecorder {
        var transactions: [ProTransaction] = []
        func recordPurchase(_ transaction: ProTransaction) { transactions.append(transaction) }
    }

    private final class Store: ProStoreClient {
        var canMakePayments = true
        var access: ProAccess = .free
        let updates: AsyncStream<ProTransactionUpdate>
        let feed: AsyncStream<ProTransactionUpdate>.Continuation
        init() { (updates, feed) = AsyncStream.makeStream(of: ProTransactionUpdate.self) }
        func products(for ids: [String]) async throws -> [ProProduct] {
            ProPlan.allCases.map { ProProduct(plan: $0, displayName: $0.rawValue, displayPrice: "x") }
        }
        func currentAccess() async -> ProAccess { access }
        func transactionUpdates() -> AsyncStream<ProTransactionUpdate> { updates }
        func restore() async throws {}
    }

    func testControllerReportsVerifiedUnlockingPurchasesOnly() async {
        let store = Store()
        let controller = ProPurchaseController(client: store)
        let purchases = Purchases()
        controller.purchases = purchases
        await controller.loadProducts()

        // Verified but the App Store does not show Pro: not reported.
        await controller.purchase(.monthly) { _ in .verified(self.transaction(.monthly, price: 3)) }
        XCTAssertTrue(purchases.transactions.isEmpty)
        // Unverified and cancelled: not reported.
        await controller.purchase(.monthly) { _ in .unverified(self.transaction(.monthly, price: 3)) }
        await controller.purchase(.monthly) { _ in .userCancelled }
        XCTAssertTrue(purchases.transactions.isEmpty)

        store.access = .lifetime
        await controller.purchase(.lifetime) { id in
            .verified(ProTransaction(id: 8, productID: id, price: 50, currency: "USD") {})
        }
        XCTAssertEqual(purchases.transactions.map(\.id), [8])
        XCTAssertEqual(purchases.transactions.first?.currency, "USD")

        // A renewal or other update outside a purchase is not a new purchase.
        await controller.handle(.verified(ProTransaction(id: 9, productID: ProPlan.lifetime.productID) {}))
        await controller.restore()
        XCTAssertEqual(purchases.transactions.map(\.id), [8])
    }

    func testAskToBuyApprovalIsReportedWhenItArrives() async {
        let store = Store()
        let controller = ProPurchaseController(client: store)
        let purchases = Purchases()
        controller.purchases = purchases
        await controller.loadProducts()
        await controller.purchase(.yearly) { _ in .pending }
        XCTAssertTrue(purchases.transactions.isEmpty)
        store.access = .subscribed(.yearly)
        await controller.handle(.verified(ProTransaction(id: 11, productID: ProPlan.yearly.productID, price: 0, offer: "introductory") {}))
        XCTAssertEqual(purchases.transactions.map(\.id), [11])
    }

    func testAttributionLogWaitsForTheLookupBeforeLogging() async throws {
        let transport = Transport([.success((404, "")), .success((200, Self.sample))])
        let service = AppleAdsAttributionService(store: AppleAdsAttributionStore(defaults: defaults()), client: client(transport), token: { "t" })
        let log = ProPurchaseAttributionLog(attribution: service)
        let logged = expectation(description: "logged")
        var events: [ProPurchaseEvent] = []
        log.onEvent = { events.append($0); logged.fulfill() }
        service.start()
        log.recordPurchase(transaction(.lifetime, price: 50))
        await fulfillment(of: [logged], timeout: 5)
        XCTAssertEqual(events.first?.payload["apple_ads"], "true")
        XCTAssertEqual(events.first?.payload["campaign_id"], "542370539")
    }
}
