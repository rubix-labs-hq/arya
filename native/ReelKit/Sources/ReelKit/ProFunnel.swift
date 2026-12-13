import Foundation
import os

// BEGIN PRO FUNNEL
/// How the Arya Pro screen orders and pre-selects plans. Yearly leads with its free trial,
/// then Lifetime as the pay-once anchor, then Monthly. Product IDs and `ProPlan.allCases`
/// stay as they are; only the order shown to people changes.
public enum ProPaywall {
    public static let order: [ProPlan] = [.yearly, .lifetime, .monthly]

    public static func ordered(_ products: [ProProduct]) -> [ProProduct] {
        order.compactMap { plan in products.first { $0.plan == plan } }
    }

    /// Keeps the current choice while it is still offered; otherwise picks the first offered
    /// plan in display order. Nothing is pre-selected when nothing is offered.
    public static func selection(current: ProPlan?, offered: [ProPlan]) -> ProPlan? {
        if let current, offered.contains(current) { return current }
        return order.first { offered.contains($0) }
    }
}

/// The introductory offer StoreKit reports for a subscription, reduced to what the trial copy needs.
public struct ProIntroOffer: Equatable, Sendable {
    public enum Unit: Sendable { case day, week, month, year }
    public let isFreeTrial: Bool
    public let value: Int
    public let unit: Unit

    public init(isFreeTrial: Bool, value: Int, unit: Unit) {
        self.isFreeTrial = isFreeTrial; self.value = value; self.unit = unit
    }
}

public enum ProTrial {
    /// The free-trial length to show, for example "7 days", or nil when there is no free-trial
    /// offer or this Apple Account is not eligible for it. Weeks are shown as days, so a trial
    /// set up as one week or as seven days reads the same.
    public static func length(offer: ProIntroOffer?, eligible: Bool) -> String? {
        guard eligible, let offer, offer.isFreeTrial, offer.value > 0 else { return nil }
        let value: Int, unit: String
        switch offer.unit {
        case .day: (value, unit) = (offer.value, "day")
        case .week: (value, unit) = (offer.value * 7, "day")
        case .month: (value, unit) = (offer.value, "month")
        case .year: (value, unit) = (offer.value, "year")
        }
        return "\(value) \(unit)\(value == 1 ? "" : "s")"
    }
}

/// Coarse, fixed reasons for a failed purchase. Never raw error text.
public enum ProFailReason: String, Sendable {
    case notAllowed = "not_allowed"
    case network
    case productUnavailable = "product_unavailable"
    case unverified
    case notUnlocked = "not_unlocked"
    case storeError = "store_error"
}

/// One step in the Arya Pro funnel. Events carry only the event name, the plan and a fixed
/// reason: no identifiers, prices or personal data.
public enum ProFunnelEvent: Equatable, Sendable {
    /// The Arya Pro screen appeared with at least one plan to buy.
    case paywallView
    /// The person tapped a plan row.
    case planTap(ProPlan)
    /// A verified App Store transaction unlocked Pro.
    case purchaseSuccess(ProPlan)
    /// The purchase did not go through for a reason other than the person cancelling.
    case purchaseFail(ProPlan, ProFailReason)
    /// The person closed Apple's purchase sheet.
    case purchaseCancel(ProPlan)
    /// Restore Purchases brought back a Lifetime purchase or a subscription that was not active before.
    case restoreSuccess

    public var name: String {
        switch self {
        case .paywallView: return "paywall_view"
        case .planTap: return "plan_tap"
        case .purchaseSuccess: return "purchase_success"
        case .purchaseFail: return "purchase_fail"
        case .purchaseCancel: return "purchase_cancel"
        case .restoreSuccess: return "restore_success"
        }
    }

    public var plan: ProPlan? {
        switch self {
        case .planTap(let plan), .purchaseSuccess(let plan), .purchaseFail(let plan, _), .purchaseCancel(let plan): return plan
        case .paywallView, .restoreSuccess: return nil
        }
    }

    public var reason: ProFailReason? {
        if case .purchaseFail(_, let reason) = self { return reason }
        return nil
    }

    /// One line, for example `pro_funnel event=purchase_fail plan=yearly reason=network`.
    public var logLine: String {
        var line = "pro_funnel event=\(name)"
        if let plan { line += " plan=\(plan.rawValue)" }
        if let reason { line += " reason=\(reason.rawValue)" }
        return line
    }
}

/// Where funnel events go. Arya has no analytics service, so the app records them locally.
@MainActor
public protocol ProFunnelRecorder: AnyObject {
    func record(_ event: ProFunnelEvent)
}

/// Writes each event to the unified log on this device only. Nothing is sent anywhere.
/// Read it in Console.app (device connected, filter `category:pro-funnel`) or with
/// `log stream --predicate 'subsystem == "app.reel" AND category == "pro-funnel"'`.
@MainActor
public final class ProFunnelLog: ProFunnelRecorder {
    private let logger = Logger(subsystem: "app.reel", category: "pro-funnel")

    public init() {}

    public func record(_ event: ProFunnelEvent) {
        // Notice level so the line shows in Console without enabling info or debug messages.
        logger.notice("\(event.logLine, privacy: .public)")
    }
}
// END PRO FUNNEL
