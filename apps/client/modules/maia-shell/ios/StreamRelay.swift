import Foundation

/// Native WebSocket relay for one kind of Node API stream (`observe.events` or
/// `session.attach`) over `/api/v1/observations`. The page supplies an
/// unauthenticated subscribe message; this relay validates its shape, adds the
/// paired credential on both the HTTP upgrade (`Authorization: Maia-Pairing`)
/// and the subscribe message, and delivers bounded text frames on the main
/// actor to `window.__MAIA_SHELL__._deliver(id, event, documentId)`.
@MainActor
final class StreamRelay {
  struct ChannelTarget {
    let id: Int
    let document: UInt64
    let documentId: String?
  }

  enum Kind {
    case observation
    case sessionAttach

    var idKey: String {
      switch self {
      case .observation: return "subscriptionId"
      case .sessionAttach: return "attachId"
      }
    }

    var idPrefix: String {
      switch self {
      case .observation: return "observation_"
      case .sessionAttach: return "attach_"
      }
    }

    var operationId: String {
      switch self {
      case .observation: return "observe.events"
      case .sessionAttach: return "session.attach"
      }
    }
  }

  typealias DeliverFrame = @MainActor (ChannelTarget, [String: Any]) async -> Bool

  static let observationPath = "/api/v1/observations"
  static let observationProtocol = "maia.node.observations.v1"
  static let maximumActiveStreams = 4
  static let maximumFrameBytes = 262_144
  private static let maximumSubscribeBytes = 4096
  private static let maximumStreamIdBytes = 96
  private static let maximumIdentifierBytes = 128
  private static let maximumSafeInteger: Double = 9_007_199_254_740_991
  private static let handshakeSeconds: TimeInterval = 10
  private static let bearerScheme = "maia.node.bearer/v1"
  private static let subscribeKeys: Set<String> = [
    "kind", "messageId", "operationId", "parameters", "protocolVersion", "schemaVersion",
  ]
  private static let observationParameterKeys: Set<String> = [
    "afterCursor", "maxBatchRecords", "scopes",
  ]
  private static let attachParameterKeys: Set<String> = ["after", "sessionId"]

  private struct Slot {
    let opening: UInt64
    /// The paired Node's ID (`PairingStore.id(of:)`).
    let node: String
    let target: ChannelTarget
    let socket: URLSessionWebSocketTask
    var reader: Task<Void, Never>?

    func stop() {
      reader?.cancel()
      socket.cancel(with: .normalClosure, reason: nil)
    }
  }

  private let kind: Kind
  private let session: URLSession
  private let deliver: DeliverFrame
  private var nextOpening: UInt64 = 0
  private var slots: [String: Slot] = [:]

  init(kind: Kind, session: URLSession, deliver: @escaping DeliverFrame) {
    self.kind = kind
    self.session = session
    self.deliver = deliver
  }

