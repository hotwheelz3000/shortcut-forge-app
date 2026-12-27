import Foundation
@preconcurrency import WebKit

/// Serves the page's own files (Web/ in the app) at forge://app/. Python needs a
/// real address to load from; file:// pages aren't allowed to fetch.
final class PageFiles: NSObject, WKURLSchemeHandler {
    static let scheme = "forge"
    static let home = URL(string: "forge://app/index.html")
    static let folder = Bundle.module.bundleURL.appendingPathComponent("Web", isDirectory: true)

    private static let types = [
        "html": "text/html; charset=utf-8",
        "css": "text/css; charset=utf-8",
        "js": "text/javascript; charset=utf-8",
        "mjs": "text/javascript; charset=utf-8",
        "json": "application/json",
        "md": "text/plain; charset=utf-8",
        "wasm": "application/wasm",
        "png": "image/png",
        "woff2": "font/woff2",
        "zip": "application/zip",
    ]

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        guard let url = task.request.url else {
            task.didFailWithError(URLError(.badURL))
            return
        }
        let file = Self.folder.appendingPathComponent(url.path).standardizedFileURL
        guard file.path.hasPrefix(Self.folder.standardizedFileURL.path),
              let data = try? Data(contentsOf: file, options: .mappedIfSafe),
              let response = HTTPURLResponse(
                  url: url,
                  statusCode: 200,
                  httpVersion: "HTTP/1.1",
                  headerFields: [
                      "Content-Type": Self.types[file.pathExtension] ?? "application/octet-stream",
                      "Content-Length": String(data.count),
                  ]
              )
        else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        task.didReceive(response)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {}
}
