import Darwin
import Foundation
import XCTest
@testable import ReelKit

final class NativeExportIntegrityTests: XCTestCase {
    private let original = Data("synthetic original bytes".utf8)
    private let rendered = Data("synthetic output bytes".utf8)

    private func fixture(_ action: (URL, ProjectFolder) throws -> Void) throws {
        let root = try Support.tempFolder("native-export-integrity")
        defer { try? FileManager.default.removeItem(at: root) }
        try FileManager.default.createDirectory(at: root.appendingPathComponent("media"), withIntermediateDirectories: true)
        try action(root, ProjectFolder(root: root))
    }
    private func sourceProject(_ src: String, proxy: String? = nil, lut: String? = nil) -> String {
        var asset: [String: Any] = ["assetKind": "video"]
        if let proxy { asset["proxy"] = proxy }
        return JSON(any: ["assets": [src: asset], "tracks": [["clips": [["src": src, "grade": ["lut": lut ?? ""]]]]]]).text
    }

    func testSourceReplacementWithRestoredSizeAndMtimeRejects() throws {
        try fixture { root, folder in
            let src = root.appendingPathComponent("media/source.mov")
            try original.write(to: src)
            let before = try FileManager.default.attributesOfItem(atPath: src.path)
            let capture = try NativeExportSources.capture(project: sourceProject("media/source.mov"), folder: folder)
            try Data(repeating: 65, count: original.count).write(to: src)
            try FileManager.default.setAttributes([.modificationDate: before[.modificationDate]!], ofItemAtPath: src.path)
            XCTAssertThrowsError(try capture.validate(folder: folder))
            XCTAssertEqual(try Data(contentsOf: src), Data(repeating: 65, count: original.count))
        }
    }

    func testSourceDirectoryReplacementRejectsSameFileMovedToNewParent() throws {
        try fixture { root, folder in
            let src = root.appendingPathComponent("media/source.mov")
            try original.write(to: src)
            let capture = try NativeExportSources.capture(project: sourceProject("media/source.mov"), folder: folder)
            let old = root.appendingPathComponent("media-before")
            try FileManager.default.moveItem(at: root.appendingPathComponent("media"), to: old)
            try FileManager.default.createDirectory(at: root.appendingPathComponent("media"), withIntermediateDirectories: true)
            try FileManager.default.moveItem(at: old.appendingPathComponent("source.mov"), to: src)
            XCTAssertThrowsError(try capture.validate(folder: folder))
            XCTAssertEqual(try Data(contentsOf: src), original)
        }
    }

    func testAudioProxyAndLUTAreCapturedAndChangedLUTRejects() throws {
        try fixture { root, folder in
            for name in ["source.wav", "proxy.mov", "grade.cube"] { try original.write(to: root.appendingPathComponent("media/" + name)) }
            let capture = try NativeExportSources.capture(project: sourceProject("media/source.wav", proxy: "media/proxy.mov", lut: "media/grade.cube"), folder: folder)
            XCTAssertEqual(capture.files.map(\.alias), ["media/grade.cube", "media/proxy.mov", "media/source.wav"])
            try rendered.write(to: root.appendingPathComponent("media/grade.cube"))
            XCTAssertThrowsError(try capture.validate(folder: folder))
        }
    }

    func testMissingAndFIFOSourcesRejectWithoutReading() throws {
        try fixture { root, folder in
            XCTAssertThrowsError(try NativeExportSources.capture(project: sourceProject("media/missing.mov"), folder: folder))
            let fifo = root.appendingPathComponent("media/fifo.mov")
            XCTAssertEqual(Darwin.mkfifo(fifo.path, 0o600), 0)
            XCTAssertThrowsError(try NativeExportSources.capture(project: sourceProject("media/fifo.mov"), folder: folder))
        }
    }

    func testExistingEmptyRegularDirectoryFIFOAndDanglingLinkOutputsReject() throws {
        try fixture { root, folder in
            try FileManager.default.createDirectory(at: root.appendingPathComponent("renders"), withIntermediateDirectories: true)
            for name in ["full.png", "empty.png"] {
                let url = root.appendingPathComponent("renders/" + name)
                try (name == "full.png" ? original : Data()).write(to: url)
                XCTAssertThrowsError(try NativeExportOutput(folder: folder, destination: url))
                XCTAssertEqual(try Data(contentsOf: url), name == "full.png" ? original : Data())
            }
            let dir = root.appendingPathComponent("renders/sequence.frames")
            try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
            XCTAssertThrowsError(try NativeExportOutput(folder: folder, destination: dir))
            let fifo = root.appendingPathComponent("renders/fifo.png")
            XCTAssertEqual(Darwin.mkfifo(fifo.path, 0o600), 0)
            XCTAssertThrowsError(try NativeExportOutput(folder: folder, destination: fifo))
            let link = root.appendingPathComponent("renders/link.png")
            try FileManager.default.createSymbolicLink(at: link, withDestinationURL: root.appendingPathComponent("missing"))
            XCTAssertThrowsError(try NativeExportOutput(folder: folder, destination: link))
        }
    }

