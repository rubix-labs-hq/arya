import XCTest
@testable import ReelKit

final class QuickCutTests: XCTestCase {
    func testEditOpensInSharedCore() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let result = try await QuickCut.build(in: dir, name: "Test", sources: [Support.fixture("still.png"), Support.fixture("clip.mp4"), Support.fixture("still.png")], mode: .short, captions: false, coreScript: Support.core())
        let project = parse(try String(contentsOf: dir.appendingPathComponent("reel.project.json"), encoding: .utf8))
        XCTAssertEqual(project["width"] as? Int, 1080)
        XCTAssertEqual(project["height"] as? Int, 1920)
        let tracks = try XCTUnwrap(project["tracks"] as? [[String: Any]])
        let clips = try XCTUnwrap(tracks.first?["clips"] as? [[String: Any]])
        XCTAssertEqual(clips.count, 3)
        XCTAssertEqual(clips.first?["fit"] as? String, "cover")
        XCTAssertEqual(clips[1]["start"] as? Double, 2)
        XCTAssertNotEqual(clips.first?["src"] as? String, clips.last?["src"] as? String)
        let music = try XCTUnwrap(tracks.first { $0["id"] as? String == "A3" }?["clips"] as? [[String: Any]])
        XCTAssertEqual(music.count, 1)
        XCTAssertFalse(result.missingCaptions)
        XCTAssertTrue(FileManager.default.fileExists(atPath: Support.fixture("still.png").path))
    }

    func testSourceFormatAndBadMedia() async throws {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: dir) }
        let video = Support.fixture("rotated.mov")
        let facts = parse(try await MediaProbe.probe(video).text)
        _ = try await QuickCut.build(in: dir, name: "Test", sources: [video], mode: .original, captions: false, coreScript: Support.core())
        let project = parse(try String(contentsOf: dir.appendingPathComponent("reel.project.json"), encoding: .utf8))
        XCTAssertEqual(project["width"] as? Int, facts["width"] as? Int)
        XCTAssertEqual(project["height"] as? Int, facts["height"] as? Int)
        let other = dir.appendingPathComponent("bad")
        do {
            _ = try await QuickCut.build(in: other, name: "Test", sources: [Support.fixture("tone.m4a")], mode: .short, captions: false, coreScript: Support.core())
            XCTFail("accepted audio")
        } catch { XCTAssertFalse(FileManager.default.fileExists(atPath: other.appendingPathComponent("reel.project.json").path)) }
    }
}

extension QuickCutTests {
    @MainActor
    func testMilestonesAreCoarseAndReturnRequiresAnotherLaunch() async throws {
        let suite = UUID().uuidString
        let defaults = try XCTUnwrap(UserDefaults(suiteName: suite))
        defer { defaults.removePersistentDomain(forName: suite) }
        let first = EditingMilestones(defaults: defaults)
        first.mark(.edited)
        first.mark(.edited)
        XCTAssertTrue(first.summary.contains("Edited on another launch: no"))
        let next = EditingMilestones(defaults: defaults)
        next.mark(.edited)
        next.mark(.exported)
        XCTAssertTrue(next.summary.contains("Edited on another launch: yes"))
        XCTAssertTrue(next.summary.contains("Exported video: yes"))
        XCTAssertTrue(next.summary.contains("Viewed Pro: no"))
    }

    func testSpeechTimesAreClippedToEachShotAndAcceptedByCore() throws {
        let words = (0..<6).map { Transcriber.Word(t: Double($0) * 0.4, end: Double($0) * 0.4 + 0.5, text: "hello", confidence: 1) }
        let cues = QuickCut.captionsFor(words, start: 2, duration: 2)
        XCTAssertEqual(cues.count, 2)
        XCTAssertEqual(cues.first?["t"] as? Double, 2)
        XCTAssertEqual(cues.last?["end"] as? Double, 4)
        let core = try ReelCore(scriptURL: Support.core())
        let ops: [[String: Any]] = [["op": "captions", "style": ["preset": "karaoke"], "items": cues, "burnIn": true]]
        let result = try core.applyOps(project: core.newProject(name: "Speech"), ops: JSON(any: ops).text)
        XCTAssertTrue(result.project.contains("hello"))
    }
}
