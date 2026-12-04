import ExpoModulesCore
import UIKit
import WebKit

/// The web view that hosts apps/web's static export (D-381). It marks the
/// window `__MAIA_SHELL__` before any page script runs, so the page speaks to
/// `ShellBridge` through the `maiaShell` message handler, and it keeps every
/// navigation of the main frame inside `maia://app/`.
final class MaiaShellView: ExpoView, WKNavigationDelegate {
  private static let mark =
    "Object.defineProperty(window, '__MAIA_SHELL__', { value: Object.freeze({ version: 1 }) });"

  private let bridge = ShellBridge()
  private let webView: WKWebView

  required init(appContext: AppContext? = nil) {
    let configuration = WKWebViewConfiguration()
    configuration.setURLSchemeHandler(ExportSchemeHandler(), forURLScheme: ExportSchemeHandler.scheme)
    let controller = configuration.userContentController
    controller.addUserScript(
      WKUserScript(source: Self.mark, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    webView = WKWebView(frame: .zero, configuration: configuration)
    super.init(appContext: appContext)
    controller.addScriptMessageHandler(bridge, contentWorld: .page, name: ShellBridge.handlerName)
    webView.navigationDelegate = self
    webView.allowsBackForwardNavigationGestures = true
    #if DEBUG
      webView.isInspectable = true
    #endif
    addSubview(webView)
    webView.load(URLRequest(url: ExportSchemeHandler.start))
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    webView.frame = bounds
  }

  /// The main frame stays on the export; an http(s) link opens outside the app.
  func webView(
    _ webView: WKWebView,
    decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void
  ) {
    guard action.targetFrame?.isMainFrame ?? true, let url = action.request.url,
      url.scheme != ExportSchemeHandler.scheme
    else {
      decisionHandler(.allow)
      return
    }
    if url.scheme == "https" || url.scheme == "http" { UIApplication.shared.open(url) }
    decisionHandler(.cancel)
  }
}