    func testLateCollisionPreservesOriginalAndOwnedPart() throws {
        try fixture { root, folder in
            let output = root.appendingPathComponent("renders/final.mp4")
            let publication = try NativeExportOutput(folder: folder, destination: output)
            try rendered.write(to: publication.part)
            try original.write(to: output)
            XCTAssertThrowsError(try publication.publish())
            XCTAssertEqual(try Data(contentsOf: output), original)
            XCTAssertEqual(try Data(contentsOf: publication.part), rendered)
            publication.cleanup()
            XCTAssertFalse(FileManager.default.fileExists(atPath: publication.part.path))
        }
    }

    func testExclusiveSequencePublicationAndCancellationCleanup() throws {
        try fixture { root, folder in
            let output = root.appendingPathComponent("renders/final.frames")
            let publication = try NativeExportOutput(folder: folder, destination: output)
            try FileManager.default.createDirectory(at: publication.part, withIntermediateDirectories: false)
            try rendered.write(to: publication.part.appendingPathComponent("frame_00001.png"))
            XCTAssertEqual(try publication.publish(), output)
            XCTAssertEqual(try Data(contentsOf: output.appendingPathComponent("frame_00001.png")), rendered)
            publication.cleanup()
            let cancelled = try NativeExportOutput(folder: folder, destination: root.appendingPathComponent("renders/cancelled.mp4"))
            try rendered.write(to: cancelled.part)
            cancelled.cleanup()
            XCTAssertFalse(FileManager.default.fileExists(atPath: cancelled.destination.path))
            XCTAssertFalse(FileManager.default.fileExists(atPath: cancelled.part.path))
        }
    }

    func testOutputParentSwapRejectsAndCleansOnlyDetachedOwnedStaging() throws {
        try fixture { root, folder in
            let publication = try NativeExportOutput(folder: folder, destination: root.appendingPathComponent("renders/final.mp4"))
            try rendered.write(to: publication.part)
            let old = root.appendingPathComponent("renders-before")
            try FileManager.default.moveItem(at: root.appendingPathComponent("renders"), to: old)
            try FileManager.default.createDirectory(at: root.appendingPathComponent("renders"), withIntermediateDirectories: false)
            let sentinel = root.appendingPathComponent("renders/keep.mp4")
            try original.write(to: sentinel)
            XCTAssertThrowsError(try publication.publish())
            publication.cleanup()
            XCTAssertEqual(try Data(contentsOf: sentinel), original)
            XCTAssertFalse(FileManager.default.fileExists(atPath: publication.destination.path))
            XCTAssertFalse(FileManager.default.fileExists(atPath: old.appendingPathComponent(publication.part.deletingLastPathComponent().lastPathComponent + "/output.part").path))
        }
    }

