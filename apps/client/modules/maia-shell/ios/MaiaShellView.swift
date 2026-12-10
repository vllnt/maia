import ExpoModulesCore
import UIKit
import WebKit

/// The web view that hosts apps/web's static export (D-381). It marks the
/// window `__MAIA_SHELL__` before any page script runs, so the page speaks to
/// `ShellBridge` through the `maiaShell` message handler, and it keeps every
/// navigation of the main frame inside `maia://app/`.
final class MaiaShellView: ExpoView, WKNavigationDelegate {
  private static let mark = """
    (() => {
      let deliver = () => false;
      Object.defineProperty(window, '__MAIA_SHELL__', {
        value: Object.freeze({
          get _deliver() { return deliver; },
          set _deliver(next) { if (typeof next === 'function') deliver = next; },
          version: 1,
        }),
      });
    })();
    """

  /// A web content process that dies reloads the page, at most this many
  /// times in `reloadWindow` seconds, so a crash loop cannot spin.
  private static let reloadsPerMinute = 3
  private static let reloadWindow: TimeInterval = 60

  private let bridge = ShellBridge()
  private let webView: WKWebView
  /// When each reload in the window ran, on the monotonic uptime clock.
  private var reloads: [TimeInterval] = []
  private var reloadPending = false

  required init(appContext: AppContext? = nil) {
    let configuration = WKWebViewConfiguration()
    configuration.setURLSchemeHandler(ExportSchemeHandler(), forURLScheme: ExportSchemeHandler.scheme)
    let controller = configuration.userContentController
    controller.addUserScript(
      WKUserScript(source: Self.mark, injectionTime: .atDocumentStart, forMainFrameOnly: true))
    webView = WKWebView(frame: .zero, configuration: configuration)
    super.init(appContext: appContext)
    bridge.deliver = { [weak self, weak webView] target, event in
      guard let self, let webView, self.bridge.document == target.document else { return false }
      let delivered = try? await webView.callAsyncJavaScript(
        "return window.__MAIA_SHELL__?._deliver?.(id, event, documentId) === true;",
        arguments: [
          "documentId": target.documentId ?? NSNull(),
          "event": event,
          "id": target.id,
        ],
        in: nil,
        contentWorld: .page)
      return self.bridge.document == target.document && (delivered as? Bool) == true
    }
    controller.addScriptMessageHandler(bridge, contentWorld: .page, name: ShellBridge.handlerName)
    webView.navigationDelegate = self
    webView.allowsBackForwardNavigationGestures = true
    // The page runs to the screen's edges (`viewport-fit=cover`) and pads its
    // own safe areas with `env(safe-area-inset-*)`; an inset the scroll view
    // added too would pad the page twice.
    webView.scrollView.contentInsetAdjustmentBehavior = .never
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

  /// A provisional navigation cancels open streams; if it fails, the surviving page is notified.
  func webView(_ webView: WKWebView, didStartProvisionalNavigation navigation: WKNavigation!) {
    bridge.beginProvisionalNavigation(navigation)
  }

  /// A committed navigation replaces the document, advancing its generation and dropping prior streams.
  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    bridge.commitNavigation(navigation)
  }

  /// A failed provisional navigation leaves the current page alive, so settle its cancelled streams.
  func webView(
    _ webView: WKWebView,
    didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    bridge.failProvisionalNavigation(navigation)
  }

  /// WebKit reloads a dead page once on its own, and leaves it blank when it
  /// dies again soon after; the shell reloads it instead. Past the bound it
  /// reloads once more when the oldest reload leaves the window.
  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    bridge.advanceDocument()
    let now = ProcessInfo.processInfo.systemUptime
    reloads = reloads.filter { now - $0 < Self.reloadWindow }
    if reloads.count < Self.reloadsPerMinute {
      reloads.append(now)
      webView.load(URLRequest(url: webView.url ?? ExportSchemeHandler.start))
      return
    }
    guard !reloadPending, let oldest = reloads.first else { return }
    reloadPending = true
    let wait = max(oldest + Self.reloadWindow - now, 0) + 0.1
    Task { @MainActor [weak self, weak webView] in
      try? await Task.sleep(nanoseconds: UInt64(wait * 1_000_000_000))
      guard let self, let webView else { return }
      self.reloadPending = false
      self.webViewWebContentProcessDidTerminate(webView)
    }
  }
}
