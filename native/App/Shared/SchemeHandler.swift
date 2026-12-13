import Foundation
import ReelKit
@preconcurrency import WebKit

/// Serves `reel://app/...` to the web view: the bundled editor, and the project's media,
/// thumbnails and audio ranges through ReelKit. Files are streamed in chunks with Range
/// support (206 answers), so `<video>` seeks and Mediabunny's ranged reads work.
/// There is no network listener; only this web view can reach these URLs.
@MainActor
final class SchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "reel"
    static let host = "app"

    let editor: EditorBundle
    weak var session: EditorSession?
    /// Tasks WebKit has not stopped. Touched on the main thread only.
    private var live = Set<ObjectIdentifier>()
    private let io = DispatchQueue(label: "reel.scheme.io", qos: .userInitiated, attributes: .concurrent)

    init(editor: EditorBundle) {
        self.editor = editor
    }

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let id = ObjectIdentifier(task)
        live.insert(id)
        guard let url = task.request.url else {
            live.remove(id)
            task.didFailWithError(URLError(.badURL))
            return
        }
        guard url.host == Self.host else {
            return fail(task, 404, "not found")
        }
        let path = url.path.isEmpty ? "/" : url.path
        var query: [String: String] = [:]
        for item in URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? [] { query[item.name] = item.value ?? "" }
        let range = task.request.value(forHTTPHeaderField: "Range")

        if path == "/media" || path.hasPrefix("/cache/") || path == "/api/audio" {
            guard let backend = session?.backend else { return fail(task, 404, "no project is open") }
            Task {
                do {
                    let resource = try await backend.resource(path: path, query: query)
                    await MainActor.run {
                        if let resource { self.serve(resource, task: task, range: range) } else { self.fail(task, 404, "not found") }
                    }
                } catch {
                    await MainActor.run { self.fail(task, 403, error.localizedDescription) }
                }
            }
            return
        }
        guard let resource = editor.resource(path: path) else { return fail(task, 404, "not found: \(path)") }
        serve(resource, task: task, range: range)
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {
        live.remove(ObjectIdentifier(task))
    }

    // MARK: answering

    private nonisolated func headers(type: String, length: UInt64) -> [String: String] {
        let code = type.hasPrefix("text/") || type.hasPrefix("application/json")
        return [
            "Content-Type": type,
            "Content-Length": String(length),
            "Accept-Ranges": "bytes",
            "Cache-Control": code ? "no-cache" : "max-age=3600",
        ]
    }

    private nonisolated func makeResponse(url: URL, status: Int, fields: [String: String]) -> URLResponse {
        HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: fields)
            ?? URLResponse(url: url, mimeType: fields["Content-Type"], expectedContentLength: Int(fields["Content-Length"] ?? "") ?? -1, textEncodingName: nil)
    }

    private func serve(_ resource: Resource, task: WKURLSchemeTask, range: String?) {
        guard live.contains(ObjectIdentifier(task)), let url = task.request.url else { return }
        switch resource {
        case .data(let data, let type):
            task.didReceive(makeResponse(url: url, status: 200, fields: headers(type: type, length: UInt64(data.count))))
            task.didReceive(data)
            finish(task)
        case .file(let file, let type):
            stream(file, type: type, url: url, range: range, task: task)
        }
    }

    /// Opens and seeks the file before sending headers, then streams the byte range in chunks
    /// off the main thread. After headers have been sent, read errors report via didFailWithError
    /// instead of sending a second HTTPURLResponse.
    private struct TaskBox: @unchecked Sendable {
        let task: WKURLSchemeTask
    }

    private nonisolated func stream(_ file: URL, type: String, url: URL, range: String?, task: WKURLSchemeTask) {
        let id = ObjectIdentifier(task)
        let box = TaskBox(task: task)
        io.async { [weak self] in
            guard let self else { return }
            let handle: FileHandle
            do {
                handle = try FileHandle(forReadingFrom: file)
            } catch {
                DispatchQueue.main.async { MainActor.assumeIsolated { self.fail(box.task, 404, "cannot read \(file.lastPathComponent)") } }
                return
            }
            defer { try? handle.close() }

            let size: UInt64
            do {
                size = try handle.seekToEnd()
            } catch {
                DispatchQueue.main.async { MainActor.assumeIsolated { self.fail(box.task, 500, "cannot read \(file.lastPathComponent)") } }
                return
            }

            var status = 200
            var start: UInt64 = 0
            var length = size
            var fields = headers(type: type, length: size)
            if range != nil {
                guard let r = ByteRange(header: range, size: size) else {
                    var bad = headers(type: "text/plain", length: 0)
                    bad["Content-Range"] = "bytes */\(size)"
                    let response = makeResponse(url: url, status: 416, fields: bad)
                    DispatchQueue.main.async {
                        MainActor.assumeIsolated {
                            guard self.live.contains(id) else { return }
                            box.task.didReceive(response)
                            self.finish(box.task)
                        }
                    }
                    return
                }
                status = 206
                start = r.start
                length = r.length
                fields = headers(type: type, length: length)
                fields["Content-Range"] = "bytes \(r.start)-\(r.end)/\(size)"
            }

            do {
                try handle.seek(toOffset: start)
            } catch {
                DispatchQueue.main.async { MainActor.assumeIsolated { self.fail(box.task, 500, "cannot seek \(file.lastPathComponent)") } }
                return
            }

            let response = makeResponse(url: url, status: status, fields: fields)
            var stopped = false
            DispatchQueue.main.sync {
                MainActor.assumeIsolated {
                    if self.live.contains(id) { box.task.didReceive(response) } else { stopped = true }
                }
            }
            if stopped { return }

            var remaining = length
            let chunk: UInt64 = 1 << 20
            while remaining > 0 {
                let data: Data
                do {
                    data = try handle.read(upToCount: Int(min(chunk, remaining))) ?? Data()
                } catch {
                    DispatchQueue.main.async { MainActor.assumeIsolated { self.failAfterResponse(box.task, error: error) } }
                    return
                }
                if data.isEmpty {
                    DispatchQueue.main.async { MainActor.assumeIsolated { self.failAfterResponse(box.task, error: CocoaError(.fileReadUnknown)) } }
                    return
                }
                remaining -= UInt64(data.count)
                var cancelled = false
                DispatchQueue.main.sync {
                    MainActor.assumeIsolated {
                        if self.live.contains(id) { box.task.didReceive(data) } else { cancelled = true }
                    }
                }
                if cancelled { return }
            }
            DispatchQueue.main.async { MainActor.assumeIsolated { self.finish(box.task) } }
        }
    }

    private func finish(_ task: WKURLSchemeTask) {
        guard live.remove(ObjectIdentifier(task)) != nil else { return }
        task.didFinish()
    }

    private func fail(_ task: WKURLSchemeTask, _ status: Int, _ message: String) {
        guard live.contains(ObjectIdentifier(task)), let url = task.request.url else { return }
        let body = Data(message.utf8)
        task.didReceive(makeResponse(url: url, status: status, fields: headers(type: "text/plain; charset=utf-8", length: UInt64(body.count))))
        task.didReceive(body)
        finish(task)
    }

    private func failAfterResponse(_ task: WKURLSchemeTask, error: Error) {
        guard live.remove(ObjectIdentifier(task)) != nil else { return }
        task.didFailWithError(error)
    }
}