    func testStillSourceChangeAtPublicationRejectsAndKeepsExistingSources() async throws {
        let root = try Support.tempFolder("still-source-suspend")
        defer { try? FileManager.default.removeItem(at: root) }
        let folder = ProjectFolder(root: root), core = try ReelCore(scriptURL: Support.core())
        var fields = parse(try core.newProject(name: "Source capture", options: #"{"width":64,"height":64,"fps":1}"#))
        let source = root.appendingPathComponent("source.wav")
        try original.write(to: source)
        fields["assets"] = ["source.wav": ["assetKind": "audio", "duration": 1, "hasAudio": true]]
        let project = try core.applyOps(project: JSON(any: fields).text, ops: #"[{"op":"add_color","dur":1},{"op":"append","src":"source.wav","track":"A1","dur":1}]"#).project
        let renderer = try ReelMetalRenderer(folder: folder, coreScriptURL: Support.core())
        let replacement = rendered
        do {
            _ = try await renderer.still(project: project, at: 0, name: "changed.png") { try replacement.write(to: source) }
            XCTFail("A source changed before still publication")
        } catch { XCTAssertTrue(error.localizedDescription.contains("source changed")) }
        XCTAssertEqual(try Data(contentsOf: source), replacement)
        XCTAssertFalse(FileManager.default.fileExists(atPath: root.appendingPathComponent(".reel/frames/changed.png").path))
    }

    func testUnusedMediaAndRetainedOriginalsDoNotBlockNativeCaptureWhileOverwriteProtectionKeepsThem() throws {
        try fixture { root, folder in
            try original.write(to: root.appendingPathComponent("media/used.mov"))
            try original.write(to: root.appendingPathComponent("media/used-proxy.mov"))
            try original.write(to: root.appendingPathComponent("media/nested.wav"))
            let project = JSON(any: [
                "assets": [
                    "media/used.mov": ["assetKind": "video", "proxy": "media/used-proxy.mov"],
                    "media/nested.wav": ["assetKind": "audio"],
                    "media/unused-missing.mov": ["assetKind": "video", "proxy": ".reel/proxies/unused-missing.mp4"],
                ],
                "tracks": [[
                    "id": "V1",
                    "kind": "video",
                    "clips": [[
                        "id": "c1",
                        "kind": "video",
                        "src": "media/used.mov",
                        "start": 0,
                        "dur": 2,
                        "noiseReduction": ["src": "media/original-nr-missing.mov", "in": 0],
                        "deshake": ["src": "media/original-deshake-missing.mov", "in": 0],
                        "retime": ["src": "media/original-retime-missing.mov", "in": 0],
                        "magicMask": ["src": "media/original-mask-missing.mov", "in": 0],
                    ]],
                ]],
                // A composition whose id matches a retained-original key must still have its sources captured.
                "comps": [
                    "retime": [
                        "id": "retime",
                        "tracks": [[
                            "id": "A1",
                            "kind": "audio",
                            "clips": [["id": "c2", "kind": "audio", "src": "media/nested.wav", "start": 0, "dur": 2]],
                        ]],
                    ],
                ],
                "library": [
                    "version": 1,
                    "items": [["id": "l1", "body": ["clip": ["grade": ["lut": "media/library-missing.cube"]]]]],
                ],
            ]).text

            let captured = try NativeExportSources.capture(project: project, folder: folder)
            XCTAssertEqual(captured.files.map(\.alias), ["media/nested.wav", "media/used-proxy.mov", "media/used.mov"])

            // Overwrite protection still covers every Media file and retained original.
            let protectedPaths = try NativeExportSources.references(project)
            for path in ["media/unused-missing.mov", ".reel/proxies/unused-missing.mp4", "media/original-nr-missing.mov", "media/original-deshake-missing.mov", "media/original-retime-missing.mov", "media/original-mask-missing.mov", "media/used.mov"] {
                XCTAssertTrue(protectedPaths.contains(path), "missing overwrite protection for \(path)")
            }

            // A missing file actually used on the timeline or in a composition still fails capture.
            let missingUsed = JSON(any: [
                "assets": ["media/missing-used.mov": ["assetKind": "video"]],
                "tracks": [["id": "V1", "kind": "video", "clips": [["id": "c1", "kind": "video", "src": "media/missing-used.mov", "start": 0, "dur": 1]]]],
            ]).text
            XCTAssertThrowsError(try NativeExportSources.capture(project: missingUsed, folder: folder))
        }
    }

    func testPublishExclusiveFallsBackOnENOTSUPForFilesAndDirectories() throws {
        let root = try Support.tempFolder("export-enotsup-fallback")
        defer { try? FileManager.default.removeItem(at: root.deletingLastPathComponent()) }
        let stage = root.appendingPathComponent("stage", isDirectory: true)
        try FileManager.default.createDirectory(at: stage, withIntermediateDirectories: true)
        let stageFD = Darwin.open(stage.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        let parentFD = Darwin.open(root.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW | O_CLOEXEC)
        XCTAssertGreaterThanOrEqual(stageFD, 0); XCTAssertGreaterThanOrEqual(parentFD, 0)
        defer { Darwin.close(stageFD); Darwin.close(parentFD) }

        let simulateENOTSUP: (Int32, UnsafePointer<CChar>, Int32, UnsafePointer<CChar>, UInt32) -> Int32 = { _, _, _, _, _ in
            errno = ENOTSUP
            return -1
        }

        // Regular file fallback (linkat + unlinkat)
        let stagedFile = stage.appendingPathComponent("output.part")
        try rendered.write(to: stagedFile)
        try NativeExportOutput.publishExclusive(stageFD: stageFD, source: "output.part", parentFD: parentFD, destination: "movie.mp4", isDirectory: false, renameExcl: simulateENOTSUP)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent("movie.mp4")), rendered)
        XCTAssertFalse(FileManager.default.fileExists(atPath: stagedFile.path))

        // Existing regular file must not be overwritten on ENOTSUP fallback.
        try original.write(to: stagedFile)
        XCTAssertThrowsError(try NativeExportOutput.publishExclusive(stageFD: stageFD, source: "output.part", parentFD: parentFD, destination: "movie.mp4", isDirectory: false, renameExcl: simulateENOTSUP))
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent("movie.mp4")), rendered)
        try FileManager.default.removeItem(at: stagedFile)

        // Directory output fallback (png-seq: fstatat + renameat)
        let stagedDir = stage.appendingPathComponent("output.part", isDirectory: true)
        try FileManager.default.createDirectory(at: stagedDir, withIntermediateDirectories: true)
        try rendered.write(to: stagedDir.appendingPathComponent("frame_00001.png"))
        try NativeExportOutput.publishExclusive(stageFD: stageFD, source: "output.part", parentFD: parentFD, destination: "frames", isDirectory: true, renameExcl: simulateENOTSUP)
        XCTAssertEqual(try Data(contentsOf: root.appendingPathComponent("frames/frame_00001.png")), rendered)

        // Existing directory must not be overwritten on ENOTSUP fallback.
        try FileManager.default.createDirectory(at: stagedDir, withIntermediateDirectories: true)
        XCTAssertThrowsError(try NativeExportOutput.publishExclusive(stageFD: stageFD, source: "output.part", parentFD: parentFD, destination: "frames", isDirectory: true, renameExcl: simulateENOTSUP))
    }
}