  func subscribe(
    _ parameters: [String: Any],
    document: UInt64,
    isCurrent: @MainActor () -> Bool = { true }
  ) async -> Result<Any, Refusal> {
    guard isCurrent() else {
      return .failure(Refusal(
        reason: "cancelled_before_dispatch",
        message: "The page navigated before the stream opened."))
    }
    guard ShellBridge.isPairedTarget(parameters["target"]) else {
      return .failure(Refusal(reason: "request_denied", message: "This shell reaches its paired Nodes alone."))
    }
    guard let id = parameters[kind.idKey] as? String, validStreamId(id),
      let target = Self.channelTarget(of: parameters["frames"], document: document),
      let rawSubscribe = parameters["subscribe"] as? [String: Any]
    else {
      return .failure(Refusal(reason: "request_denied", message: "The stream request was not valid."))
    }
    guard let pairing = PairingStore.load(target: parameters["target"]),
      let origin = ShellBridge.nodeOrigin(pairing.origin),
      let socketURL = Self.socketURL(of: origin)
    else {
      return .failure(Refusal(reason: "credential_invalid", message: "This shell holds no pairing."))
    }
    guard let message = authenticate(rawSubscribe, id: id, token: pairing.credential) else {
      return .failure(Refusal(reason: "request_denied", message: "The stream subscription was not valid."))
    }
    if slots[id] != nil {
      return .failure(Refusal(reason: "request_denied", message: "The stream identifier is already in use."))
    }
    guard slots.count < Self.maximumActiveStreams else {
      return .failure(Refusal(reason: "saturated", message: "The shell reached its stream bound."))
    }

    var request = URLRequest(url: socketURL, timeoutInterval: Self.handshakeSeconds)
    request.setValue(Self.observationProtocol, forHTTPHeaderField: "sec-websocket-protocol")
    request.setValue("\(ShellBridge.pairingScheme) \(pairing.credential)", forHTTPHeaderField: "authorization")
    let socket = session.webSocketTask(with: request)
    socket.maximumMessageSize = Self.maximumFrameBytes

    nextOpening &+= 1
    let opening = nextOpening
    slots[id] = Slot(
      opening: opening, node: PairingStore.id(of: pairing.origin), target: target, socket: socket, reader: nil)
    socket.resume()

    let watchdog = Task<Void, Never> { @MainActor in
      try? await Task.sleep(nanoseconds: UInt64(Self.handshakeSeconds * 1_000_000_000))
      guard !Task.isCancelled else { return }
      socket.cancel(with: .normalClosure, reason: nil)
    }
    let sendError: Error?
    do {
      try await socket.send(.string(message))
      sendError = nil
    } catch {
      sendError = error
    }
    watchdog.cancel()

    guard slots[id]?.opening == opening, isCurrent() else {
      if slots[id]?.opening == opening { slots.removeValue(forKey: id) }
      socket.cancel(with: .normalClosure, reason: nil)
      return .failure(Refusal(
        reason: "cancelled_before_dispatch",
        message: "The stream was cancelled before its subscription was sent."))
    }
    if sendError != nil {
      slots.removeValue(forKey: id)
      socket.cancel(with: .normalClosure, reason: nil)
      return .failure(Refusal(
        reason: "node_unreachable",
        message: "The paired Node stream connection could not be opened."))
    }

    let reader = Task<Void, Never> { @MainActor [weak self] in
      guard let self else { return }
      await self.relayFrames(id: id, opening: opening, target: target, socket: socket)
    }
    slots[id]?.reader = reader
    return .success(NSNull())
  }

  func cancel(_ parameters: [String: Any], document: UInt64) -> Result<Any, Refusal> {
    guard let id = parameters[kind.idKey] as? String, validStreamId(id) else {
      return .failure(Refusal(reason: "request_denied", message: "The stream identifier is not valid."))
    }
    if let slot = slots[id], slot.target.document == document {
      slots.removeValue(forKey: id)
      slot.stop()
    }
    return .success(NSNull())
  }

  /// Ends every open or opening stream, of the Nodes `matching` names alone
  /// when given, advancing the monotonic opening counter so no in-flight
  /// handshake or reader can reclaim a slot or deliver a frame. Returns the
  /// targets of settled streams (whose subscribe already succeeded); opening
  /// streams settle themselves via `cancelled_before_dispatch`.
  @discardableResult
  func cancelAll(notify: Bool, matching: (String) -> Bool = { _ in true }) -> [ChannelTarget] {
    nextOpening &+= 1
    let active = slots.filter { matching($0.value.node) }
    for id in active.keys { slots.removeValue(forKey: id) }
    for slot in active.values { slot.stop() }
    let settled = active.values.compactMap { $0.reader != nil ? $0.target : nil }
    guard notify, !settled.isEmpty else { return settled }
    let deliver = self.deliver
    Task<Void, Never> { @MainActor in
      for target in settled {
        _ = await deliver(target, ["kind": "closed", "reason": "closed"])
      }
    }
    return settled
  }

  private func relayFrames(
    id: String,
    opening: UInt64,
    target: ChannelTarget,
    socket: URLSessionWebSocketTask
  ) async {
    var reason = "closed"
    while !Task.isCancelled, slots[id]?.opening == opening {
      do {
        let frame = try await socket.receive()
        guard !Task.isCancelled, slots[id]?.opening == opening else { return }
        switch frame {
        case .string(let text):
          guard text.utf8.count <= Self.maximumFrameBytes else {
            reason = "frame_too_large"
            break
          }
          let alive = await deliver(target, ["kind": "frame", "text": text])
          if !alive {
            reason = "renderer_closed"
            break
          }
          continue
        case .data:
          reason = "frame_invalid"
        @unknown default:
          reason = "frame_invalid"
        }
        break
      } catch where Self.isFrameTooLarge(error) {
        reason = "frame_too_large"
        break
      } catch {
        if socket.closeCode == .invalid { reason = "transport_failed" }
        break
      }
    }
    guard slots[id]?.opening == opening else { return }
    slots.removeValue(forKey: id)
    socket.cancel(with: .normalClosure, reason: nil)
    _ = await deliver(target, ["kind": "closed", "reason": reason])
  }

