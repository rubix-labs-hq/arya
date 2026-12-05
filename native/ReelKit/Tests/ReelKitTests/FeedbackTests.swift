import Foundation
import XCTest
@testable import ReelKit

final class FeedbackTests: XCTestCase {
    private struct MockTransport: FeedbackTransport {
        let handler: @Sendable (URLRequest) async throws -> (Data, Int)
        func send(_ request: URLRequest) async throws -> (Data, Int) { try await handler(request) }
    }

    func testValidationRejectsShortLongAndInvalidEmail() {
        XCTAssertNotNil(FeedbackSubmission(category: .feature, message: "   hi  ").validationError())
        XCTAssertNotNil(FeedbackSubmission(category: .bug, message: String(repeating: "a", count: 4001)).validationError())
        XCTAssertNotNil(FeedbackSubmission(category: .other, message: "Valid feedback", email: "not-an-email").validationError())
        XCTAssertNil(FeedbackSubmission(category: .feature, message: "Add speed ramping curves").validationError())
        XCTAssertNil(FeedbackSubmission(category: .bug, message: "Timeline snap jumps on zoom", email: "editor@example.com").validationError())
    }

    func testEncodedBodyOmitsOptionalFieldsWhenNil() throws {
        let submission = FeedbackSubmission(category: .export, message: "  Need 24fps ProRes option  ", email: "   ", diagnostics: nil)
        let data = try submission.encodedBody()
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: String])
        XCTAssertEqual(json["category"], "export")
        XCTAssertEqual(json["message"], "Need 24fps ProRes option")
        XCTAssertNil(json["email"])
        XCTAssertNil(json["platform"])
        XCTAssertNil(json["appVersion"])
    }

    func testSubmitSendsExpectedJSONAndReturnsId() async throws {
        let diagnostics = FeedbackDiagnostics(platform: "ipados", appVersion: "1.4.4 (22)", osVersion: "iPadOS 26.6", device: "iPad")
        let submission = FeedbackSubmission(category: .feature, message: "Custom LUT folder support", email: "user@example.com", diagnostics: diagnostics)
        let transport = MockTransport { request in
            XCTAssertEqual(request.httpMethod, "POST")
            XCTAssertEqual(request.url?.absoluteString, "https://editwitharya.app/api/feedback")
            XCTAssertEqual(request.value(forHTTPHeaderField: "Content-Type"), "application/json")
            let body = try XCTUnwrap(request.httpBody)
            let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: String])
            XCTAssertEqual(json["platform"], "ipados")
            XCTAssertEqual(json["email"], "user@example.com")
            return (Data(#"{"received":true,"id":"fb_123456"}"#.utf8), 200)
        }
        let id = try await FeedbackClient.submit(submission, transport: transport)
        XCTAssertEqual(id, "fb_123456")
    }

    func testSubmitMapsRateLimitAndServerErrors() async {
        let submission = FeedbackSubmission(category: .bug, message: "Audio waveform flickers on scroll")
        do {
            _ = try await FeedbackClient.submit(submission, transport: MockTransport { _ in (Data(), 429) })
            XCTFail("Expected rate limit error")
        } catch let error as FeedbackClientError {
            XCTAssertEqual(error, .rateLimited)
        } catch {
            XCTFail("Unexpected error: \(error)")
        }

        do {
            _ = try await FeedbackClient.submit(submission, transport: MockTransport { _ in
                (Data(#"{"error":"invalid_email","message":"Enter a valid email."}"#.utf8), 400)
            })
            XCTFail("Expected server error")
        } catch let error as FeedbackClientError {
            XCTAssertEqual(error, .server("Enter a valid email."))
        } catch {
            XCTFail("Unexpected error: \(error)")
        }
    }

    func testCopyableSummaryIncludesEnvironmentWhenPresent() {
        let diagnostics = FeedbackDiagnostics(platform: "ios", appVersion: "1.4.4", osVersion: "iOS 26.6", device: "iPhone")
        let submission = FeedbackSubmission(category: .bug, message: "Playback pauses after split", diagnostics: diagnostics)
        let summary = submission.copyableSummary()
        XCTAssertTrue(summary.contains("Category: Bug report"))
        XCTAssertTrue(summary.contains("1.4.4 · iOS 26.6 · iPhone (ios)"))
        XCTAssertTrue(summary.contains("Playback pauses after split"))
    }
}
