import Foundation
import UniformTypeIdentifiers
import WebKit

/// Serves the static export the build copied into the bundle's `web` folder
/// at `maia://app/`. A path resolves to its file, then `<path>.html`, then
/// `<path>/index.html`; any other address gets `preview.html`, the page that
/// renders every screen on the client (apps/web `export-shape.test.ts`).
/// Nothing outside the folder is ever read.
final class ExportSchemeHandler: NSObject, WKURLSchemeHandler {
  static let scheme = "maia"
  static let host = "app"
  static let start = URL(string: "maia://app/")!
  private static let fallback = "preview.html"

  private let root: URL? = Bundle.main.resourceURL?
    .appendingPathComponent("web", isDirectory: true).standardizedFileURL

  func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
    guard let url = task.request.url, url.host == Self.host, let root,
      let file = resolve(url.path, in: root), let data = try? Data(contentsOf: file)
    else {
      task.didFailWithError(URLError(.fileDoesNotExist))
      return
    }
    let headers = [
      "Content-Type": mimeType(of: file),
      "Content-Length": String(data.count),
      "Cache-Control": "no-cache",
    ]
    let response = HTTPURLResponse(
      url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: headers)
    if let response { task.didReceive(response) }
    task.didReceive(data)
    task.didFinish()
  }

  func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}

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
