import CryptoKit
import Foundation
import UniformTypeIdentifiers
import WebKit

/// Serves the static export the build copied into the bundle's `web` folder
/// at `maia://app/`. A path resolves to its file, then `<path>.html`, then
/// `<path>/index.html`; any other address gets `preview.html`, the page that
/// renders every screen on the client (apps/web `export-shape.test.ts`).
/// Nothing outside the folder is ever read.
///
/// Every page goes out with a Content-Security-Policy header, since the
/// export carries none and a script injected into a page would hold the
/// pairing's authority over the bridge.
final class ExportSchemeHandler: NSObject, WKURLSchemeHandler {
  static let scheme = "maia"
  static let host = "app"
  static let start = URL(string: "maia://app/")!
  private static let fallback = "preview.html"

  /// Desktop's policy (`apps/desktop/src-tauri/tauri.conf.json`) without its
  /// Tauri channels. As Tauri does, `scriptHashes` allows each inline script
  /// of the page by its digest, so no other inline script runs. `frame-src`
  /// admits the HTML preview's frame, a sandboxed document on this origin.
  private static func pagePolicy(scriptHashes: [String]) -> String {
    [
      "default-src 'self'",
      "connect-src 'self' data:",
      "font-src 'self' data:",
      "img-src 'self' blob: data:",
      "style-src 'self' 'unsafe-inline'",
      (["script-src 'self'"] + scriptHashes).joined(separator: " "),
      "object-src 'none'",
      "base-uri 'none'",
      "frame-src 'self'",
      "frame-ancestors 'none'",
      "form-action 'none'",
    ].joined(separator: "; ")
  }

  /// The HTML preview's frame document gets the policy apps/web sends with
  /// it (`FRAME_POLICY` in `src/html-preview/protocol/policy.ts`).
  private static let framePath = "html-preview/frame.html"
  static let framePolicy =
    "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; media-src data: blob:; font-src data:; connect-src 'none'; frame-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts"

  private static let inlineScript = try! NSRegularExpression(
    pattern: "<script(?![^>]*\\ssrc=)[^>]*>(.*?)</script>",
    options: [.dotMatchesLineSeparators, .caseInsensitive])

  private let root: URL? = Bundle.main.resourceURL?
    .appendingPathComponent("web", isDirectory: true).standardizedFileURL

  func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
    guard let url = task.request.url, url.host == Self.host, let root,
      let file = resolve(url.path, in: root), let data = try? Data(contentsOf: file)
    else {
      task.didFailWithError(URLError(.fileDoesNotExist))
      return
    }
    var headers = [
      "Content-Type": mimeType(of: file),
      "Content-Length": String(data.count),
      "Cache-Control": "no-cache",
    ]
    if file.pathExtension == "html" {
      headers["Content-Security-Policy"] = policy(of: file, data, in: root)
    }
    let response = HTTPURLResponse(
      url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)
    if let response { task.didReceive(response) }
    task.didReceive(data)
    task.didFinish()
  }

  func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}

  private func policy(of file: URL, _ data: Data, in root: URL) -> String {
    if file.path == root.appendingPathComponent(Self.framePath).standardizedFileURL.path {
      return Self.framePolicy
    }
    let html = String(decoding: data, as: UTF8.self)
    let matches = Self.inlineScript.matches(in: html, range: NSRange(html.startIndex..., in: html))
    let hashes = matches.compactMap { match -> String? in
      guard let range = Range(match.range(at: 1), in: html) else { return nil }
      let digest = SHA256.hash(data: Data(html[range].utf8))
      return "'sha256-\(Data(digest).base64EncodedString())'"
    }
    return Self.pagePolicy(scriptHashes: Array(Set(hashes)).sorted())
  }

  private func resolve(_ path: String, in root: URL) -> URL? {
    let relative = String(path.drop(while: { $0 == "/" }))
    if relative.split(separator: "/").contains(where: { $0 == ".." || $0 == "." }) { return nil }
    let candidates =
      relative.isEmpty || relative.hasSuffix("/")
      ? ["\(relative)index.html"]
      : [relative, "\(relative).html", "\(relative)/index.html"]
    for candidate in candidates + [Self.fallback] {
      let file = root.appendingPathComponent(candidate).standardizedFileURL
      var directory: ObjCBool = false
      if file.path.hasPrefix(root.path + "/"),
        FileManager.default.fileExists(atPath: file.path, isDirectory: &directory),
        !directory.boolValue
      {
        return file
      }
    }
    return nil
  }

  private func mimeType(of file: URL) -> String {
    let type = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType
    return type ?? "application/octet-stream"
  }
}