  private static func isFrameTooLarge(_ error: Error) -> Bool {
    let nsError = error as NSError
    return nsError.domain == NSPOSIXErrorDomain
      && nsError.code == Int(POSIXErrorCode.EMSGSIZE.rawValue)
  }

  private func validStreamId(_ id: String) -> Bool {
    guard id.utf8.count <= Self.maximumStreamIdBytes, id.hasPrefix(kind.idPrefix) else {
      return false
    }
    let suffix = id.dropFirst(kind.idPrefix.count)
    return !suffix.isEmpty && suffix.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber) }
  }

  private func authenticate(_ subscribe: [String: Any], id: String, token: String) -> String? {
    guard Set(subscribe.keys) == Self.subscribeKeys,
      subscribe["kind"] as? String == "subscribe",
      subscribe["operationId"] as? String == kind.operationId,
      subscribe["messageId"] as? String == id,
      let parameters = subscribe["parameters"] as? [String: Any],
      validParameters(parameters),
      JSONSerialization.isValidJSONObject(subscribe),
      let raw = try? JSONSerialization.data(withJSONObject: subscribe),
      raw.count <= Self.maximumSubscribeBytes
    else { return nil }
    var authenticated = subscribe
    authenticated["authentication"] = ["scheme": Self.bearerScheme, "token": token]
    guard let encoded = try? JSONSerialization.data(withJSONObject: authenticated) else {
      return nil
    }
    return String(data: encoded, encoding: .utf8)
  }

  private func validParameters(_ parameters: [String: Any]) -> Bool {
    switch kind {
    case .observation:
      guard Set(parameters.keys).isSubset(of: Self.observationParameterKeys),
        let scopes = parameters["scopes"] as? [[String: Any]], scopes.count == 1,
        let scope = scopes.first, scope.count == 2,
        scope["kind"] as? String == "node", Self.isIdentifier(scope["instanceId"])
      else { return false }
      return true
    case .sessionAttach:
      guard Set(parameters.keys).isSubset(of: Self.attachParameterKeys),
        Self.isIdentifier(parameters["sessionId"])
      else { return false }
      if let after = parameters["after"] { return Self.isAttachCursor(after) }
      return true
    }
  }

  private static func isIdentifier(_ value: Any?) -> Bool {
    guard let text = value as? String, !text.isEmpty,
      text.utf8.count <= maximumIdentifierBytes,
      let first = text.unicodeScalars.first,
      first.isASCII && (CharacterSet.alphanumerics.contains(first))
    else { return false }
    return text.utf8.allSatisfy { byte in
      (48...57).contains(byte) || (65...90).contains(byte) || (97...122).contains(byte)
        || byte == 46 || byte == 95 || byte == 58 || byte == 45
    }
  }

  private static func isAttachCursor(_ value: Any) -> Bool {
    guard let cursor = value as? [String: Any], cursor.count == 2,
      isIdentifier(cursor["epoch"]),
      let sequence = wholeNumber(cursor["sequence"]), sequence >= 0
    else { return false }
    return true
  }

  private static func channelTarget(of frames: Any?, document: UInt64) -> ChannelTarget? {
    guard let record = frames as? [String: Any],
      let id = wholeNumber(record["channelId"]), id >= 1
    else { return nil }
    var documentId: String?
    if let raw = record["documentId"] {
      guard let text = raw as? String, !text.isEmpty, text.utf8.count <= maximumStreamIdBytes else {
        return nil
      }
      documentId = text
    }
    return ChannelTarget(id: id, document: document, documentId: documentId)
  }

  static func wholeNumber(_ value: Any?) -> Int? {
    guard let number = value as? NSNumber,
      CFGetTypeID(number) != CFBooleanGetTypeID()
    else { return nil }
    let double = number.doubleValue
    guard double.isFinite, abs(double) <= maximumSafeInteger,
      let exact = Int(exactly: double)
    else { return nil }
    return exact
  }

  private static func socketURL(of origin: URL) -> URL? {
    guard var components = URLComponents(url: origin, resolvingAgainstBaseURL: false) else {
      return nil
    }
    components.scheme = origin.scheme == "https" ? "wss" : "ws"
    components.path = observationPath
    return components.url
  }
}
