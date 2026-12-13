import Foundation

// BEGIN FEEDBACK CLIENT
public enum FeedbackCategory: String, CaseIterable, Identifiable, Codable, Sendable {
    case feature
    case bug
    case export
    case other

    public var id: String { rawValue }

    public var title: String {
        switch self {
        case .feature: return "Feature idea"
        case .bug: return "Bug report"
        case .export: return "Export or Pro"
        case .other: return "Something else"
        }
    }

    public var symbol: String {
        switch self {
        case .feature: return "lightbulb"
        case .bug: return "ant"
        case .export: return "square.and.arrow.up"
        case .other: return "bubble.left"
        }
    }

    public var placeholder: String {
        switch self {
        case .feature: return "What tool, format, or workflow would make Arya more useful to you?"
        case .bug: return "What happened, and what were you doing right before?"
        case .export: return "Questions or ideas about 1080p, 4K, ProRes, HDR, or Arya Pro?"
        case .other: return "Tell us what is working well or what could be better."
        }
    }
}

public struct FeedbackDiagnostics: Equatable, Codable, Sendable {
    public let platform: String
    public let appVersion: String
    public let osVersion: String
    public let device: String

    public init(platform: String, appVersion: String, osVersion: String, device: String) {
        self.platform = platform
        self.appVersion = appVersion
        self.osVersion = osVersion
        self.device = device
    }

    public var summaryLine: String {
        [appVersion, osVersion, device]
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: " · ")
    }
}

public struct FeedbackSubmission: Equatable, Sendable {
    public static let endpoint = URL(string: "https://editwitharya.app/api/feedback")!
    public static let minimumMessageLength = 5
    public static let maximumMessageLength = 4000
    public static let maximumEmailLength = 254

    public let category: FeedbackCategory
    public let message: String
    public let email: String?
    public let diagnostics: FeedbackDiagnostics?

    public init(category: FeedbackCategory, message: String, email: String? = nil, diagnostics: FeedbackDiagnostics? = nil) {
        self.category = category
        self.message = message
        self.email = email
        self.diagnostics = diagnostics
    }

    public var trimmedMessage: String {
        message.trimmingCharacters(in: .whitespacesAndNewlines)
    }

    public var trimmedEmail: String? {
        guard let email else { return nil }
        let value = email.trimmingCharacters(in: .whitespacesAndNewlines)
        return value.isEmpty ? nil : value
    }

    /// Returns a user-facing validation message, or nil when ready to send.
    public func validationError() -> String? {
        let text = trimmedMessage
        if text.count < Self.minimumMessageLength {
            return "Please enter at least \(Self.minimumMessageLength) characters."
        }
        if text.count > Self.maximumMessageLength {
            return "Please keep feedback under \(Self.maximumMessageLength) characters."
        }
        if let address = trimmedEmail {
            if address.count > Self.maximumEmailLength || !Self.isPlausibleEmail(address) {
                return "Enter a valid email address, or leave it blank."
            }
        }
        return nil
    }

    public func encodedBody() throws -> Data {
        var payload: [String: String] = [
            "category": category.rawValue,
            "message": trimmedMessage,
        ]
        if let address = trimmedEmail {
            payload["email"] = address
        }
        if let diagnostics {
            payload["platform"] = diagnostics.platform
            payload["appVersion"] = diagnostics.appVersion
            payload["osVersion"] = diagnostics.osVersion
            payload["device"] = diagnostics.device
        }
        return try JSONSerialization.data(withJSONObject: payload, options: [.sortedKeys])
    }

    /// Plain-text report the user can copy if offline or delivery fails.
    public func copyableSummary() -> String {
        var lines = ["Category: \(category.title)"]
        if let diagnostics, !diagnostics.summaryLine.isEmpty {
            lines.append("Environment: \(diagnostics.summaryLine) (\(diagnostics.platform))")
        }
        lines.append("")
        lines.append(trimmedMessage)
        return lines.joined(separator: "\n")
    }

    private static func isPlausibleEmail(_ value: String) -> Bool {
        !value.contains("\n") && !value.contains("\r") &&
        value.range(
            of: #"^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*@(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,63}$"#,
            options: .regularExpression
        ) != nil
    }
}

public enum FeedbackClientError: LocalizedError, Equatable, Sendable {
    case validation(String)
    case rateLimited
    case unavailable
    case server(String)
    case network

    public var errorDescription: String? {
        switch self {
        case .validation(let message): return message
        case .rateLimited: return "Too many messages sent recently. Please try again in a few minutes."
        case .unavailable: return "Feedback is temporarily unavailable. You can copy your note or open GitHub Issues."
        case .server(let message): return message
        case .network: return "Could not reach the Arya feedback server. Check your connection, or copy your note."
        }
    }
}

public protocol FeedbackTransport: Sendable {
    func send(_ request: URLRequest) async throws -> (Data, Int)
}

public struct URLSessionFeedbackTransport: FeedbackTransport {
    public init() {}

    public func send(_ request: URLRequest) async throws -> (Data, Int) {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 15
        config.timeoutIntervalForResource = 20
        config.httpCookieAcceptPolicy = .never
        config.httpShouldSetCookies = false
        let session = URLSession(configuration: config)
        defer { session.finishTasksAndInvalidate() }
        let (data, response) = try await session.data(for: request)
        guard let http = response as? HTTPURLResponse else { throw FeedbackClientError.network }
        return (data, http.statusCode)
    }
}

public enum FeedbackClient {
    public static func submit(
        _ submission: FeedbackSubmission,
        endpoint: URL = FeedbackSubmission.endpoint,
        transport: FeedbackTransport = URLSessionFeedbackTransport()
    ) async throws -> String {
        if let error = submission.validationError() {
            throw FeedbackClientError.validation(error)
        }
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.httpBody = try submission.encodedBody()

        let data: Data
        let status: Int
        do {
            (data, status) = try await transport.send(request)
        } catch let error as FeedbackClientError {
            throw error
        } catch {
            throw FeedbackClientError.network
        }

        let parsed = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
        if (200...299).contains(status) {
            return (parsed?["id"] as? String) ?? "sent"
        }
        if status == 429 { throw FeedbackClientError.rateLimited }
        if status == 503 { throw FeedbackClientError.unavailable }
        if let message = parsed?["message"] as? String, !message.isEmpty {
            throw FeedbackClientError.server(message)
        }
        throw FeedbackClientError.unavailable
    }
}
// END FEEDBACK CLIENT
