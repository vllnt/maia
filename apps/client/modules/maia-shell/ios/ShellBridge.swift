import Foundation
import UserNotifications
import WebKit

/// A refusal the page's SDK reads by its reason (`@maiaos/sdk/shell`).
struct Refusal: Error {
  let reason: String
  let message: String
  /// True when the Node refused the pairing credential itself, not one operation.
  var pairingRefused = false
}

/// Refuses every HTTP redirect so a paired `Maia-Pairing` header or queued
/// WebSocket subscribe token never leaves the paired Node's origin.
private final class NoRedirectSessionDelegate: NSObject, URLSessionTaskDelegate {
  func urlSession(
    _ session: URLSession,
    task: URLSessionTask,
    willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest,
    completionHandler: @escaping (URLRequest?) -> Void
  ) {
    completionHandler(nil)
  }
}

/// The shell side of the page's bridge: the commands `@maiaos/sdk/shell`
/// names, answered over the `maiaShell` message handler. The shell reaches
/// one Node, the one it paired with, and holds its credential; the page only
/// ever sees the Node's answers. It decides nothing about operations: it
/// sends each envelope the SDK built and passes the Node's answer back.
@MainActor
final class ShellBridge: NSObject, WKScriptMessageHandlerWithReply {
  static let handlerName = "maiaShell"

  /// The names the SDK reads (`packages/sdk/src/shell/lifecycle/lifecycle.ts`).
  private static let capabilitiesVersion = "maia.shell/capabilities/v1"
  private static let operationPath = "/api/v1/operations"
  static let pairingScheme = "Maia-Pairing"
  static let maximumBadgeCount = 9999
  /// The shell keeps 4 requests in flight per Node, 16 in all, and refuses the next as `saturated`.
  private static let requestsAtOnce = 4
  private static let requestsInAll = 16
  private static let maximumRequestBytes = 512 * 1024
  private static let maximumResponseBytes = 4 * 1024 * 1024
  private static let secret = try! NSRegularExpression(pattern: "^[A-Za-z0-9_-]{43}$")
  /// The protocol's HTTPS origin grammar (`HTTPS_ORIGIN` in `packages/protocol`).
  private static let httpsOrigin = try! NSRegularExpression(
    pattern: "^https://((?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?)(?::([1-9][0-9]{0,4}))?$")
  private static let relayAckPattern = try! NSRegularExpression(
    pattern: "^[0-9a-f]{8}(?:,[0-9a-f]{8}){0,15}$")
  /// How the Node refuses a pairing credential it looked up: HTTP 401, this
  /// code, and one of these messages (`services/node/src/pairing/store.ts`).
  /// An operation can fail with the same code (a gateway that refused its
  /// key), and a role without a scope is `role_denied` on 403, so neither
  /// clears the pairing. `scripts/bridge.test.mjs` checks them against the Node.
  private static let pairingRefusalCode = "authentication_failed"
  private static let pairingRefusals: Set<String> = [
    "The pairing secret is not valid.",
    "The pairing credential was revoked.",
    "The pairing credential has expired. Pair this client again.",
  ]

  private let sessionDelegate = NoRedirectSessionDelegate()
  private lazy var session: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.httpCookieStorage = nil
    configuration.urlCache = nil
    configuration.waitsForConnectivity = false
    return URLSession(configuration: configuration, delegate: sessionDelegate, delegateQueue: nil)
  }()
  private var requests: [String: (node: String, task: Task<Result<Any, Refusal>, Never>)] = [:]
  private(set) var document: UInt64 = 0
  private var navigationEpoch: UInt64 = 0
  private var provisionalTargets: [ObjectIdentifier?: [StreamRelay.ChannelTarget]] = [:]
  /// Loopback origins whose relay tap explicitly advertised `x-maia-relay-tap: 1`.
  private var relayAckOrigins: Set<String> = []
  private var relayAckGeneration: UInt64 = 0
  var deliver: StreamRelay.DeliverFrame = { _, _ in false }
  private lazy var observations = StreamRelay(kind: .observation, session: session) {
    [weak self] target, event in
    await self?.deliver(target, event) ?? false
  }
  private lazy var attachments = StreamRelay(kind: .sessionAttach, session: session) {
    [weak self] target, event in
    await self?.deliver(target, event) ?? false
  }

  /// Cancels open streams when a provisional navigation begins and retains their
  /// targets so `failProvisionalNavigation` can settle a surviving page's channels.
  func beginProvisionalNavigation(_ navigation: WKNavigation?) {
    navigationEpoch &+= 1
    let cancelled = resetStreams(notify: false)
    guard !cancelled.isEmpty else { return }
    let key = navigation.map(ObjectIdentifier.init)
    provisionalTargets[key, default: []].append(contentsOf: cancelled)
  }

  /// Advances the document generation when a navigation commits, discarding provisional targets.
  func commitNavigation(_ navigation: WKNavigation?) {
    advanceDocument()
  }

  /// Settles channels cancelled by a failed provisional navigation on the surviving document.
  func failProvisionalNavigation(_ navigation: WKNavigation?) {
    let key = navigation.map(ObjectIdentifier.init)
    let targets: [StreamRelay.ChannelTarget]
    if let removed = provisionalTargets.removeValue(forKey: key) {
      targets = removed
    } else if key == nil {
      targets = provisionalTargets.values.flatMap { $0 }
      provisionalTargets.removeAll()
    } else {
      targets = []
    }
    settleTargets(targets.filter { $0.document == document })
  }

  /// Advances the document generation on committed navigation or crash and tears down its streams.
  func advanceDocument() {
    document &+= 1
    navigationEpoch &+= 1
    provisionalTargets.removeAll()
    relayAckGeneration &+= 1
    relayAckOrigins.removeAll()
    _ = resetStreams(notify: false)
  }

  /// Ends every open or opening stream; `notify` emits terminal close events to a live document.
  @discardableResult
  func resetStreams(notify: Bool) -> [StreamRelay.ChannelTarget] {
    let cancelled = observations.cancelAll(notify: false) + attachments.cancelAll(notify: false)
    if notify {
      relayAckGeneration &+= 1
      relayAckOrigins.removeAll()
      let pending = provisionalTargets.values.flatMap { $0 }
      provisionalTargets.removeAll()
      settleTargets((cancelled + pending).filter { $0.document == document })
    }
    return cancelled
  }

  /// Ends the open streams of the paired Nodes `matching` names, settling them on the page.
  private func endStreams(_ matching: (String) -> Bool) {
    observations.cancelAll(notify: true, matching: matching)
    attachments.cancelAll(notify: true, matching: matching)
  }

  private func settleTargets(_ targets: [StreamRelay.ChannelTarget]) {
    guard !targets.isEmpty else { return }
    let deliver = self.deliver
    Task<Void, Never> { @MainActor in
      for target in targets {
        _ = await deliver(target, ["kind": "closed", "reason": "closed"])
      }
    }
  }

  func userContentController(
    _ controller: WKUserContentController,
    didReceive message: WKScriptMessage,
    replyHandler: @escaping @MainActor (Any?, String?) -> Void
  ) {
    guard message.frameInfo.isMainFrame,
      message.frameInfo.securityOrigin.protocol == ExportSchemeHandler.scheme,
      let body = message.body as? [String: Any], let command = body["command"] as? String
    else {
      replyHandler(Self.reply(.failure(Refusal(reason: "request_denied", message: "The shell refused this page."))), nil)
      return
    }
    let parameters = body["parameters"] as? [String: Any] ?? [:]
    let relayAcks = (body["relayAcks"] as? String).flatMap { Self.isRelayAcks($0) ? $0 : nil }
    let originDocument = document
    let originEpoch = navigationEpoch
    let originAckGeneration = relayAckGeneration
    Task { @MainActor in
      replyHandler(
        Self.reply(
          await self.answer(
            command,
            parameters,
            originDocument: originDocument,
            originEpoch: originEpoch,
            originAckGeneration: originAckGeneration,
            relayAcks: relayAcks)),
        nil)
    }
  }

  private static func reply(_ outcome: Result<Any, Refusal>) -> [String: Any] {
    switch outcome {
    case .success(let value): return ["ok": true, "value": value]
    case .failure(let refusal):
      return ["ok": false, "error": ["reason": refusal.reason, "message": refusal.message]]
    }
  }

  private func answer(
    _ command: String,
    _ parameters: [String: Any],
    originDocument: UInt64,
    originEpoch: UInt64,
    originAckGeneration: UInt64,
    relayAcks: String?
  ) async -> Result<Any, Refusal> {
    guard originDocument == document else {
      return .failure(Refusal(
        reason: "cancelled_before_dispatch",
        message: "The page navigated before the shell ran \(command)."))
    }
    switch command {
    case "node_lifecycle_status", "node_lifecycle_start": return .success(lifecycle())
    case "shell_capabilities":
      return .success([
        "nodeService": false, "nodeServiceInstalled": false, "pairing": true,
        "schemaVersion": Self.capabilitiesVersion,
      ])
    case "shell_ready": return .success(NSNull())
    case "shell_pair": return await pair(parameters, ackGeneration: originAckGeneration)
    case "shell_nodes_list":
      let active = PairingStore.activeId()
      return .success(PairingStore.list().map { ["active": $0.id == active, "id": $0.id, "label": $0.label] })
    // A pick ends every other Node's streams; the page opens the picked Node's own.
    case "shell_node_select":
      guard let id = parameters["nodeId"] as? String, PairingStore.select(id) else {
        return .failure(Refusal(reason: "request_denied", message: "The shell holds no pairing with that Node."))
      }
      endStreams { $0 != id }
      return .success(NSNull())
    // Sign-out of one Node, the active one without `nodeId`: its streams end and
    // its credential leaves the Keychain; with none left, the next lifecycle
    // read is `not_paired` and the page draws the pairing form.
    case "shell_unpair":
      let named = parameters["nodeId"]
      guard named == nil || named is String else {
        return .failure(Refusal(reason: "request_denied", message: "The unpairing was not valid."))
      }
      guard let id = named as? String ?? PairingStore.activeId() else { return .success(NSNull()) }
      endStreams { $0 == id }
      return PairingStore.forget(id: id)
        ? .success(NSNull())
        : .failure(Refusal(reason: "outcome_unknown", message: "The shell could not forget its pairing."))
    case "node_request":
      return await request(parameters, ackGeneration: originAckGeneration, relayAcks: relayAcks)
    case "node_cancel": return .success(cancel(parameters))
    case "observation_subscribe":
      guard originEpoch == navigationEpoch else {
        return .failure(Refusal(
          reason: "cancelled_before_dispatch",
          message: "The page began navigating before the stream opened."))
      }
      return await observations.subscribe(parameters, document: originDocument) {
        self.document == originDocument && self.navigationEpoch == originEpoch
      }
    case "observation_cancel":
      return observations.cancel(parameters, document: originDocument)
    case "session_attach":
      guard originEpoch == navigationEpoch else {
        return .failure(Refusal(
          reason: "cancelled_before_dispatch",
          message: "The page began navigating before the stream opened."))
      }
      return await attachments.subscribe(parameters, document: originDocument) {
        self.document == originDocument && self.navigationEpoch == originEpoch
      }
    case "session_detach":
      return attachments.cancel(parameters, document: originDocument)
    case "shell_badge_set": return await setBadge(parameters)
    default:
      return .failure(Refusal(reason: "request_denied", message: "This shell does not offer \(command)."))
    }
  }

  /// `ready` once the shell holds a credential; the Node it names is the paired one.
  private func lifecycle() -> [String: Any] {
    guard let pairing = PairingStore.load() else {
      return ["state": "unavailable", "reason": "not_paired"]
    }
    return [
      "state": "ready", "instanceId": pairing.pairingId, "owner": "external", "pid": 0,
      "profile": "paired",
    ]
  }

  /// Redeems a one-time code: sends the SDK's envelope with the code, keeps
  /// the credential the Node returns, and answers without it.
  private func pair(_ parameters: [String: Any], ackGeneration: UInt64) async -> Result<Any, Refusal> {
    guard let code = parameters["code"] as? String, Self.isSecret(code),
      let originText = parameters["origin"] as? String, let origin = Self.nodeOrigin(originText),
      let envelope = parameters["envelope"]
    else {
      return .failure(Refusal(reason: "request_denied", message: "The pairing request was not valid."))
    }
    let answer = await send(
      envelope,
      to: origin,
      credential: code,
      deadline: parameters["deadlineMs"],
      ackGeneration: ackGeneration)
    guard case .success(let response) = answer else { return answer }
    guard var root = response as? [String: Any], var payload = root["payload"] as? [String: Any],
      payload["ok"] as? Bool == true, var result = payload["result"] as? [String: Any],
      let credential = result["credential"] as? String
    else { return .success(response) }
    result.removeValue(forKey: "credential")
    let kept = origin.absoluteString
    guard Self.isSecret(credential), let pairingId = result["pairingId"] as? String,
      PairingStore.save(Pairing(origin: kept, credential: credential, pairingId: pairingId))
    else {
      return .failure(Refusal(
        reason: "outcome_unknown",
        message: "The Node paired this device but the shell could not keep the credential; pair again with a new code."))
    }
    // The new pairing is the active Node: every other Node's streams end.
    let paired = PairingStore.id(of: kept)
    endStreams { $0 != paired }
    payload["result"] = result
    root["payload"] = payload
    return .success(root)
  }

  /// One request to the paired Node, which the page may cancel by its ID.
  private func request(
    _ parameters: [String: Any],
    ackGeneration: UInt64,
    relayAcks: String? = nil
  ) async -> Result<Any, Refusal> {
    guard Self.isPairedTarget(parameters["target"]) else {
      return .failure(Refusal(reason: "request_denied", message: "This shell reaches its paired Nodes alone."))
    }
    guard let requestId = parameters["requestId"] as? String, let envelope = parameters["envelope"] else {
      return .failure(Refusal(reason: "request_denied", message: "The request was not valid."))
    }
    guard let pairing = PairingStore.load(target: parameters["target"]), let origin = Self.nodeOrigin(pairing.origin)
    else {
      return .failure(Refusal(reason: "credential_invalid", message: "This shell holds no pairing."))
    }
    let node = PairingStore.id(of: pairing.origin)
    guard requests.count < Self.requestsInAll, requests.values.filter({ $0.node == node }).count < Self.requestsAtOnce,
      requests[requestId] == nil
    else {
      return .failure(Refusal(reason: "saturated", message: "The shell has too many requests in flight."))
    }
    let deadline = parameters["deadlineMs"]
    let task = Task {
      await self.send(
        envelope,
        to: origin,
        credential: pairing.credential,
        deadline: deadline,
        ackGeneration: ackGeneration,
        relayAcks: relayAcks)
    }
    requests[requestId] = (node: node, task: task)
    let outcome = await task.value
    requests.removeValue(forKey: requestId)
    // A Node that refused the credential itself (revoked, expired or unknown)
    // will refuse every request: when that pairing is still the one kept for
    // that Node, the shell forgets it and settles that Node's streams, never a
    // newer pairing's or another Node's.
    if case .failure(let refusal) = outcome, refusal.pairingRefused, PairingStore.forget(pairing) {
      endStreams { $0 == node }
    }
    return outcome
  }

  private func setBadge(_ parameters: [String: Any]) async -> Result<Any, Refusal> {
    guard let count = StreamRelay.wholeNumber(parameters["count"]), count >= 0 else {
      return .failure(Refusal(reason: "request_denied", message: "The badge count is not valid."))
    }
    let clamped = min(max(count, 0), Self.maximumBadgeCount)
    guard #available(iOS 16.0, *) else {
      return .failure(
        Refusal(reason: "platform_unsupported", message: "The shell could not show the app badge."))
    }
    do {
      try await UNUserNotificationCenter.current().setBadgeCount(clamped)
      return .success(NSNull())
    } catch {
      return .failure(
        Refusal(reason: "platform_unsupported", message: "The shell could not show the app badge."))
    }
  }

  private func cancel(_ parameters: [String: Any]) -> Bool {
    guard let requestId = parameters["requestId"] as? String, let task = requests[requestId]?.task else { return false }
    task.cancel()
    return true
  }

  /// POSTs one envelope to the Node's operation path with a `Maia-Pairing`
  /// credential. A 401 is `credential_invalid`, marked `pairingRefused` when
  /// the Node refused the pairing itself; a Node that cannot be reached is
  /// `node_unreachable`, since nothing arrived; any other failure leaves the
  /// outcome unknown.
  private func send(
    _ envelope: Any,
    to origin: URL,
    credential: String,
    deadline: Any?,
    ackGeneration: UInt64,
    relayAcks: String? = nil
  ) async -> Result<Any, Refusal> {
    guard JSONSerialization.isValidJSONObject(envelope),
      let body = try? JSONSerialization.data(withJSONObject: envelope),
      body.count <= Self.maximumRequestBytes
    else {
      return .failure(Refusal(reason: "request_denied", message: "The request could not be sent."))
    }
    let milliseconds = min(max((deadline as? NSNumber)?.intValue ?? 5000, 100), 30000)
    var request = URLRequest(
      url: origin.appendingPathComponent(Self.operationPath),
      timeoutInterval: Double(milliseconds) / 1000)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "content-type")
    request.setValue("application/json", forHTTPHeaderField: "accept")
    request.setValue("\(Self.pairingScheme) \(credential)", forHTTPHeaderField: "authorization")
    if let relayAcks, ackGeneration == relayAckGeneration, origin.scheme == "http", origin.host == "127.0.0.1",
      relayAckOrigins.contains(origin.absoluteString)
    {
      request.setValue(relayAcks, forHTTPHeaderField: "x-maia-relay-ack")
    }
    request.httpBody = body
    do {
      let (bytes, response) = try await session.bytes(for: request)
      guard let http = response as? HTTPURLResponse else {
        return .failure(Refusal(reason: "outcome_unknown", message: "The Node's answer was not HTTP."))
      }
      if ackGeneration == relayAckGeneration,
        origin.scheme == "http", origin.host == "127.0.0.1",
        http.value(forHTTPHeaderField: "x-maia-relay-tap") == "1"
      {
        relayAckOrigins.insert(origin.absoluteString)
      }
      let unreadable = Refusal(reason: "outcome_unknown", message: "The Node's answer was unreadable.")
      // The limit holds before and while reading: a declared length over it
      // reads nothing, and a longer body stops at the first byte past it.
      guard http.expectedContentLength <= Int64(Self.maximumResponseBytes) else {
        bytes.task.cancel()
        return .failure(unreadable)
      }
      var data = Data()
      for try await byte in bytes {
        guard data.count < Self.maximumResponseBytes else {
          bytes.task.cancel()
          return .failure(unreadable)
        }
        data.append(byte)
      }
      let value = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed])
      if http.statusCode == 401 {
        return .failure(Refusal(
          reason: "credential_invalid", message: "The Node refused this device's credential.",
          pairingRefused: Self.refusesPairing(value)))
      }
      guard let value else { return .failure(unreadable) }
      return .success(value)
    } catch let error as URLError {
      switch error.code {
      // A refused TLS handshake ends before the request is sent, as a refused connection does.
      case .cannotConnectToHost, .cannotFindHost, .dnsLookupFailed, .notConnectedToInternet,
        .appTransportSecurityRequiresSecureConnection, .secureConnectionFailed,
        .serverCertificateUntrusted, .serverCertificateHasBadDate, .serverCertificateNotYetValid,
        .serverCertificateHasUnknownRoot, .clientCertificateRequired, .clientCertificateRejected:
        return .failure(Refusal(reason: "node_unreachable", message: "The paired Node is unreachable."))
      default:
        return .failure(Refusal(reason: "outcome_unknown", message: "The Node did not answer in time."))
      }
    } catch {
      return .failure(Refusal(reason: "outcome_unknown", message: "The request to the Node failed."))
    }
  }

  /// Whether a 401 answer is the Node refusing the pairing credential itself.
  private static func refusesPairing(_ answer: Any?) -> Bool {
    guard let root = answer as? [String: Any], let payload = root["payload"] as? [String: Any],
      payload["ok"] as? Bool == false, let error = payload["error"] as? [String: Any],
      error["code"] as? String == pairingRefusalCode, let message = error["message"] as? String
    else { return false }
    return pairingRefusals.contains(message)
  }

  private static func isSecret(_ text: String) -> Bool {
    secret.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
  }

  private static func isRelayAcks(_ text: String) -> Bool {
    relayAckPattern.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
  }

  /// Whether a page's `target` names the active Node (none or `local`) or a paired one.
  static func isPairedTarget(_ target: Any?) -> Bool {
    guard let named = target else { return true }
    guard let text = named as? String else { return false }
    return text == "local" || text.hasPrefix("paired:")
  }

  /// An HTTP origin on loopback or a private IPv4 address with an explicit
  /// port, or a canonical HTTPS origin on a DNS name, the origins the Node
  /// API admits (`nodeApiEndpointSchema`).
  static func nodeOrigin(_ text: String) -> URL? {
    let whole = NSRange(text.startIndex..., in: text)
    // ICU's `$` also matches before a final line break, so the match must
    // span the whole text and the text must not end in one.
    if let match = httpsOrigin.firstMatch(in: text, range: whole), match.range == whole,
      !text.hasSuffix("\n"), let host = Range(match.range(at: 1), in: text), text[host].count <= 253
    {
      if match.range(at: 2).location != NSNotFound {
        guard let digits = Range(match.range(at: 2), in: text), let port = Int(text[digits]),
          port <= 65535, port != 443
        else { return nil }
      }
      return URL(string: text)
    }
    guard let parts = URLComponents(string: text), parts.scheme == "http",
      let host = parts.host, let port = parts.port, (1024...65535).contains(port),
      parts.path.isEmpty, parts.query == nil, parts.fragment == nil,
      parts.user == nil, parts.password == nil
    else { return nil }
    // Dotted decimal as the protocol reads it: four parts of ASCII digits,
    // no sign and no leading zero.
    let labels = host.split(separator: ".", omittingEmptySubsequences: false)
    let octets = labels.compactMap { label -> UInt8? in
      guard !label.isEmpty, label.allSatisfy({ $0.isASCII && $0.isNumber }),
        label.count == 1 || label.first != "0"
      else { return nil }
      return UInt8(label)
    }
    guard labels.count == 4, octets.count == 4 else { return nil }
    let (a, b) = (octets[0], octets[1])
    let reachable =
      a == 127 || a == 10 || (a == 172 && (16...31).contains(b)) || (a == 192 && b == 168)
      || (a == 100 && (64...127).contains(b))
    return reachable ? URL(string: "http://\(host):\(port)") : nil
  }
}
